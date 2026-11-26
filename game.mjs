import { execFile } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { normalizeMapPath } from './map-catalog.mjs';
import { GameLogReader } from './game-logs.mjs';

export { readGameVersion } from './game-logs.mjs';

const powershell = join(process.env.SystemRoot ?? 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const run = promisify(execFile);

async function runPowerShell(command) {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
        '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' + command],
    { windowsHide: true, timeout: 5000, encoding: 'utf8' });
    return stdout.trim();
}

export async function findGame() {
    const result = await runPowerShell(`
        $session = (Get-Process -Id $PID).SessionId
        $game = Get-Process -Name 'Client-Win64-Shipping','Wuthering Waves' -ErrorAction SilentlyContinue |
            Where-Object { $_.SessionId -eq $session -and $_.MainWindowTitle.Trim() -eq 'Wuthering Waves' } |
            Sort-Object -Property StartTime -Descending | Select-Object -First 1
        if ($game) {
            @{ pid = $game.Id; startMs = ([DateTimeOffset]$game.StartTime).ToUnixTimeMilliseconds();
                executable = $game.Path } | ConvertTo-Json -Compress
        }
    `);
    return result ? JSON.parse(result) : null;
}

export async function findSaved(game, configuredDirectory) {
    const savedPaths = root => [
        root,
        join(root, 'Saved'),
        join(root, 'Client', 'Saved'),
        join(root, 'Wuthering Waves Game', 'Client', 'Saved'),
    ];
    let candidates = [];
    if (configuredDirectory) {
        if (!isAbsolute(configuredDirectory)) throw new Error('gameDirectory must be an absolute path.');
        candidates = savedPaths(configuredDirectory);
    } else {
        if (game.executable) candidates.push(join(game.executable, '..', '..', '..', 'Saved'));
        const result = await runPowerShell(`
            $roots = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
                     'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
                     'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
            $locations = Get-ItemProperty ($roots | ForEach-Object { "$_\\*" }) -ErrorAction SilentlyContinue |
                Where-Object { $_.DisplayName -like 'Wuthering Waves*' -and $_.InstallLocation } |
                Select-Object -ExpandProperty InstallLocation -Unique
            ConvertTo-Json -Compress -InputObject @($locations)
        `);
        candidates.push(...JSON.parse(result || '[]').filter(isAbsolute).flatMap(savedPaths));
    }
    return candidates.find(directory => existsSync(join(directory, 'Logs', 'Client.log'))
        || existsSync(join(directory, 'LocalStorage', 'LocalStorage.db')));
}

function fileStamp(path) {
    const fd = openSync(path, 'r');
    try {
        const stat = fstatSync(fd, { bigint: true });
        return [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
    } finally {
        closeSync(fd);
    }
}

export function readUnionLevel(path, playerUid) {
    try {
        const stamp = fileStamp(path);
        const url = pathToFileURL(path);
        url.search = 'mode=ro&immutable=1';
        // Open unlocked and read-only, then discard the result if the game changed the file mid-read.
        const db = new DatabaseSync(url.href, { readOnly: true });
        let row;
        try {
            row = db.prepare("SELECT value FROM LocalStorage WHERE key = 'SdkLevelData'").get();
        } finally {
            db.close();
        }
        if (!row || stamp !== fileStamp(path)) return undefined;

        const accounts = JSON.parse(row.value).Content;
        if (!Array.isArray(accounts)) return undefined;
        const records = playerUid ? accounts.find(entry => String(entry?.[0]) === playerUid)?.[1]
            : accounts.length === 1 ? accounts[0]?.[1] : undefined;
        const level = records?.length === 1 ? Number(records[0]?.Level) : NaN;
        return Number.isInteger(level) && level > 0 && level <= 999 ? level : undefined;
    } catch {
        // A busy, missing, or changed cache is retried on the next poll.
        return undefined;
    }
}

export class GameLog {
    constructor(path, startMs, names) {
        this.path = path;
        this.startMs = startMs;
        this.names = names;
        this.reset();
    }

    reset() {
        this.reader = new GameLogReader(this.path, this.startMs);
        this.areaId = undefined;
        this.areaOverlaps = new Set();
        this.dungeonId = undefined;
        this.mapId = undefined;
        this.mapPath = undefined;
        this.instanceQuest = undefined;
        this.resonator = undefined;
        this.actor = undefined;
        this.pendingPlot = undefined;
        this.cutscene = undefined;
    }

    isWithin(area, parent) {
        for (let depth = 0; area && depth < 20; depth++) {
            if (area === parent) return true;
            area = this.names.areas[area]?.parent;
        }
        return false;
    }

    consume(line) {
        if (line.includes('[Info][Plot]')) this.consumePlot(line);
        if (line.includes('[Info][GameMode]') && line.includes('[LoadingPhase: Start]')) {
            this.consumeScene(Buffer.from(line, 'latin1').toString('utf8'));
        }
        if (line.includes('[Info][InstanceDungeon]') && this.names.storyInstanceIds.includes(this.dungeonId)) {
            const questId = Buffer.from(line, 'latin1').toString('utf8').match(/\[副本玩法Id:: (\d+)\]/)?.[1];
            if (questId) this.instanceQuest = this.names.storyQuestIds[questId];
        }
        if (line.includes('RoleTeam PerformPossess') && line.includes('[valid:: True]')) {
            const actor = line.match(/\[roleActor: BP_(\w+?)_C(?:_\d+)?\]/)?.[1];
            if (actor) {
                this.actor = actor;
                const key = actor.toLowerCase();
                this.resonator = Object.hasOwn(this.names.resonators, key) ? this.names.resonators[key] : undefined;
            }
        }
        if (!line.includes('[Info][Area]')) return;
        this.consumeArea(line);
    }

    consumeScene(line) {
        const dungeonId = line.match(/\[(?:副本Id|DungeonId|InstanceId):\s*(\d+)\]/i)?.[1];
        const mapId = line.match(/\[(?:地图(?:Id)?|MapId):\s*(\d+)\]/i)?.[1];
        const mapPath = line.match(/\[MapPath:\s*([^\]]+)\]/i)?.[1]?.trim();
        if (!dungeonId && !mapId && !mapPath) return;
        this.dungeonId = dungeonId;
        this.mapId = mapId;
        this.mapPath = mapPath;
        this.instanceQuest = undefined;
        this.areaId = undefined;
        this.areaOverlaps.clear();
        this.actor = undefined;
        this.resonator = undefined;
        this.pendingPlot = undefined;
        this.cutscene = undefined;
    }

    consumeArea(line) {
        if (line.includes('[AreaController.EnterAreaRequest]')) {
            const entered = line.match(/\[EnterArea: (\d+)\]/)?.[1];
            if (!entered) return;
            this.areaId = entered;
            for (const overlap of this.areaOverlaps) {
                if (!this.isWithin(overlap, entered)) this.areaOverlaps.delete(overlap);
            }
        } else if (line.includes('[AreaController.EnterOverlap_TstriggerVolume]')) {
            const entered = line.match(/\[EnterArea: (\d+)\]/)?.[1];
            if (!entered) return;
            this.areaOverlaps.add(entered);
            if (!this.areaId || this.isWithin(entered, this.areaId)) this.areaId = entered;
        } else if (line.includes('[AreaController.EndOverlap_TstriggerVolume]')
            || line.includes('[AreaController.EndOverlap]')) {
            const left = line.match(/\[LeaveArea: (\d+)\]/)?.[1];
            if (!left) return;
            for (const overlap of this.areaOverlaps) {
                if (this.isWithin(overlap, left)) this.areaOverlaps.delete(overlap);
            }
            if (!this.isWithin(this.areaId, left)) return;
            this.areaId = this.names.areas[left]?.parent;
            for (const overlap of this.areaOverlaps) {
                if (!this.areaId || this.isWithin(overlap, this.areaId)) this.areaId = overlap;
            }
        }
    }

    consumePlot(line) {
        const start = line.match(/\bStartFlow \[FlowIncId: (\d+)\]\[FlowListName: ([^\]]+)\]\[FlowId: (\d+)\]\[StateId: (\d+)\]/i);
        if (start) {
            const [, id, encodedGroup, flow, state] = start;
            const group = Buffer.from(encodedGroup, 'latin1').toString('utf8');
            const quest = this.names.questFlows?.[`${group},${flow},${state}`] ?? this.names.questGroups?.[group];
            this.pendingPlot = { id, quest };
            return;
        }
        const end = line.match(/\bEndFlow \[incId: (\d+)\]/i)?.[1];
        if (end) {
            if (this.pendingPlot?.id === end) this.pendingPlot = undefined;
            if (this.cutscene?.id === end) this.cutscene = undefined;
            return;
        }
        const mode = line.match(/\bSetPlotMode \[Level: Level([A-Z])\]/)?.[1];
        if (mode) this.cutscene = mode === 'A' || mode === 'B' ? this.pendingPlot : undefined;
    }

    poll() {
        this.reader.poll(line => this.consume(line));
    }

    get location() {
        let area = this.areaId;
        for (let depth = 0; area && depth < 20; depth++) {
            const entry = this.names.areas[area];
            if (area !== '1' && entry?.name) return entry.name;
            area = entry?.parent;
        }
        const instance = this.names.instances[this.dungeonId];
        const world = this.names.worlds[this.dungeonId];
        if (instance || world) return instance || world;

        const path = normalizeMapPath(this.mapPath);
        const mapFromPath = this.names.mapPaths[path];
        const map = this.names.maps[mapFromPath ?? this.mapId];
        const fallback = this.names.pathFallback;
        const byKnownPath = !map && fallback?.maps[fallback.mapPaths[path]];
        if (map?.name || byKnownPath?.name) return map?.name || byKnownPath.name;
        if (instance !== undefined || map?.kind === 'instance') return 'In an instance';
        if (world !== undefined || map?.kind === 'world') return 'Exploring the overworld';
    }

    get storyQuest() {
        return this.instanceQuest ?? this.names.storyInstances[this.dungeonId];
    }
}
