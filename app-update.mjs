import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const releaseFile = new URL('./release.json', import.meta.url);
const maxManifestSize = 64 * 1024;
const maxInstallerSize = 256 * 1024 * 1024;
const versionPattern = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;

function newer(version, installed) {
    if (typeof version !== 'string' || typeof installed !== 'string'
        || !versionPattern.test(version) || !versionPattern.test(installed)) return false;
    const current = installed.split('.').map(Number);
    for (const [index, part] of version.split('.').map(Number).entries()) {
        if (part !== current[index]) return part > current[index];
    }
    return false;
}

function httpsUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid update URL.');
    return url;
}

async function get(url, timeoutMs, stop) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
    for (let redirect = 0; redirect <= 5; redirect++) {
        const response = await fetch(httpsUrl(url), { signal, redirect: 'manual', cache: 'no-store' });
        if (![301, 302, 303, 307, 308].includes(response.status)) {
            if (response.ok && response.body) return response.body;
            await response.body?.cancel();
            throw new Error(`Update server returned HTTP ${response.status}.`);
        }
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) break;
        url = new URL(location, url);
    }
    throw new Error('Update server returned an invalid redirect.');
}

async function readManifest(feed, stop) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of await get(feed, 15000, stop)) {
        bytes += chunk.length;
        if (bytes > maxManifestSize) throw new Error('Update manifest is too large.');
        chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function trustedRelease(envelope, settings) {
    if (envelope.schema !== 1 || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') {
        throw new Error('Invalid update manifest.');
    }
    const message = Buffer.from(envelope.payload, 'base64');
    const signature = Buffer.from(envelope.signature, 'base64');
    const keys = [settings.publicKey, ...(Array.isArray(settings.recoveryKeys) ? settings.recoveryKeys : [])];
    const valid = keys.some(encoded => {
        if (typeof encoded !== 'string') return false;
        try {
            const key = createPublicKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'spki' });
            return verify('sha256', message, key, signature);
        } catch {
            return false;
        }
    });
    if (!valid) {
        throw new Error('Update manifest signature did not match the publisher.');
    }
    const release = JSON.parse(message.toString('utf8'));
    if (release.app !== 'WuWaPresence' || release.platform !== 'win32-x64'
        || typeof release.version !== 'string' || !versionPattern.test(release.version)
        || !Number.isSafeInteger(release.size) || release.size < 1 || release.size > maxInstallerSize
        || !/^[a-f0-9]{64}$/.test(release.sha256)) {
        throw new Error('Invalid installer metadata.');
    }
    httpsUrl(release.url);
    return release;
}

export async function stageApplicationUpdate(settings, directory, stop) {
    const release = trustedRelease(await readManifest(settings.feed, stop), settings);
    if (!newer(release.version, settings.version)) return;
    const updates = join(fileURLToPath(directory), 'updates');
    await mkdir(updates, { recursive: true });
    const target = join(updates, `WuWaPresence-Setup-${release.version}-x64.exe`);
    const temporary = `${target}.${randomUUID()}.part`;
    const hash = createHash('sha256');
    let length = 0;
    try {
        const body = await get(release.url, 180000, stop);
        await pipeline(Readable.fromWeb(body), new Transform({
            transform(chunk, _, done) {
                length += chunk.length;
                if (length > release.size) {
                    done(new Error('Installer exceeds the signed download size.'));
                    return;
                }
                hash.update(chunk);
                done(null, chunk);
            },
        }), createWriteStream(temporary, { flags: 'wx' }), stop ? { signal: stop } : {});
        if (length !== release.size || hash.digest('hex') !== release.sha256) {
            throw new Error('Installer checksum did not match the signed release.');
        }
        await rename(temporary, target);
        return { version: release.version, installer: target };
    } finally {
        await unlink(temporary).catch(() => {});
    }
}

export async function checkForApplicationUpdate(directory, stop) {
    const settings = JSON.parse(await readFile(releaseFile, 'utf8'));
    if (!settings.feed || !settings.publicKey) return;
    const updates = new URL('./updates/', directory);
    const staged = await readdir(updates).catch(() => []);
    for (const filename of staged) {
        const version = /^WuWaPresence-Setup-(\d+\.\d+\.\d+)-x64\.exe$/.exec(filename)?.[1];
        if (version && !newer(version, settings.version)) {
            await unlink(new URL(filename, updates)).catch(() => {});
        }
    }
    return stageApplicationUpdate(settings, directory, stop);
}
