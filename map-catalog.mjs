import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

export const bundledMapVersion = '3.8';
const bundledRevision = 'a96f6c6e87717d528a340de37374d9fc5a5ba563';
const repository = 'Arikatsu/WutheringWaves_Data';
const daily = 24 * 60 * 60 * 1000;
const retryDelay = 60 * 60 * 1000;
const incoming = new Map();
const defaultDirectory = new URL('./', import.meta.url);
const catalogFields = ['areas', 'worlds', 'instances', 'maps', 'mapPaths', 'storyInstanceIds'];
const tablePaths = {
    areas: 'BinData/area/area.json',
    dungeons: 'BinData/instance_dungeon/instancedungeon.json',
    titles: 'BinData/instance_dungeon/instancedungeontitle.json',
    sources: 'BinData/instance_dungeon/akimapsource.json',
    translations: 'Textmaps/en/multi_text/MultiText.json',
};

export function normalizeMapPath(path) {
    return path?.trim().toLowerCase().replace(/\.[^./]+$/, '');
}

export function majorMinor(version) {
    return typeof version === 'string' ? version.match(/^(\d{1,3}\.\d{1,3})(?:\.\d{1,5})?$/)?.[1] : undefined;
}

function cleanName(input) {
    const name = typeof input === 'string' ? input.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : '';
    if (Buffer.byteLength(name) > 120 || /\b(?:test|placeholder|catalog)\b|^enemy lv\b|[\u4e00-\u9fff]/i.test(name)) return '';
    return name;
}

function add(index, key, value) {
    if (!index.has(key)) index.set(key, new Set());
    index.get(key).add(value);
}

export function buildMapCatalog({ areas, dungeons, titles, sources, translations }) {
    const titleKeys = new Map(titles.map(row => [row.Id, row.CommonText]));
    const wanted = new Set([
        ...areas.map(row => row.Title),
        ...dungeons.map(row => row.MapName),
        ...titleKeys.values(),
    ]);
    const text = new Map();
    for (const row of translations) {
        if (wanted.has(row.Id)) text.set(row.Id, cleanName(row.Content));
    }
    const catalog = { areas: {}, worlds: {}, instances: {}, maps: {}, mapPaths: {}, storyInstanceIds: [] };
    for (const area of areas) {
        if (!Number.isInteger(area.AreaId)) continue;
        const name = text.get(area.Title);
        catalog.areas[area.AreaId] = {};
        if (name) catalog.areas[area.AreaId].name = name;
        if (area.Father) catalog.areas[area.AreaId].parent = String(area.Father);
    }
    const paths = new Map();
    const pathsById = new Map();
    for (const source of sources) {
        if (!Number.isInteger(source.MapId) || typeof source.MapPath !== 'string' || !source.MapPath) continue;
        pathsById.set(source.MapId, normalizeMapPath(source.MapPath));
        add(paths, normalizeMapPath(source.MapPath), String(source.MapId));
    }
    const kinds = new Map();
    const names = new Map();
    for (const row of dungeons) {
        if (!Number.isInteger(row.Id) || !Number.isInteger(row.InstType)) continue;
        const isInstance = row.InstType > 1;
        let title = text.get(row.MapName) || '';
        if (isInstance && !title) title = text.get(titleKeys.get(row.Title)) || '';
        const path = pathsById.get(row.MapConfigId);
        if (path === '/game/aki/map/akiworld_wp' && row.Id === 8) title = '';
        if (row.Id === 1613 && path?.endsWith('/3_8_mjlc/wp_3_8_mjlc')) title = 'Somnoire';
        if (row.Id === 1617 && path?.endsWith('/3_8_mengjinglieche/instancetree_mengjinglieche')) title = 'Train of Souls';
        (isInstance ? catalog.instances : catalog.worlds)[row.Id] = title;
        if (row.InstType === 2 && row.InstSubType === 2) catalog.storyInstanceIds.push(String(row.Id));
        if (!Number.isInteger(row.MapConfigId)) continue;
        add(kinds, row.MapConfigId, isInstance ? 'instance' : 'world');
        if (title) add(names, row.MapConfigId, title);
    }
    for (const id of new Set([...pathsById.keys(), ...kinds.keys()])) {
        const mapKinds = kinds.get(id);
        const mapNames = names.get(id);
        const entry = {};
        if (mapKinds?.size === 1) {
            [entry.kind] = mapKinds;
            if (mapNames?.size === 1) [entry.name] = mapNames;
        }
        catalog.maps[id] = entry;
    }
    for (const [path, ids] of paths) {
        if (ids.size === 1) [catalog.mapPaths[path]] = ids;
    }
    if (!Object.values(catalog.areas).some(area => area.name)
        || !Object.values(catalog.instances).some(Boolean)
        || !Object.keys(catalog.mapPaths).length) {
        throw new Error('The map source returned incomplete tables.');
    }
    return catalog;
}

async function fetchJson(url, stop) {
    const timeout = AbortSignal.timeout(60000);
    const response = await fetch(url, { signal: stop ? AbortSignal.any([stop, timeout]) : timeout });
    if (!response.ok) throw new Error(`Map data request failed (HTTP ${response.status}).`);
    return JSON.parse((await response.text()).replace(/^\uFEFF/, ''));
}

export async function fetchBranch(version, stop) {
    if (majorMinor(version) !== version) throw new Error('Invalid game version for map lookup.');
    const branch = await fetchJson(`https://api.github.com/repos/${repository}/branches/${version}`, stop);
    if (branch.name !== version || !/^[a-f\d]{40}$/.test(branch.commit?.sha ?? '')) throw new Error('Invalid map revision.');
    return branch.commit.sha;
}

export async function downloadMapCatalog(revision, stop) {
    if (!/^[a-f\d]{40}$/.test(revision)) throw new Error('Invalid map revision.');
    const tables = await Promise.all(Object.entries(tablePaths).map(async ([key, path]) => {
        const rows = await fetchJson(`https://raw.githubusercontent.com/${repository}/${revision}/${path}`, stop);
        if (!Array.isArray(rows) || !rows.length) throw new Error(`Invalid map table: ${key}`);
        return [key, rows];
    }));
    return buildMapCatalog(Object.fromEntries(tables));
}

function cacheFile(version, directory) {
    return new URL(`./map-data-${version}.json`, directory);
}

async function readCache(version, directory) {
    try {
        const value = JSON.parse(await readFile(cacheFile(version, directory), 'utf8'));
        const complete = value.version === version && /^[a-f\d]{40}$/.test(value.revision)
            && Number.isFinite(value.checkedAt)
            && ((version === bundledMapVersion && value.revision === bundledRevision && !value.catalog)
                || catalogFields.every(field => field === 'storyInstanceIds'
                    ? Array.isArray(value.catalog?.[field])
                    : value.catalog?.[field] && typeof value.catalog[field] === 'object' && !Array.isArray(value.catalog[field])));
        return complete ? value : undefined;
    } catch {
        return undefined;
    }
}

let archives;
async function readArchives() {
    archives ??= readFile(new URL('./map-history.json.gz', import.meta.url))
        .then(data => JSON.parse(gunzipSync(data).toString('utf8'))).catch(() => ({}));
    return archives;
}

export async function loadMapData(version, directory = defaultDirectory) {
    if (!version || majorMinor(version) !== version) return undefined;
    const cached = await readCache(version, directory);
    if (cached) return cached;
    const archived = version !== bundledMapVersion ? (await readArchives())[version] : undefined;
    return archived ?? (version === bundledMapVersion ? { revision: bundledRevision } : undefined);
}

export function refreshMapData(version, current, stop, directory = defaultDirectory) {
    const now = Date.now();
    if (!version || stop?.aborted || (current?.checkedAt && now - current.checkedAt < daily) || incoming.has(version)) return;

    incoming.set(version, true);
    return (async () => {
        try {
            const revision = await fetchBranch(version, stop);
            const changed = revision !== current?.revision;
            const catalog = changed ? await downloadMapCatalog(revision, stop) : current?.catalog;
            if (!catalog && !changed && version !== bundledMapVersion) return undefined;
            const value = { version, revision, checkedAt: Date.now(), catalog };
            const temp = new URL(`./map-data-${version}.${process.pid}.tmp`, directory);
            try {
                await writeFile(temp, JSON.stringify(value));
                await rename(temp, cacheFile(version, directory));
            } catch {
                // A read-only companion folder can use the updated catalog in memory.
            } finally {
                await unlink(temp).catch(() => {});
            }
            return value;
        } catch {
            const retry = { ...current, checkedAt: now - daily + retryDelay };
            return retry;
        } finally {
            incoming.delete(version);
        }
    })();
}
