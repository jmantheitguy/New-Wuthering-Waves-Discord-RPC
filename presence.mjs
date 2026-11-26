import { readFileSync } from 'node:fs';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DiscordRpc } from './discord.mjs';
import { findGame, findSaved, GameLog, readGameVersion, readUnionLevel } from './game.mjs';
import { bundledMapVersion, loadMapData, majorMinor, refreshMapData } from './map-catalog.mjs';
import { checkForApplicationUpdate } from './app-update.mjs';

const preferredDirectory = process.env.WUWA_PRESENCE_DATA_DIRECTORY;
const dataDirectory = preferredDirectory && isAbsolute(preferredDirectory)
    ? pathToFileURL(normalize(preferredDirectory) + sep)
    : new URL('./', import.meta.url);
const configPath = new URL('./config.json', dataDirectory);
const names = JSON.parse(readFileSync(new URL('./names.json', import.meta.url), 'utf8'));
const applicationId = '1575563950697750658';
const defaultImage = 'https://cdn.discordapp.com/app-icons/1575563950697750658/d3f31c41d24b06d4ad0dc426ec83b48e.png?size=512';
const pollInterval = 5000;
const emptyMapCatalog = { areas: {}, worlds: {}, instances: {}, maps: {}, mapPaths: {}, storyInstanceIds: [] };

function loadConfig() {
    let config = {};
    try {
        config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error('config.json must contain a JSON object.');
    }
    if (config.gameVersion !== undefined && !majorMinor(config.gameVersion)) {
        throw new Error('gameVersion must be a quoted version such as "1.0".');
    }
    return { largeImage: defaultImage, ...config };
}

class Session {
    constructor(game, saved, config) {
        this.game = game;
        this.saved = saved;
        this.config = config;
        if (saved) {
            this.logPath = join(saved, 'Logs', 'Client.log');
            this.log = new GameLog(this.logPath, game.startMs, names);
        }
    }

    async detectVersion() {
        if (this.version || !this.log) return;
        this.version = majorMinor(this.config.gameVersion) ?? readGameVersion(this.logPath, this.game.startMs);
        if (this.version) this.useMapData(await loadMapData(this.version, dataDirectory));
    }

    useMapData(data) {
        this.mapData = data;
        const builtin = this.version === bundledMapVersion;
        this.log.names = builtin ? { ...names, ...data?.catalog }
            : { ...names, ...emptyMapCatalog, ...data?.catalog, storyInstances: {}, pathFallback: names };
        this.log.reset();
    }

    checkForMapUpdates(signal) {
        if (this.config.autoUpdateMaps === false) return;
        const pending = refreshMapData(this.version, this.mapData, signal, dataDirectory);
        pending?.then(data => {
            if (!data || signal.aborted) return;
            if (data.revision !== this.mapData?.revision) {
                this.useMapData(data);
                console.log(`Updated map data for Wuthering Waves ${this.version}.`);
            } else this.mapData = data;
        });
    }

    read(spoilers = false) {
        this.log?.poll();
        const level = this.saved
            ? readUnionLevel(join(this.saved, 'LocalStorage', 'LocalStorage.db'), this.config.playerUid)
            : undefined;
        if (level !== undefined) this.level = level;

        const cutscene = this.log?.cutscene;
        const location = this.log?.location;
        const storyQuest = this.log?.storyQuest;
        const genericLocation = location === 'In an instance' || location === 'Exploring the overworld';
        const hasScene = this.log?.dungeonId || this.log?.mapId || this.log?.mapPath;
        let details = location ?? (hasScene ? 'Exploring an unrecognized area' : 'Exploring Solaris-3');
        if (cutscene) {
            details = cutscene.quest ? `Watching a cutscene: ${cutscene.quest}` : 'Watching a cutscene';
        } else if (storyQuest) {
            details = `Story instance: ${storyQuest}`;
        }
        if (spoilers) details = cutscene ? 'Watching a cutscene' : 'Playing Wuthering Waves';
        const bytes = Buffer.from(details, 'utf8');
        if (bytes.length > 128) details = new StringDecoder('utf8').write(bytes.subarray(0, 125)) + '…';
        const activity = {
            type: 0,
            details,
            timestamps: { start: Math.floor(this.game.startMs / 1000) },
        };
        const fields = [
            !spoilers && storyQuest && !genericLocation ? location : undefined,
            this.level ? `Union Level ${this.level}` : undefined,
            this.log?.resonator,
        ].filter(Boolean);
        while (Buffer.byteLength(fields.join(' • ')) > 128) fields.pop();
        const state = fields.join(' • ');
        if (state) activity.state = state;
        if (this.config.largeImage) {
            activity.assets = { large_image: this.config.largeImage, large_text: 'Wuthering Waves' };
        }
        return activity;
    }
}

async function makeSession(game, config) {
    const saved = await findSaved(game, config.gameDirectory);
    if (!saved) console.log('Game data folder not found. Set gameDirectory in config.json for live details.');
    const session = new Session(game, saved, config);
    await session.detectVersion();
    return session;
}

async function main() {
    const preview = process.argv.includes('--preview');
    const worker = process.argv.includes('--tray-worker');
    let paused = process.argv.includes('--paused');
    let spoilers = process.argv.includes('--spoilers');
    if (process.platform !== 'win32') throw new Error('This companion runs on Windows.');
    const config = loadConfig();
    if (preview) {
        const game = await findGame();
        if (!game) throw new Error('Launch Wuthering Waves and enter the world first.');
        const session = await makeSession(game, config);
        const activity = session.read(spoilers);
        console.log(JSON.stringify({
            location: session.log?.location ?? null,
            gameVersion: session.version ?? null,
            mapRevision: session.mapData?.revision ?? null,
            areaId: session.log?.areaId ?? null,
            instanceId: session.log?.dungeonId ?? null,
            mapId: session.log?.mapId ?? null,
            mapPath: session.log?.mapPath ?? null,
            unionLevel: session.level ?? null,
            resonator: session.log?.resonator ?? null,
            actor: session.log?.actor ?? null,
            cutscene: Boolean(session.log?.cutscene),
            quest: session.log?.cutscene?.quest ?? session.log?.storyQuest ?? null,
            activity,
        }, null, 2));
        return;
    }

    const stop = new AbortController();
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    if (worker && process.env.WUWA_PRESENCE_INSTALLED === '1' && config.autoUpdateApplication !== false) {
        checkForApplicationUpdate(dataDirectory, stop.signal).then(update => {
            if (update && !stop.signal.aborted) console.log(JSON.stringify({ event: 'update', ...update }));
        }).catch(error => {
            if (!stop.signal.aborted) console.error('App update check failed. ' + error.message);
        });
    }
    let rpc;
    let session;
    let lastActivity;
    let lastStatus;
    let idle;
    let settingsRevision = 0;
    const input = worker ? createInterface({ input: process.stdin }) : undefined;
    input?.on('close', () => stop.abort());
    input?.on('line', command => {
        if (command === 'quit') {
            stop.abort();
            return;
        }
        switch (command) {
            case 'pause': paused = true; break;
            case 'resume': paused = false; break;
            case 'spoilers-on': spoilers = true; break;
            case 'spoilers-off': spoilers = false; break;
            default: return;
        }
        settingsRevision++;
        idle?.abort();
    });
    const status = (connection, activity, error) => {
        const message = worker ? JSON.stringify({
            event: 'state', connection, paused, spoilers,
            details: activity?.details ?? null,
            state: activity?.state ?? null,
            gameVersion: session?.version ?? null,
            mapRevision: session?.mapData?.revision ?? null,
            areaId: session?.log?.areaId ?? null,
            mapId: session?.log?.mapId ?? null,
            instanceId: session?.log?.dungeonId ?? null,
            error: error ?? null,
        }) : (activity
            ? `Discord activity · ${activity.details}${activity.state ? ' · ' + activity.state : ''}`
            : error ?? connection);
        if (message !== lastStatus) console.log(message);
        lastStatus = message;
    };
    const clear = async () => {
        if (rpc?.connected && lastActivity) await rpc.setActivity(null).catch(() => {});
        rpc?.close();
        rpc = undefined;
        lastActivity = undefined;
    };
    try {
        if (!worker) console.log('WuWa Presence is running. Press Ctrl+C to stop.');
        while (!stop.signal.aborted) {
            const revision = settingsRevision;
            try {
                if (paused && rpc) await clear();
                const game = await findGame();
                if (!game) {
                    if (session) await clear();
                    session = undefined;
                    status(paused ? 'Sharing paused' : 'Waiting for Wuthering Waves');
                } else {
                    if (session?.game.pid !== game.pid || session.game.startMs !== game.startMs) {
                        session = await makeSession(game, config);
                    }
                    await session.detectVersion();
                    session.checkForMapUpdates(stop.signal);
                    const activity = session.read(spoilers);
                    if (paused) {
                        await clear();
                        status('Sharing paused');
                    } else if (revision === settingsRevision) {
                        const serialized = JSON.stringify(activity);
                        if (!rpc?.connected) {
                            status('Connecting to Discord');
                            lastActivity = undefined;
                            rpc = await DiscordRpc.connect(applicationId);
                        }
                        if (!stop.signal.aborted && revision === settingsRevision) {
                            if (serialized !== lastActivity) {
                                await rpc.setActivity(activity);
                                lastActivity = serialized;
                            }
                            if (revision === settingsRevision) status('Sharing on Discord', activity);
                        }
                    }
                }
            } catch (error) {
                await clear();
                status(paused ? 'Sharing paused' : 'Waiting to share', undefined, error.message);
            }
            if (revision !== settingsRevision || stop.signal.aborted) continue;
            idle = new AbortController();
            await wait(pollInterval, undefined, { signal: AbortSignal.any([stop.signal, idle.signal]) }).catch(error => {
                if (error.name !== 'AbortError') throw error;
            });
            idle = undefined;
        }
    } finally {
        input?.close();
        await clear();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
