// packages/shared/src/protocol.ts  — THE FIXED CONTRACT. Use these exact names/types everywhere.

export type Role = 'browser' | 'agent';

export interface JsonRpcRequest<P = unknown> { jsonrpc: '2.0'; id: number | string; method: string; params?: P; }
export interface JsonRpcNotification<P = unknown> { jsonrpc: '2.0'; method: string; params?: P; }
export interface JsonRpcSuccess<R = unknown> { jsonrpc: '2.0'; id: number | string; result: R; }
export interface JsonRpcErrorResponse { jsonrpc: '2.0'; id: number | string | null; error: { code: number; message: string; data?: unknown }; }
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcSuccess | JsonRpcErrorResponse;

export const ErrorCode = {
  PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603,
  EXTENSION_DISCONNECTED: 1001, TAB_NOT_FOUND: 1002, STALE_REF: 1003, CDP_ERROR: 1004, LEASE_DENIED: 1005, TIMEOUT: 1006, UNAUTHORIZED: 1007, AMBIGUOUS_PROFILE: 1008,
} as const;

// Methods: agent -> extension (routed by broker). Constant values are the wire 'method' strings.
export const Method = {
  EXECUTE_CDP: 'executeCdp', GET_TABS: 'getTabs', NEW_TAB: 'newTab', SWITCH_TAB: 'switchTab',
  CLOSE_TAB: 'closeTab', GET_HISTORY: 'getHistory', ATTACH: 'attach', DETACH: 'detach',
  GET_CONSOLE: 'getConsole', SUBSCRIBE_EVENTS: 'subscribeEvents', GET_EVENTS: 'getEvents', PING: 'ping',
  LIST_PROFILES: 'listProfiles', GET_PROFILE_STATUS: 'getProfileStatus', GET_PROFILE_LOGS: 'getProfileLogs',
  LIST_LOCAL_INSTANCES: 'listLocalInstances', REGISTER_LOCAL_INSTANCE: 'registerLocalInstance',
  ENSURE_LOCAL_INSTANCE: 'ensureLocalInstance', INSTALL_LOCAL_EXTENSION: 'installLocalExtension', PAIR_LOCAL_PROFILE: 'pairLocalProfile',
  LIST_EXTENSIONS: 'listExtensions', MANAGE_EXTENSION: 'manageExtension', MESSAGE_EXTENSION: 'messageExtension',
  GET_OVERVIEW: 'getOverview', RETIRE_BROKER: 'retireBroker',
} as const;

// Notifications: extension -> agent (routed/buffered by broker)
export const Notif = { ON_CDP_EVENT: 'onCDPEvent', ON_CONSOLE: 'onConsole', ON_STATUS: 'onStatus', ON_PROFILE_CHANGE: 'onProfileChange' } as const;

export interface CdpTarget { tabId?: number; targetId?: string; }
export interface ExecuteCdpParams { target: CdpTarget; method: string; params?: Record<string, unknown>; timeoutMs?: number; browserId?: string; }
export type ExecuteCdpResult = unknown;
export interface AttachParams { tabId: number; browserId?: string; }
export interface DetachParams { tabId: number; browserId?: string; }
export interface TabInfo { id: number; url?: string; title?: string; active?: boolean; windowId?: number; }
export interface GetTabsParams { browserId?: string; }
export interface GetTabsResult { tabs: TabInfo[]; }
export interface NewTabParams { url?: string; browserId?: string; }
export type NewTabResult = TabInfo;
export interface SwitchTabParams { tabId: number; browserId?: string; }
export interface CloseTabParams { tabId: number; browserId?: string; }
export interface GetHistoryParams { query: string; limit?: number; browserId?: string; }
export interface HistoryEntry { url: string; title?: string; lastVisitTime?: number; visitCount?: number; }
export interface GetHistoryResult { entries: HistoryEntry[]; }
// Other extensions installed in the profile (chrome.management). Chrome does not let
// chrome.debugger attach to another extension's pages, so extensions are driven through
// management actions and cross-extension messages instead.
export interface ExtensionInfo {
  id: string; name: string; version: string; enabled: boolean; installType: string; type: string;
  optionsUrl?: string; description?: string; mayDisable: boolean; isSelf: boolean; disabledReason?: string;
}
export interface ListExtensionsParams { browserId?: string; }
export interface ListExtensionsResult { extensions: ExtensionInfo[]; }
export type ManageExtensionAction = 'reload' | 'enable' | 'disable' | 'open_options';
export interface ManageExtensionParams { id: string; action: ManageExtensionAction; browserId?: string; }
export interface ManageExtensionResult { extension?: ExtensionInfo; tabId?: number; detail?: string; }
// chrome.runtime.sendMessage(id, message): the target answers from chrome.runtime.onMessageExternal.
export interface MessageExtensionParams { id: string; message: unknown; timeoutMs?: number; browserId?: string; }
export interface MessageExtensionResult { response: unknown; }
export interface ConsoleEntry { tabId: number; level: string; text: string; timestamp: number; args?: unknown[]; url?: string; line?: number; }
export interface GetConsoleParams { tabId?: number; filter?: string; since?: number; browserId?: string; }
export interface GetConsoleResult { entries: ConsoleEntry[]; }
// Generic CDP event capture: subscribe by method prefix (e.g. 'Network.', 'Debugger.'),
// the broker buffers matching forwarded events, then GET_EVENTS reads them.
export interface CdpEvent { tabId?: number; method: string; params: unknown; timestamp: number; }
export interface SubscribeEventsParams { prefixes: string[]; replace?: boolean; browserId?: string; }
export interface SubscribeEventsResult { prefixes: string[]; }
export interface GetEventsParams { tabId?: number; methodPrefix?: string; since?: number; limit?: number; clear?: boolean; browserId?: string; }
export interface GetEventsResult { events: CdpEvent[]; }
export interface OnCdpEventParams { source: CdpTarget; method: string; params: unknown; }
export type OnConsoleParams = ConsoleEntry;
export interface OnStatusParams { state: 'connected' | 'disconnected' | 'reconnecting' | 'waiting' | 'rejected'; detail?: string; }

// Auth handshake: FIRST message each client sends after the socket opens.
/** Who an agent session is, for dashboards. opspanelSession is the OpsPanel
 *  terminal session the MCP server was started from (OPSPANEL_SESSION). */
export interface AgentClientInfo { opspanelSession?: string; pid?: number; }
export interface AgentHello { type: 'hello'; role: 'agent'; token: string; sessionId: string; client?: AgentClientInfo; }
export interface BrowserHello { type: 'hello'; role: 'browser'; extensionId: string; instanceId: string; label: string; }
export type Hello = AgentHello | BrowserHello;

export type ProfileStatus = 'connected' | 'disconnected' | 'reconnecting';
export interface ProfileInfo {
  browserId: string;
  label: string;
  status: ProfileStatus;
  connectedAt: number;
  lastSeen: number;
  lastError?: { message: string; at: number };
  reconnectCount: number;
  tabCount: number;
}
export interface ProfileEvent { at: number; kind: 'connect' | 'disconnect' | 'error' | 'reconnect'; detail?: string; }
export interface ListProfilesResult { profiles: ProfileInfo[]; }
export interface AgentInfo { sessionId: string; connectedAt: number; opspanelSession?: string; pid?: number; tabs: number; }
export interface LeaseInfo { browserId: string; label?: string; tabId: number; sessionId: string; opspanelSession?: string; since: number; }
/** Read-only snapshot for dashboards: profiles, connected agents and which tab each one holds. */
export interface OverviewResult { profiles: ProfileInfo[]; agents: AgentInfo[]; leases: LeaseInfo[]; }
export interface GetProfileStatusParams { browserId?: string; }
/** An extension whose id this broker does not accept (it can never connect until that changes). */
export interface RefusedExtension { extensionId: string; count: number; lastAt: number; }
/** GET_PROFILE_STATUS without a browserId. brokerVersion and refused are absent on brokers before 0.2.5. */
export interface BrokerStatusResult { profiles: ProfileInfo[]; brokerVersion?: string; refused?: RefusedExtension[]; }
/** RETIRE_BROKER: step down so a newer companion can take the port; declined while other sessions are active. */
export interface RetireBrokerResult { retiring: boolean; reason?: string; }
export interface GetProfileLogsParams { browserId?: string; limit?: number; }
export interface GetProfileLogsResult { events: ProfileEvent[]; }
export interface AmbiguousProfileData { profiles: ProfileInfo[]; }
export interface OnProfileChangeParams extends ProfileInfo {}

export interface Config {
  port: number; token: string; extensionId: string;
  extensionIds?: string[];
  storeUrls?: Partial<Record<'chrome' | 'edge' | 'chromium', string>>;
}
/** WebSocket close code for a peer the broker does not accept (bad token or extension id). */
export const CLOSE_UNAUTHORIZED = 4001;
export const DEFAULT_PORT = 8787;
export const CONFIG_DIR = '.browpilot';   // under os.homedir()
/** Pre-rename config dir, moved to CONFIG_DIR on first start. */
export const LEGACY_CONFIG_DIR = '.claude-browser';
export const CONFIG_FILE = 'config.json';
