import { describe, it, expect, vi, afterEach } from 'vitest';
import { Method, type JsonRpcRequest } from '@browpilot/shared';
import { BrokerClient, stopBrokerCommand, type ClientSocket } from '../src/client.js';

/** A broker that answers by method; 'close' is driven by the test. */
class BrokerSocket implements ClientSocket {
  handlers: Record<string, ((arg: unknown) => void)[]> = {};
  requests: string[] = [];
  constructor(private readonly answers: Record<string, unknown>) {
    queueMicrotask(() => this.emit('open'));
  }
  on(event: string, cb: (arg: unknown) => void): this {
    (this.handlers[event] ??= []).push(cb);
    return this;
  }
  send(data: string): void {
    const msg = JSON.parse(data) as JsonRpcRequest;
    if (!msg.method) return;
    this.requests.push(msg.method);
    queueMicrotask(() => this.emit('message', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: this.answers[msg.method] })));
  }
  close(): void { this.emit('close'); }
  emit(event: string, arg?: unknown): void { for (const cb of this.handlers[event] ?? []) cb(arg); }
}

const status = (brokerVersion?: string) => ({ profiles: [], ...(brokerVersion ? { brokerVersion } : {}) });
const tick = () => new Promise((r) => setTimeout(r, 5));

async function connect(...brokers: Array<Record<string, unknown>>) {
  const sockets: BrokerSocket[] = [];
  const client = new BrokerClient({
    token: 't', sessionId: 's', version: '0.2.10', spawnBroker: () => {}, delay: () => Promise.resolve(),
    socketFactory: () => {
      const s = new BrokerSocket(brokers[Math.min(sockets.length, brokers.length - 1)]!);
      sockets.push(s);
      return s;
    },
  });
  await client.connectWithRetry();
  await tick();
  return { client, sockets };
}

describe('BrokerClient and an older running broker', () => {
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  afterEach(() => stderr.mockClear());

  it.each(['0.2.10', '0.2.11', '0.3.0'])('leaves a broker at %s alone', async (version) => {
    const { client, sockets } = await connect({ [Method.GET_PROFILE_STATUS]: status(version) });
    expect(sockets[0]!.requests).toEqual([Method.GET_PROFILE_STATUS]);
    expect(client.brokerNotice).toBeNull();
    client.close();
  });

  it('asks an older broker to retire and has no complaint about its replacement', async () => {
    const { client, sockets } = await connect(
      { [Method.GET_PROFILE_STATUS]: status('0.2.9'), [Method.RETIRE_BROKER]: { retiring: true } },
      { [Method.GET_PROFILE_STATUS]: status('0.2.10') },
    );
    expect(sockets[0]!.requests).toEqual([Method.GET_PROFILE_STATUS, Method.RETIRE_BROKER]);
    sockets[0]!.emit('close');
    await tick();
    expect(sockets).toHaveLength(2);
    expect(client.isOpen).toBe(true);
    expect(client.brokerNotice).toBeNull();
    client.close();
  });

  it('retires only once, then reports that an old client keeps starting it', async () => {
    const { client, sockets } = await connect(
      { [Method.GET_PROFILE_STATUS]: status('0.2.9'), [Method.RETIRE_BROKER]: { retiring: true } },
    );
    sockets[0]!.emit('close');
    await tick();
    expect(sockets[1]!.requests).toEqual([Method.GET_PROFILE_STATUS]);
    expect(client.brokerNotice).toMatch(/older AI client started it again/);
    client.close();
  });

  it('explains how to stop a busy broker instead of interrupting it', async () => {
    const { client } = await connect(
      { [Method.GET_PROFILE_STATUS]: status('0.2.9'), [Method.RETIRE_BROKER]: { retiring: false, reason: 'it is in use by another session' } },
    );
    expect(client.brokerNotice).toContain('in use by another session');
    expect(client.brokerNotice).toContain(stopBrokerCommand(8787));
    expect(stderr).toHaveBeenCalled();
    client.close();
  });

  it('never asks a broker without RETIRE_BROKER, and reports it', async () => {
    const { client, sockets } = await connect({ [Method.GET_PROFILE_STATUS]: status() });
    expect(sockets[0]!.requests).toEqual([Method.GET_PROFILE_STATUS]);
    expect(client.brokerNotice).toMatch(/cannot restart itself/);
    client.close();
  });

  it('names a stop command that exists on each platform', () => {
    expect(stopBrokerCommand(8787, 'darwin')).toMatch(/lsof .*8787/);
    expect(stopBrokerCommand(8787, 'linux')).toBe('fuser -k 8787/tcp');
    expect(stopBrokerCommand(8787, 'win32')).toMatch(/Stop-Process.*8787/);
  });
});
