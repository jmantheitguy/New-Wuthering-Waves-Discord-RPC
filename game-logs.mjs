import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { majorMinor } from './map-catalog.mjs';

const xor = Buffer.from(Array.from({ length: 256 }, (_, byte) => byte ^ (byte % 2 ? 0xa5 : 0xef)));
const logLimit = 64 * 1024 * 1024;
const transient = new Set(['ENOENT', 'EPERM', 'EACCES', 'EBUSY']);
const backupName = /^Client-backup-(\d{4}\.\d{2}\.\d{2}-\d{2}\.\d{2}\.\d{2})(?:-(\d{4}\.\d{2}\.\d{2}-\d{2}\.\d{2}\.\d{2}))?\.log$/i;

function unixTime(timestamp) {
    const [year, month, day, hour, minute, second] = timestamp.split(/[.-]/).map(Number);
    return Date.UTC(year, month - 1, day, hour, minute, second);
}

function openLog(file, read) {
    let fd;
    try {
        fd = openSync(file, 'r');
        return read(fd, fstatSync(fd));
    } catch (error) {
        if (!transient.has(error.code)) throw error;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

function readHead(fd, size) {
    const buffer = Buffer.allocUnsafe(size);
    return buffer.subarray(0, readSync(fd, buffer, 0, size, 0));
}

function sessionBackups(path, startMs, since = startMs) {
    if (path instanceof URL) path = fileURLToPath(path);
    if (basename(path).toLowerCase() !== 'client.log') return [];
    let files;
    try {
        files = readdirSync(dirname(path));
    } catch (error) {
        if (!transient.has(error.code)) throw error;
        return [];
    }
    const logs = [];
    for (const file of files) {
        const match = backupName.exec(file);
        if (!match) continue;
        const backup = join(dirname(path), file);
        const mtime = openLog(backup, (_, stat) => stat.mtimeMs);
        if (mtime === undefined || mtime < since) continue;
        // For two-timestamp names, recover the segment start from its recorded duration.
        // This keeps a previous session's final segment out, even if it was copied at startup.
        const duration = match[2] ? unixTime(match[2]) - unixTime(match[1]) : 0;
        if (duration >= 0 && mtime - duration < startMs - 5000) continue;
        logs.push({ backup, mtime });
    }
    return logs.sort((a, b) => a.mtime - b.mtime).map(log => log.backup);
}

function decode(buffer) {
    for (let index = 0; index < buffer.length; index++) buffer[index] = xor[buffer[index]];
}

function versionIn(header) {
    const version = header.match(/\bKuro App Version\s*[:=]?\s*(\d+\.\d+(?:\.\d+)?)/i)?.[1]
        ?? header.match(/\[branch:\s*branch_\d+\.\d+[^\]]*\][^\r\n]*\[version:\s*(\d+\.\d+\.\d+)\]/i)?.[1];
    return majorMinor(version);
}

export function readGameVersion(path, startMs) {
    const read = (fd, stat) => {
        if (stat.mtimeMs < startMs - 5000) return;
        const header = readHead(fd, 512 * 1024);
        const plain = versionIn(header.toString('latin1'));
        if (plain) return plain;
        decode(header);
        return versionIn(header.toString('latin1'));
    };
    const active = openLog(path, read);
    if (active) return active;
    for (const backup of sessionBackups(path, startMs)) {
        const version = openLog(backup, read);
        if (version) return version;
    }
}

export class GameLogReader {
    constructor(path, startMs) {
        this.path = path;
        this.startMs = startMs;
        this.offset = 0;
        this.partial = '';
    }

    sameSegment(head, size) {
        return this.signature && size >= this.offset
            && head.subarray(0, this.signature.length).equals(this.signature);
    }

    poll(consume) {
        openLog(this.path, (fd, stat) => {
            if (!stat.size || stat.mtimeMs < this.startMs - 5000) return;
            const head = readHead(fd, 4096);
            if (!head.length) return;
            const replaced = this.activeInode !== undefined && this.activeInode !== stat.ino;
            if (replaced || !this.sameSegment(head, stat.size)) {
                for (const backup of sessionBackups(this.path, this.startMs, this.lastWrite)) {
                    openLog(backup, (backupFd, backupStat) =>
                        this.readSegment(backupFd, backupStat, readHead(backupFd, 4096), consume));
                }
                if (replaced) this.signature = undefined;
            }
            this.activeInode = stat.ino;
            this.readSegment(fd, stat, head, consume);
        });
    }

    readSegment(fd, stat, head, consume) {
        if (!head.length) return;
        if (!this.sameSegment(head, stat.size)) {
            this.offset = 0;
            this.partial = '';
            this.encoded = !/\[20\d{2}\.\d{2}\.\d{2}-|Log\w+:/.test(head.toString('latin1'));
        }
        this.signature = head.subarray(0, 128);
        this.lastWrite = stat.mtimeMs;
        if (this.offset === stat.size) return;
        if (stat.size - this.offset > logLimit) {
            this.offset = stat.size - logLimit;
            this.partial = '';
        }
        const buffer = Buffer.allocUnsafe(Math.min(512 * 1024, stat.size - this.offset));
        while (this.offset < stat.size) {
            const length = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - this.offset), this.offset);
            if (!length) break;
            this.offset += length;
            const bytes = buffer.subarray(0, length);
            if (this.encoded) decode(bytes);
            // Keep raw UTF-8 bytes intact between reads. Game event markers are ASCII.
            const lines = (this.partial + bytes.toString('latin1')).split('\n');
            this.partial = lines.pop().slice(-8192);
            for (const line of lines) consume(line);
        }
    }
}
