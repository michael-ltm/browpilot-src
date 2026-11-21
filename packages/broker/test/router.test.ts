import { describe, it, expect, vi } from 'vitest';
import { Router } from '../src/router.js';
import { ProfileRegistry } from '../src/profiles.js';
import { ErrorCode, Method, Notif, type JsonRpcMessage, type JsonRpcRequest } from '@browpilot/shared';

function setup() {
  const registry = new ProfileRegistry();
  const router = new Router(registry);
  const browserSends: Record<string, JsonRpcMessage[]> = {};
  const agentSends: JsonRpcMessage[] = [];
  function connectBrowser(id: string, label = id) {
    browserSends[id] = [];
    registry.connected(id, label);
    router.registerBrowser(id, (m) => browserSends[id]!.push(m));
  }
  router.registerAgent('s1', (m) => agentSends.push(m));
  const lastFwd = (id: string) => browserSends[id]!.filter((m) => 'method' in m && 'id' in m).at(-1) as JsonRpcRequest;
  return { registry, router, browserSends, agentSends, connectBrowser, lastFwd };
}

describe('Router multi-browser routing', () => {
  it('auto-routes to the sole connected profile when browserId is omitted', async () => {
    const t = setup(); t.connectBrowser('a');
    const p = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 7, method: Method.GET_TABS, params: {} });
    const fwd = t.lastFwd('a');
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', id: fwd.id, result: { tabs: [] } });
    expect(await p).toEqual({ jsonrpc: '2.0', id: 7, result: { tabs: [] } });
  });

  it('returns AMBIGUOUS_PROFILE with the candidate list when >1 connected and none specified', async () => {
    const t = setup(); t.connectBrowser('a', 'A'); t.connectBrowser('b', 'B');
    const res = (await t.router.routeRequest('s1', { jsonrpc: '2.0', id: 1, method: Method.GET_TABS, params: {} })) as any;
    expect(res.error.code).toBe(ErrorCode.AMBIGUOUS_PROFILE);
    expect(res.error.data.profiles.map((p: any) => p.browserId).sort()).toEqual(['a', 'b']);
  });

  it('routes to the named profile when browserId is given', async () => {
    const t = setup(); t.connectBrowser('a'); t.connectBrowser('b');
    const p = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 2, method: Method.GET_TABS, params: { browserId: 'b' } });
    expect(t.browserSends['a']!.length).toBe(0);
    const fwd = t.lastFwd('b');
    t.router.handleBrowserMessage('b', { jsonrpc: '2.0', id: fwd.id, result: { tabs: [] } });
    await p;
    expect(t.browserSends['b']!.length).toBe(1);
  });

  it('routes by profile LABEL when the param is a label, not a browserId', async () => {
    const t = setup(); t.connectBrowser('a', 'Work'); t.connectBrowser('b', 'Home');
    // 'Work' is a's label (not a browserId) — should still resolve to browser 'a'.
    const p = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 3, method: Method.GET_TABS, params: { browserId: 'Work' } });
    expect(t.browserSends['b']!.length).toBe(0);
    const fwd = t.lastFwd('a');
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', id: fwd.id, result: { tabs: [] } });
    await p;
    expect(t.browserSends['a']!.length).toBe(1);
  });

  it('errors "not connected" when the profile id/label is unknown (does not silently auto-route)', async () => {
    const t = setup(); t.connectBrowser('a', 'Work');
    const res = (await t.router.routeRequest('s1', { jsonrpc: '2.0', id: 4, method: Method.GET_TABS, params: { browserId: 'nope' } })) as any;
    expect(res.error.code).toBe(ErrorCode.EXTENSION_DISCONNECTED);
    expect(String(res.error.message)).toMatch(/not connected/);
    expect(t.browserSends['a']!.length).toBe(0);
  });

  it('serves listProfiles locally', async () => {
    const t = setup(); t.connectBrowser('a', 'A');
    const res = (await t.router.routeRequest('s1', { jsonrpc: '2.0', id: 3, method: Method.LIST_PROFILES, params: {} })) as any;
    expect(res.result.profiles[0]).toMatchObject({ browserId: 'a', label: 'A', status: 'connected' });
  });

  it('answers a browser-originated ping with {pong:true}', () => {
    const t = setup(); t.connectBrowser('a');
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', id: 99, method: Method.PING });
    expect(t.browserSends['a']!.at(-1)).toEqual({ jsonrpc: '2.0', id: 99, result: { pong: true } });
  });

  it('isolates disconnect: only the dropped profile\'s pending rejects', async () => {
    const t = setup(); t.connectBrowser('a'); t.connectBrowser('b');
    const pa = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 10, method: Method.GET_TABS, params: { browserId: 'a' } });
    const pb = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 11, method: Method.GET_TABS, params: { browserId: 'b' } });
    t.router.onBrowserDisconnect('a');
    expect((await pa as any).error.code).toBe(ErrorCode.EXTENSION_DISCONNECTED);
    const fwdB = t.lastFwd('b');
    t.router.handleBrowserMessage('b', { jsonrpc: '2.0', id: fwdB.id, result: { tabs: [] } });
    expect((await pb as any).result).toEqual({ tabs: [] });
    // an onProfileChange was broadcast for 'a'
    expect(t.agentSends.some((m) => 'method' in m && m.method === Notif.ON_PROFILE_CHANGE)).toBe(true);
  });

  it('leases are per (browserId, tabId): same tabId on different profiles does not collide', async () => {
    const t = setup(); t.connectBrowser('a'); t.connectBrowser('b');
    const pa = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 20, method: Method.ATTACH, params: { tabId: 1, browserId: 'a' } });
    const pb = t.router.routeRequest('s2DifferentSession', { jsonrpc: '2.0', id: 21, method: Method.ATTACH, params: { tabId: 1, browserId: 'b' } });
    // neither is LEASE_DENIED (different browsers)
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', id: t.lastFwd('a').id, result: {} });
    t.router.handleBrowserMessage('b', { jsonrpc: '2.0', id: t.lastFwd('b').id, result: {} });
    expect((await pa as any).result).toEqual({});
    expect((await pb as any).result).toEqual({});
  });

  it('tags browser notifications with browserId before broadcasting to agents', () => {
    const t = setup(); t.connectBrowser('a');
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', method: Notif.ON_CDP_EVENT, params: { source: { tabId: 1 }, method: 'Page.loadEventFired', params: {} } });
    const note = t.agentSends.find((m) => 'method' in m && m.method === Notif.ON_CDP_EVENT) as any;
    expect(note.params.browserId).toBe('a');
  });

  it('reports tabCount from active leases via the registry', async () => {
    const t = setup(); t.connectBrowser('a');
    const p = t.router.routeRequest('s1', { jsonrpc: '2.0', id: 30, method: Method.ATTACH, params: { tabId: 7, browserId: 'a' } });
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', id: t.lastFwd('a').id, result: {} });
    await p;
    expect(t.registry.get('a')!.tabCount).toBe(1);
  });
});

describe('Router overview', () => {
  it('lists agents with their OpsPanel session and which tabs they lease since when', async () => {
    const t = setup(); t.connectBrowser('a', 'Work');
    t.router.registerAgent('s2', () => {}, { opspanelSession: 'term-9', pid: 42 });
    const p = t.router.routeRequest('s2', { jsonrpc: '2.0', id: 40, method: Method.ATTACH, params: { tabId: 5, browserId: 'a' } });
    t.router.handleBrowserMessage('a', { jsonrpc: '2.0', id: t.lastFwd('a').id, result: {} });
    await p;
    const res = (await t.router.routeRequest('s1', { jsonrpc: '2.0', id: 41, method: Method.GET_OVERVIEW, params: {} })) as any;
    const o = res.result;
    expect(o.profiles.map((x: any) => x.label)).toEqual(['Work']);
    expect(o.agents.find((x: any) => x.sessionId === 's2')).toMatchObject({ opspanelSession: 'term-9', pid: 42, tabs: 1 });
    expect(o.agents.find((x: any) => x.sessionId === 's1')).toMatchObject({ tabs: 0 });
    expect(o.leases).toEqual([expect.objectContaining({ browserId: 'a', label: 'Work', tabId: 5, sessionId: 's2', opspanelSession: 'term-9' })]);
    expect(o.leases[0].since).toBeGreaterThan(0);

    t.router.onAgentDisconnect('s2');
    const after = ((await t.router.routeRequest('s1', { jsonrpc: '2.0', id: 42, method: Method.GET_OVERVIEW, params: {} })) as any).result;
    expect(after.leases).toEqual([]);
    expect(after.agents.map((x: any) => x.sessionId)).toEqual(['s1']);
  });
});
