# Browpilot

Browser MCP for AI agents. Connect Codex, Claude Code and compatible MCP clients to a browser profile you choose.

This repository distributes the Browpilot companion, extension packages, setup instructions and privacy policy. The extension requires the companion on the same computer as your browser.

## Install the companion

Requires Node.js 20 or newer.

```sh
npm install -g https://github.com/michael-ltm/browpilot/releases/download/v0.2.5/john523100-browpilot-0.2.5.tgz
browpilot install codex
# Or: browpilot install claude
```

Restart your MCP client after registration. If its CLI is unavailable, use `browpilot config codex` or `browpilot config claude` and copy the generated configuration into your client settings. The package provides the `browpilot` command; the legacy `claude-browser` command was removed in 0.2.2.

### OpsPanel

OpsPanel lists Browpilot in its plugin center (signed catalog): install it there and the panel shows which profiles are online and which agent session holds which tab. Version 0.2.4 adds the read-only `browser_overview` tool behind that view; the plugin package bundles all of its dependencies, so its single checksum covers everything that runs.

## Install and connect the extension

Install Browpilot from the [Chrome Web Store](https://chromewebstore.google.com/detail/kglhakgapoegbnnbobnmnebmbljehcid). Version 0.2.2 is published there; newer versions appear after review. For Edge or an unpacked copy, run `browpilot extension-path` and load that directory using Developer mode → Load unpacked at `chrome://extensions` or `edge://extensions`.

1. Ask your AI client to call `browser_list_instances`.
2. Choose an exact local instance ID and call `browser_open_instance`.
3. The companion opens a pairing tab in that profile and waits for verified connection.
4. Call `browser_get_tabs`, then inspect pages, capture screenshots, click or type as needed.

For a custom installation, use `browser_register_instance` with its executable, user-data directory and profile directory. Installed, enabled and connected are separate states. Once paired, calls to a selected offline profile can reopen it. Refresh tabs and snapshots after restart; old tab IDs and element references can no longer be trusted. Already-dispatched mutations are never automatically replayed.

### Connection refused or an outdated broker

The popup shows "Connection refused" when the companion does not accept the extension, usually because it is older than the extension. Update the companion with the command above and restart the AI clients. `browser_status` lists refused extension ids and the broker version; `~/.browpilot/broker.log` records them.

From 0.2.5 on, a newer companion replaces an older broker by itself unless another session is using it. A broker from 0.2.4 or earlier cannot be replaced this way: `browser_status` shows the command that stops it, or restart the computer. Also remove old `npx @john523100/claude-browser` registrations, which would start it again.

`browser_install_extension` opens a configured store page or the browser's extension settings; installation requires confirmation in the browser. The assigned Chrome Store ID `kglhakgapoegbnnbobnmnebmbljehcid` is included in the companion defaults; additional store IDs can be configured in its allowlist. Configuration is stored at `~/.browpilot/config.json`; an existing `~/.claude-browser` directory is moved there on first start.

## Grok and other remote clients

The companion supports authenticated Streamable HTTP MCP:

```sh
# Set BROWPILOT_HTTP_TOKEN to a random secret of at least 32 characters.
# Set BROWPILOT_HTTP_ORIGINS to your exact public HTTPS origin when using a proxy.
browpilot serve --port 8788
```

Every request to `http://127.0.0.1:8788/mcp` needs `Authorization: Bearer <your-secret>`. Cloud clients need a separately configured HTTPS tunnel/proxy to that endpoint. Do not expose broker port 8787. Grok availability depends on the client/account; a real Grok cloud connection has not been verified for this release. Each HTTP session owns separate profile selection, references and broker connection.

## Debug another extension

Use `browser_developer`: `launch` a dedicated Chromium profile or `connect` an already-enabled loopback CDP port, then `targets` → `attach` → `contexts` → `evaluate`. Provide the actual target session and execution context. `command` supports breakpoints, script source, Runtime and Network CDP commands; `events` returns a bounded event buffer.

Daily default directories are refused by developer launch. Normal profile startup uses `browser_open_instance`. Loading an unpacked extension by launch flag is browser/version dependent; Chromium or Chrome for Testing is suitable. There is no claim of unrestricted access to every protected browser context.

## Store status

Chrome: version 0.2.2 is published at https://chromewebstore.google.com/detail/kglhakgapoegbnnbobnmnebmbljehcid. The next store version will be 0.2.5; since 0.2.3 the extension has the `management` permission for the `browser_extensions` tool (see [permission audit](PERMISSIONS.md)). 0.2.5 adds no permission; its content security policy also allows requests to `http://127.0.0.1`, used only to tell a companion that refuses the extension from one that is not running. Chrome asks existing users to approve the new permission after the update.

Edge: a submission ZIP is available in the release; no Edge store approval or publication is claimed.

See [review setup instructions](TESTING.md) for a direct MCP test without an AI provider account.

## Validation and privacy

Version 0.2.5 passed 497 automated tests and workspace type checks on Linux. In real Linux Chromium it verified scrolled-page clicks, snapshot state on a 71-switch page and the popup's refused state, and with real processes the replacement of an older broker. Version 0.2.3 passed 469 automated tests and workspace type checks on Linux (Windows CI still has known path-specific failures in developer-launch and local-discovery tests). Its real-input changes were verified in Chrome against React 18 and Vue 3 forms. Version 0.2.2 passed 442 automated tests, workspace type checks and builds. Real Linux Chromium verified offline installation evidence, cold startup/pairing, MCP tab control, automatic restart and evaluation in a second independent extension worker. Windows/macOS and actual Edge have not received equivalent live testing.

See [Privacy policy](privacy.md). Tool results reach the MCP client and its AI provider; remote access also uses the tunnel/proxy you configure. No built-in analytics or hosted collection service is included.

Report issues in [this repository](https://github.com/michael-ltm/browpilot/issues), without private browsing data. Browpilot is independent of OpenAI, Anthropic, xAI, Google and Microsoft. Distributed under the Apache-2.0 license. Source code: [michael-ltm/browpilot-src](https://github.com/michael-ltm/browpilot-src).
