import net from 'node:net';
import { randomUUID } from 'node:crypto';

const FRAME = 1;
const CLOSE = 2;
const PING = 3;
const PONG = 4;

export class DiscordRpc {
    constructor(socket) {
        this.socket = socket;
        this.buffer = Buffer.alloc(0);
        this.pending = null;
        socket.on('data', chunk => this.receive(chunk));
        socket.on('error', error => this.disconnect(error));
        socket.on('close', () => this.disconnect(new Error('Discord disconnected.')));
    }

    static async connect(applicationId, pipes = Array.from({ length: 10 },
        (_, index) => `\\\\.\\pipe\\discord-ipc-${index}`)) {
        let handshakeError;
        for (const pipe of pipes) {
            const socket = net.createConnection(pipe);
            const rpc = new DiscordRpc(socket);
            try {
                await rpc.request(0, { v: 1, client_id: applicationId },
                    message => message.evt === 'READY' || message.evt === 'ERROR');
                return rpc;
            } catch (error) {
                rpc.close();
                if (!['ENOENT', 'ECONNREFUSED', 'EBUSY'].includes(error.code)) {
                    handshakeError = error;
                }
            }
        }
        throw handshakeError ?? new Error('Waiting for the Discord desktop app.');
    }

    get connected() {
        return !this.socket.destroyed;
    }

    receive(chunk) {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        try {
            while (this.buffer.length >= 8) {
                const opcode = this.buffer.readUInt32LE(0);
                const length = this.buffer.readUInt32LE(4);
                if (length > 1024 * 1024) throw new Error('Discord returned an oversized frame.');
                if (this.buffer.length < length + 8) return;
                const body = this.buffer.subarray(8, length + 8);
                this.buffer = this.buffer.subarray(length + 8);
                if (opcode === PING) {
                    this.send(PONG, body);
                    continue;
                }
                if (opcode !== FRAME && opcode !== CLOSE) continue;
                const message = JSON.parse(body.toString('utf8'));
                if (opcode === CLOSE) throw new Error(message.message || 'Discord closed the connection.');
                if (this.pending?.matches(message)) {
                    const error = message.evt === 'ERROR'
                        ? new Error(message.data?.message || 'Discord rejected the request.')
                        : null;
                    this.pending.finish(error, message);
                }
            }
        } catch (error) {
            this.disconnect(error);
        }
    }

    send(opcode, body) {
        const header = Buffer.alloc(8);
        header.writeUInt32LE(opcode, 0);
        header.writeUInt32LE(body.length, 4);
        this.socket.write(Buffer.concat([header, body]));
    }

    request(opcode, payload, matches) {
        return new Promise((resolve, reject) => {
            if (!this.connected) {
                reject(new Error('Discord disconnected.'));
                return;
            }
            const timer = setTimeout(() => this.disconnect(new Error('Discord did not respond.')), 2500);
            this.pending = {
                matches,
                finish: (error, message) => {
                    clearTimeout(timer);
                    this.pending = null;
                    if (error) reject(error);
                    else resolve(message);
                },
            };
            this.send(opcode, Buffer.from(JSON.stringify(payload)));
        });
    }

    setActivity(activity) {
        const nonce = randomUUID();
        return this.request(FRAME, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce },
            message => message.nonce === nonce);
    }

    disconnect(error) {
        this.pending?.finish(error);
        this.socket.destroy();
    }

    close() {
        this.disconnect(new Error('Discord connection closed.'));
    }
}
