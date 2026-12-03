import { z } from 'zod';
import {
  Method,
  type ListProfilesResult,
  type ProfileInfo,
  type BrokerStatusResult,
  type RefusedExtension,
  type GetProfileLogsResult,
  type OverviewResult,
} from '@browpilot/shared';
import { defineTool, textResult, type ToolDef, type ToolResult } from './types.js';

function fmt(p: ProfileInfo): string {
  const err = p.lastError ? ` lastError="${p.lastError.message}"` : '';
  return `${p.browserId}  [${p.label}]  ${p.status}  tabs=${p.tabCount} reconnects=${p.reconnectCount}${err}`;
}

function fmtRefused(r: RefusedExtension): string {
  return `refused extension ${r.extensionId}  attempts=${r.count} last=${new Date(r.lastAt).toISOString()}  ` +
    'This broker does not accept that id. If it is Browpilot, update the companion; for your own build, add the id to extensionIds in ~/.browpilot/config.json. Then restart the broker.';
}

const browser_list_profiles = defineTool({
  name: 'browser_list_profiles',
  description: 'List all connected browser profiles with status. When more than one is connected and none is selected, ask the user which to use (via a native choice) then call browser_select_profile.',
  inputSchema: {},
  async handler(_args, ctx): Promise<ToolResult> {
    const res = await ctx.client.request<ListProfilesResult>(Method.LIST_PROFILES, {});
    if (res.profiles.length === 0) return textResult('(no browser profiles connected)');
    return textResult(res.profiles.map(fmt).join('\n'));
  },
});

const browser_select_profile = defineTool({
  name: 'browser_select_profile',
  description: 'Select which connected profile this session drives, by browserId or label. Remembered for the rest of the session.',
  inputSchema: { browserId: z.string().optional(), label: z.string().optional() },
  async handler({ browserId, label }, ctx): Promise<ToolResult> {
    const res = await ctx.client.request<ListProfilesResult>(Method.LIST_PROFILES, {});
    let resolved = browserId;
    if (!resolved && label) {
      const matches = res.profiles.filter(p => p.label === label && p.status === 'connected');
      if (matches.length > 1) return { ...textResult('Multiple connected profiles have that label; pass an exact browserId.'), isError: true };
      resolved = matches[0]?.browserId;
    }
    const connected = resolved !== undefined && res.profiles.some((p) => p.browserId === resolved && p.status === 'connected');
    if (!resolved || !connected) {
      return { ...textResult(`no connected profile matched ${browserId ?? label ?? '(nothing)'}`), isError: true };
    }
    ctx.selectedBrowserId = resolved;
    ctx.refs.clear();
    return textResult(`selected profile ${resolved}`);
  },
});

const browser_status = defineTool({
  name: 'browser_status',
  description: 'Show connection status (connected/disconnected/reconnecting), last error, reconnect count and tab count for a profile, or all profiles when none is given. Without a profile it also shows the broker version and any extension the broker refused.',
  inputSchema: { browserId: z.string().optional() },
  async handler({ browserId }, ctx): Promise<ToolResult> {
    const res = await ctx.client.request<BrokerStatusResult | ProfileInfo | null>(
      Method.GET_PROFILE_STATUS,
      browserId ? { browserId } : {},
    );
    if (res === null) return textResult('(unknown profile)');
    if (!('profiles' in res)) return textResult(fmt(res));
    const notice = ctx.brokerNotice();
    return textResult([
      ...(res.brokerVersion ? [`broker ${res.brokerVersion}`] : []),
      ...(notice ? [notice] : []),
      ...(res.profiles.length > 0 ? res.profiles.map(fmt) : ['(no profiles)']),
      ...(res.refused ?? []).map(fmtRefused),
    ].join('\n'));
  },
});

const browser_logs = defineTool({
  name: 'browser_logs',
  description: 'Recent connect/disconnect/error/reconnect events for a profile (defaults to the selected profile).',
  inputSchema: { browserId: z.string().optional(), limit: z.number().int().positive().optional() },
  async handler({ browserId, limit }, ctx): Promise<ToolResult> {
    const bid = browserId ?? ctx.selectedBrowserId ?? undefined;
    const res = await ctx.client.request<GetProfileLogsResult>(
      Method.GET_PROFILE_LOGS,
      { ...(bid ? { browserId: bid } : {}), ...(limit ? { limit } : {}) },
    );
    if (res.events.length === 0) return textResult('(no events)');
    return textResult(res.events.map((e) => `${new Date(e.at).toISOString()}  ${e.kind}${e.detail ? '  ' + e.detail : ''}`).join('\n'));
  },
});

const browser_overview = defineTool({
  name: 'browser_overview',
  description: 'Read-only JSON snapshot for dashboards: every profile with its status, the agent sessions connected to the broker, and which tab each session holds (with the OpsPanel terminal session it runs in, when known).',
  inputSchema: {},
  annotations: { readOnlyHint: true },
  async handler(_args, ctx): Promise<ToolResult> {
    const res = await ctx.client.request<OverviewResult>(Method.GET_OVERVIEW, {});
    const connected = res.profiles.filter((p) => p.status === 'connected').length;
    return textResult(JSON.stringify({ ...res, connected }));
  },
});

export const profileTools: ToolDef[] = [
  browser_list_profiles, browser_select_profile, browser_status, browser_logs, browser_overview,
] as unknown as ToolDef[];
