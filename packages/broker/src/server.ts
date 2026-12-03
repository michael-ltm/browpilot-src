import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { IncomingMessage } from 'node:http';
import {
  type AgentClientInfo,
  type Config,
  type Hello,
  type JsonRpcMessage,
  type JsonRpcRequest,
} from '@browpilot/shared';
import { Router } from './router.js';
import { ProfileRegistry } from './profiles.js';
import { CLOSE_UNAUTHORIZED, CONFIG_DIR, ErrorCode, Method, type RetireBrokerResult } from '@browpilot/shared';
import { readPackageVersion } from '@browpilot/shared/node';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalBrowserManager } from './local/index.js';
import { routeWithLifecycle } from './lifecycle-rpc.js';
import { withReleaseDefaults } from './release-config.js';

const HOST = '127.0.0.1';
const DEFAULT_HEARTBEAT_MS = 30_000;
/** A retiring broker keeps other sessions waiting this long, so the newer companion binds the port first. */
const RETIRE_GRACE_MS = 1_000;
/** WebSocket close code "service restart". */
const CLOSE_RESTART = 1012;
const VERSION = readPackageVersion(dirname(fileURLToPath(import.meta.url)));

export interface ServerDeps {
  router?: Router;
  registry?: ProfileRegistry;
  heartbeatMs?: number;
  localManager?: LocalBrowserManager;
  log?: (message: string) => void;
  /** Reported to agents so a newer companion can tell it is talking to an old broker. */
  version?: string;
  /** Called once the server has shut down because a newer companion asked for the port. */
  onRetired?: () => void;
}

export interface BrokerServer {
  readonly port: number;
  readonly host: string;
  readonly router: Router;
  close(): Promise<void>;
  /** Returns true when a browser socket is connected and authenticated. */
  hasBrowserConnection(): boolean;
  /** Fires when the browser (re)connects. */
  onBrowserConnected(cb: () => void): void;
  offBrowserConnected(cb: () => void): void;
  /** Force-close the current browser socket (soak-test hook). */
  dropBrowserConnection(): void;
}

interface LiveSocket extends WebSocket {
  isAlive: boolean;
  role?: 'browser' | 'agent';
  sessionId?: string;
  browserId?: string;
}

function originAllowed(req: IncomingMessage, extensionIds: string[]): boolean {
  const origin = req.headers.origin;
  // The node ws client (agent) sends no Origin; only browser pages carry one.
  if (origin === undefined) return true;
  return extensionIds.some(id => origin === `chrome-extension://${id}`);
}

export function startServer(config: Config, deps: ServerDeps = {}): Promise<BrokerServer> {
  config = withReleaseDefaults(config);
  const registry = deps.registry ?? new ProfileRegistry();
  const router = deps.router ?? new Router(registry, deps.version ?? VERSION);
  const extensionIds = [...new Set([config.extensionId, ...(config.extensionIds ?? [])])];
  const local = deps.localManager ?? new LocalBrowserManager({ configDir: join(homedir(), CONFIG_DIR), extensionIds, storeUrls: config.storeUrls, connectedIds: () => router.connectedBrowserIds() });
  const log = deps.log ?? ((message: string) => console.log(message)); // eslint-disable-line no-console
  const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  const noteRefused = (extensionId: string): void => {
    if (registry.refuse(extensionId)) log(`[browpilot-broker] refused extension ${extensionId}: allowed ids are ${extensionIds.join(', ')}`);
  };

  const wss = new WebSocketServer({
    host: HOST,
    port: config.port,
    verifyClient: ({ req }, done) => {
      if (originAllowed(req, extensionIds)) {
        done(true);
      } else {
        const extensionId = /^chrome-extension:\/\/([a-p]{32})$/.exec(req.headers.origin ?? '')?.[1];
        if (extensionId) noteRefused(extensionId);
        done(false, 401, 'Unauthorized');
      }
    },
  });

  const browsers = new Map<string, LiveSocket>();
  const browserConnectedCallbacks = new Set<() => void>();
  /** Requests being handled, per agent session. */
  const inFlight = new Map<string, number>();
  let retiring = false;

  /** Step down for a newer companion, unless that would interrupt another session. */
  const retire = (sessionId: string): RetireBrokerResult => {
    if (retiring) return { retiring: true };
    if (router.othersHoldTabs(sessionId) || [...inFlight.values()].some((n) => n > 0)) {
      return { retiring: false, reason: 'it is in use by another session' };
    }
    retiring = true;
    log('[browpilot-broker] retiring: a newer companion is taking over');
    clearInterval(heartbeat);
    // Frees the port at once; the callback runs when the last socket is gone.
    wss.close(() => deps.onRetired?.());
    for (const ws of browsers.values()) ws.terminate();
    setTimeout(() => { for (const c of wss.clients) c.terminate(); }, RETIRE_GRACE_MS);
    return { retiring: true };
  };

  wss.on('connection', (raw: WebSocket, req: IncomingMessage) => {
    const ws = raw as LiveSocket;
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const browserOrigin = req.headers.origin;

    ws.once('message', (data: RawData) => {
      let hello: Hello;
      try {
        hello = JSON.parse(data.toString()) as Hello;
      } catch {
        ws.close(4002, 'bad hello');
        return;
      }

      if (hello.type !== 'hello') {
        ws.close(4002, 'expected hello');
        return;
      }

      if (hello.role === 'browser') {
        if (!extensionIds.includes(hello.extensionId) || browserOrigin !== `chrome-extension://${hello.extensionId}` || typeof hello.instanceId !== 'string' || !hello.instanceId || typeof hello.label !== 'string') {
          ws.close(CLOSE_UNAUTHORIZED, 'UNAUTHORIZED');
          return;
        }
        const browserId = hello.instanceId;
        ws.role = 'browser';
        ws.browserId = browserId;
        // Replace a stale socket for the same profile.
        const prev = browsers.get(browserId);
        if (prev && prev !== ws) prev.terminate();
        browsers.set(browserId, ws);
        registry.connected(browserId, hello.label);
        attachBrowser(ws, browserId, router, local, () => {
          if (browsers.get(browserId) === ws) {
            browsers.delete(browserId);
            return true;
          }
          return false;
        });
        router.announceProfileChange(browserId);
        for (const cb of browserConnectedCallbacks) cb();
        return;
      }

      if (hello.role === 'agent') {
        if (hello.token !== config.token) {
          ws.close(CLOSE_UNAUTHORIZED, 'UNAUTHORIZED');
          return;
        }
        ws.role = 'agent';
        ws.sessionId = hello.sessionId;
        attachAgent(ws, hello.sessionId, router, local, { inFlight, isRetiring: () => retiring, retire }, hello.client);
        return;
      }

      ws.close(4002, 'unknown role');
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const ws = client as LiveSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  return new Promise<BrokerServer>((resolve, reject) => {
    wss.once('error', reject);
    wss.once('listening', () => {
      const addr = wss.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : config.port;
      resolve({
        port,
        host: HOST,
        router,
        hasBrowserConnection(): boolean {
          for (const ws of browsers.values()) if (ws.readyState === WebSocket.OPEN) return true;
          return false;
        },
        onBrowserConnected(cb: () => void): void {
          browserConnectedCallbacks.add(cb);
        },
        offBrowserConnected(cb: () => void): void {
          browserConnectedCallbacks.delete(cb);
        },
        dropBrowserConnection(): void {
          for (const ws of browsers.values()) ws.terminate();
          browsers.clear();
        },
        close: () =>
          new Promise<void>((res) => {
            clearInterval(heartbeat);
            for (const c of wss.clients) (c as WebSocket).terminate();
            wss.close(() => res());
          }),
      });
    });
  });
}

function attachBrowser(ws: LiveSocket, browserId: string, router: Router, local: LocalBrowserManager, onClose: () => boolean): void {
  router.registerBrowser(browserId, (msg: JsonRpcMessage) => ws.send(JSON.stringify(msg)));
  ws.on('message', (data: RawData) => {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(data.toString()) as JsonRpcMessage;
    } catch {
      return;
    }
    if ('method' in msg && msg.method === Method.PAIR_LOCAL_PROFILE && 'id' in msg) {
      const nonce = (msg.params as { nonce?: unknown } | undefined)?.nonce;
      void (typeof nonce === 'string' ? local.pair(nonce, browserId) : Promise.resolve(false))
        .then(ok => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { paired: ok } })); })
        .catch(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: 1000, message: 'Could not persist profile pairing' } })); });
      return;
    }
    router.handleBrowserMessage(browserId, msg);
  });
  ws.on('close', () => {
    // A same-instanceId reconnect replaces this socket synchronously; the stale
    // socket's async close must NOT tear down the new registration. Only run the
    // router disconnect when this ws is still the live socket for the profile.
    if (onClose()) router.onBrowserDisconnect(browserId);
  });
}

interface RetireControl {
  inFlight: Map<string, number>;
  isRetiring: () => boolean;
  retire: (sessionId: string) => RetireBrokerResult;
}

function attachAgent(ws: LiveSocket, sessionId: string, router: Router, local: LocalBrowserManager, control: RetireControl, client?: AgentClientInfo): void {
  // Only plain fields from the hello reach dashboards.
  const info: AgentClientInfo | undefined = client && typeof client === 'object'
    ? { ...(typeof client.opspanelSession === 'string' ? { opspanelSession: client.opspanelSession.slice(0, 128) } : {}), ...(Number.isInteger(client.pid) ? { pid: client.pid } : {}) }
    : undefined;
  router.registerAgent(sessionId, (msg: JsonRpcMessage) => ws.send(JSON.stringify(msg)), info);
  ws.on('message', (data: RawData) => {
    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(data.toString()) as JsonRpcMessage;
    } catch {
      return;
    }
    if ('method' in msg && 'id' in msg) {
      if (msg.method === Method.RETIRE_BROKER) {
        const result = control.retire(sessionId);
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
        if (result.retiring) ws.close(CLOSE_RESTART, 'retired');
        return;
      }
      // Nothing new starts on a broker that is going away: its outcome would be lost.
      if (control.isRetiring()) {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: ErrorCode.EXTENSION_DISCONNECTED, message: 'Browpilot broker is restarting after an update; retry in a few seconds' } }));
        return;
      }
      const { inFlight } = control;
      inFlight.set(sessionId, (inFlight.get(sessionId) ?? 0) + 1);
      void routeWithLifecycle(router, local, sessionId, msg as JsonRpcRequest).then((resp) => {
        if (inFlight.has(sessionId)) inFlight.set(sessionId, inFlight.get(sessionId)! - 1);
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(resp));
      });
    }
  });
  ws.on('close', () => {
    control.inFlight.delete(sessionId);
    router.onAgentDisconnect(sessionId);
  });
}
