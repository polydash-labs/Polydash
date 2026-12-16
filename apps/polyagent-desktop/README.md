# Polyagent desktop

A personal agent for one computer: chat, MCP tools, an E2B desktop sandbox, a local SQLite memory, cron routines, and a read-only view of an Arbitrum ERC-4337 agent wallet.

The web download page lives in [`../polyagent-web`](../polyagent-web).

## Requirements

- Node.js 22+
- pnpm 10+
- Rust stable (1.77 or newer; current Tauri plugins are happier on the latest stable)
- On Linux, the Tauri system packages. Saved API keys use the kernel keyutils store (they last until reboot; GNOME Keyring is not required):

```bash
sudo apt update
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

macOS needs Xcode command line tools. Windows needs Visual Studio Build Tools with the C++ workload. The installer embeds the WebView2 bootstrapper (`bundle.windows.webviewInstallMode` is `embedBootstrapper`). If the runtime is missing, that bootstrapper downloads it. Windows 11 already includes WebView2.

## Setup

From this directory:

```bash
pnpm install
pnpm test
pnpm tauri dev
```

`pnpm install` also installs the E2B host in `computer-host/` (plain npm, so the sandbox driver is a normal `node_modules` tree). The first Rust build downloads crates and takes a few minutes.

`pnpm dev` runs the Vite UI in a browser on port 1420. That preview keeps keys in tab memory only. Stdio MCP servers, the tray, the global hotkey, and the cloud-computer host run under `pnpm tauri dev`.

## Environment

There is one build flag, and it is not a secret:

| Variable | Default | Meaning |
| --- | --- | --- |
| `VITE_POLYAGENT_WALLET_WRITES` | unset | Must be the exact string `on` before the Settings checkbox can enable wallet writes. |

Do not put API keys in `.env`. The Settings screen writes them to the OS credential store under the service name `polyagent`. Windows uses Credential Manager, macOS uses Keychain, and Linux uses the kernel keyring (keyutils). The build enables those native stores. Without them, keyring keeps secrets in a mock store that disappears when the process exits. Linux keys survive logout until the next reboot.

| Keychain account | What it is |
| --- | --- |
| `provider:xai` | xAI API key. Same pattern for `provider:openai`, `provider:openrouter`, and `provider:custom`. |
| `polypad` | Optional Polypad API key for the keyed MCP tools. Reads work without it. |
| `e2b` | E2B API key for the cloud computer. |
| `wallet:token` | Optional Polypad wallet-binding token from `/sign?connect=1`. |
| `wallet:owner` | Reserved. Normal builds never ask for an owner private key. |

Provider keys are sent only to that provider's base URL. The Polypad key is sent only to `https://polypad.family`. The E2B key is sent only to E2B, from the Node host, not from the webview.

## Models

The router defaults to xAI Grok (`https://api.x.ai/v1`, model `grok-4.7`). xAI's current docs use `grok-4.7` for chat. That provider talks to `POST /v1/responses` and streams server-sent events. `response.output_text.delta` is the answer text. `response.completed` ends the stream and carries token usage. There is no `data: [DONE]` line.

OpenAI, OpenRouter, and a custom OpenAI-compatible base URL stay on `/chat/completions`. Change the provider in Settings. A model override replaces the default model name. Leave the override blank to use the provider default.

Web search and X search are xAI server-side tools, `{"type":"web_search"}` and `{"type":"x_search"}`. Both toggles in Settings are on by default. They run inside the request. The old `search_parameters` field is not sent. Sources come from citation annotations on the answer (and from `citations` when xAI includes that list) and show as a collapsed list of links under the message.

Client tools still pause the response. Polyagent runs them only after the approval gate, then continues with `function_call_output` and `previous_response_id`. xAI stores that response for 30 days so the round-trip can continue. Search itself does not open the approval dialog.

Stop aborts the stream. The partial answer stays in the thread and is marked Stopped. A stopped turn does not run a tool that had not started.

Attach or paste a PNG, JPEG, or WebP in the composer, up to 4 MB and 4 images. The file is stored in SQLite next to the message (a column added to existing databases, not a reset) and sent as an image content part when the model can view images. `grok-4.7` can. Thumbnails render in the thread. Image-generation model names are not treated as vision models.

**Research** is a composer toggle on xAI. It asks for a short plan, runs up to four web and X searches, then writes a markdown report. The steps stay visible while it runs and under the finished report, with the same collapsed source list. Research turns search on for that turn. Each search is its own Responses API call, so token use and X search fetch fees add up. X search is billed per fetched post and profile.

**Draw** is a composer toggle on xAI. It calls `POST https://api.x.ai/v1/images/generations` with model `grok-imagine-image-2.0` and `response_format: "b64_json"`, using the same xAI key. The image renders in the thread with a Save link. xAI's models page lists that model at $0.04 per image. The request asks for one image and leaves quality at the service default (`auto`, which the docs say currently uses low for generation and bills the quality that is served).

**Files** are text, Markdown, CSV, TSV, JSON, PDF, and Word `.docx`, up to 2 MB and 4 files. Text is extracted on this computer and sent as context. PDF text comes from the page content streams. Word text comes from `word/document.xml`. Scanned PDFs and unusual encodings can come back empty. The chip in the thread is the file name.

The header shows prompt and completion tokens for the current turn and the open chat. Responses API `input_tokens` and `output_tokens` map onto those counts. Dollar figures appear only after you type USD per million tokens in Settings. Those rates are yours; the app does not ship a price list. X search is billed by xAI per post and profile it fetches, on top of tokens.

## Voice

Voice uses the same xAI key as chat. It is not stored anywhere except the OS keychain, and it is sent only to `api.x.ai`.

Hold to talk records a clip and posts it to `POST https://api.x.ai/v1/stt` with model `grok-voice-transcribe-2.0`. The transcript is sent as a normal message, so tools still go through the approval dialog. xAI's models page lists REST transcription at $0.10 per hour of audio.

Speak on an assistant message, and the Read replies aloud setting, call `POST https://api.x.ai/v1/tts`. The default voice is `eve`. Settings also offers `ara` and `rex`, or a custom voice id from `GET /v1/tts/voices`. Speed is the documented `0.7` to `1.5` range and applies to read-aloud. Text to speech is listed at $15 per million characters.

Hands-free opens `wss://api.x.ai/v1/realtime?model=grok-voice-latest`. `grok-voice-latest` is the alias for `grok-voice-3.0`. The browser cannot set an Authorization header on a WebSocket, so the app first calls `POST https://api.x.ai/v1/realtime/client_secrets` and connects with the `xai-client-secret.` subprotocol. The long-lived key is not put on the socket. The session uses server voice activity detection and PCM at 24 kHz. Web and X search can run on xAI's side. Client tools, including `computer_run_code`, still wait for the approval dialog. Speech-to-speech is listed at $0.08 per minute, plus $0.004 per text input.

Allow microphone in Settings asks the OS for the mic and lists input devices. macOS shows the reason from `NSMicrophoneUsageDescription` in `src-tauri/Info.plist`. Windows WebView2 and Linux WebKit show the system prompt for the same `getUserMedia` call. The chosen device id is saved in the local database, not the keychain.

## Tools

Polypad is connected out of the box through the `polypad-agent` package (npm 2.1.0) to the MCP endpoint in this repo:

`https://polypad.family/api/mcp`

The server identifies itself as 2.7.0 in `polypad/web/lib/agents-api/v2/mcp.ts`. The tool list is loaded live with `tools/list`. Polypad prepares unsigned transactions on Robinhood Chain (chain id 4663). The app never asks for a seed phrase, and it refuses tool arguments that look like a private key.

Add another server from Connectors. HTTP uses streamable HTTP JSON-RPC. stdio is a process the app spawns; the command is an executable plus arguments, not a shell string.

On xAI, web search and X search sit beside these tools. The model can search and then call a local tool in the same turn. Server search runs on xAI. Memory, the cloud computer, and MCP tools still go through `classifyToolCall` and the approval dialog, including a `memory_write` the model proposes after you state a durable fact or preference. A denied call is not executed. Stop during a turn drops any tool that has not started.

`computer_run_code` runs one Python or JavaScript program on the E2B computer. It always asks for approval. The computer has to be running already; the tool does not start a sandbox. The source is written to a file under `/tmp/polyagent-run`, and the shell command is only `python3` or `node` plus that path. Stdout, stderr, and small files the program writes next to itself show under the tool result. Starting the computer can still incur an E2B charge, which is the existing Computer panel approval.

## Local files on this computer

Polyagent can also read files and run code on the user's own machine — no cloud sandbox, no key, no charge. Nothing is shared by default. In Settings → **Your files on this computer** the user adds one folder at a time; the home folder, the whole disk, and system folders can never be shared, and removing a folder is one click.

- `local_list_files`, `local_read_file`, `local_search_files` read inside shared folders only. Reads run free, like other reads. Files are capped at 1 MB and 20,000 characters; binary files are refused with a plain sentence.
- `local_write_file` changes a file inside a shared folder, and only after the approval dialog.
- `local_run_code` runs one Python or JavaScript program on this computer, in the first shared folder (or the folder given), and only after the approval dialog. The runner is always an argv pair — `python3` or `node` plus a script file the app wrote — never a shell string. It stops after 30 seconds, stdout is capped at 8,000 characters, stderr at 4,000, and it starts with a clean environment (no proxy variables, no inherited secrets). That is not a network firewall, which is why every run asks first.

The guard runs twice: `src/lib/local-files.ts` refuses paths outside the shared folders (including `..` escapes), and the `localfs_*` Rust commands in `src-tauri/src/lib.rs` canonicalise the path — resolving symlinks — and check again before touching the disk. No Tauri fs/shell/dialog plugin is used; the commands are hand-written like the existing `app_file_*` ones, so no new Rust crates were added. The Rust side has not been compiled on the dev VM (no toolchain there) — run `cargo check` or the desktop CI build before cutting a release.

## Connectors

Connect opens the system browser. The approval comes back to a loopback page on `127.0.0.1`, and the token is saved in the OS keychain under `connector:<id>`. Nothing is pasted, and the token is not written to SQLite.

Notion (`https://mcp.notion.com/mcp`) and Vercel (`https://mcp.vercel.com`) use the MCP authorization spec: protected-resource metadata, authorization-server metadata, dynamic client registration, and PKCE S256. That path needs no OAuth app from you.

GitHub, Google, Slack, and X do not offer that registration. The desktop calls `https://polyagent.cloud/api/oauth/<provider>/start`, the broker exchanges the code, and it redirects the code to the loopback. The broker does not store the token. Refresh and revoke go back through the broker. If the Vercel project has no client for that provider, the card says **Setup needed**.

Gmail and Google Drive both use the `google` provider, so they share one Google client and one redirect URI. Scopes are listed in the download site README. They have no remote MCP server: their tools are local read-only calls to the Gmail and Drive REST APIs (`src/lib/google.ts`), using the broker token from the keychain. Gmail can search and read mail; Drive can list and read text files. Neither can send, delete, modify, share, or upload.

## Cloud computer

`E2bDesktopComputer` implements the `CloudComputer` interface in `src/lib/computer.ts`. The Node host in `computer-host/host.mjs` is the only place that imports `@e2b/desktop`. Tauri keeps the E2B key in the environment of that process.

With no key, the panel says so and does not pretend a desktop is running. Starting a sandbox is treated as a spend and opens the approval dialog, because E2B can charge the account.

## Memory and routines

SQLite (via sql.js) stores notes, chats, projects, tasks, routines, settings, and MCP servers. The installed app writes `polyagent.sqlite` in the OS app-data directory. Notes are listed in the Memory panel. The prompt gets the notes that share words with your message, up to 12, with recent notes filling any leftover slots. There is no hidden memory. Image attachments and citations are columns on the message row; opening an older database adds those columns and the project columns.

Routines are five-field cron expressions in local time (`minute hour day month weekday`). They run while the window is open or hidden to the tray. Closing the window hides it. Quit is on the tray menu. A routine that needs approval brings the window forward and waits.

## Projects

A project groups chats. The sidebar lists projects, all chats, and chats with no project. A chat's project menu moves it. New chats use the project you have selected.

Each project has instructions and up to 8 pinned files (the same text, Markdown, CSV, JSON, PDF, and Word types as a chat attachment, 2 MB each). Those are added to the system prompt for chats in that project. Notes written from a project chat, or saved with that project in the Memory panel, stay in the project. A project chat does not see another project's notes or the global notes. Global chats see only global notes. Deleting a project unpins its files and detaches its chats. The notes keep their project id so they do not spill into the global list.

## Tasks

The Tasks panel runs a prompt now in the background, once at a chosen time, or on the same five-field cron as routines. The composer **Background** button does the first of those and leaves the current chat usable. Each run opens its own chat, in the task's project when it has one, and posts a notification when it finishes. Open that chat from the task row.

The scheduler checks every 20 seconds while the window is open or hidden to the tray. It does not run after you quit. One local task runs at a time. A row can be marked `runner = cloud` for a future process on the cloud computer; this app stores that row and does not start it. Nothing here calls E2B on a schedule.

Tool calls in a task use the same approval gate as chat. Reads pass. Sends, spends, signs, and other mutating calls wait in a queue until you approve or deny them. A task does not get a pre-approved tool scope. The dialog still comes forward, including when you are in another chat. Deny still skips the tool.

The global hotkey is Ctrl+Shift+P on Windows and Linux, and Command+Shift+P on macOS. Win+Shift+P is no longer registered. If the OS refuses the shortcut, Polyagent logs the error and keeps running. A second launch shows and focuses the window that is already open, including one hidden to the tray. Closing the window still hides it. Quit stays on the tray menu.

Startup and panic lines are appended to `polyagent.log` in the app data directory (`%APPDATA%\family.polypad.polyagent` on Windows, `~/Library/Application Support/family.polypad.polyagent` on macOS, `$XDG_DATA_HOME/family.polypad.polyagent` or `~/.local/share/family.polypad.polyagent` on Linux). Release builds hide the console and abort on panic, so that file is the trace when a launch fails.

## Account and sync

The app is fully usable with no account. Sign-in is optional and lives in Settings → Account.

An email code is the default. GitHub sign-in is available when the download site has a GitHub OAuth app for accounts. The session token is stored in the OS keychain under `polyagent:session`. It is not written to SQLite.

Sync is end to end encrypted. You choose a passphrase of at least 8 characters. The account service returns a public salt. This device derives a 256-bit key with PBKDF2-SHA256 (210,000 rounds) and stores that key in the keychain under `polyagent:sync-key`. The passphrase and the key are not uploaded. Chats, messages, projects, pinned files, notes, and tasks are encrypted with AES-GCM before they leave the machine. The server stores the ciphertext, a random nonce, the record id, and a timestamp. Deleting a record sends a newer tombstone, also encrypted.

API keys are not part of that sync. The checkbox **Also sync API keys** opts in the model provider keys (`xai`, `openai`, `openrouter`, `custom`) and the E2B key, still encrypted with the same passphrase. Wallet keys and connector tokens are never synced. Turn the checkbox off to stop sending them. **Remove synced keys** calls `DELETE /api/sync/api-keys` and deletes ciphertext already stored for that collection.

Sync runs when you press **Sync now**, and every 60 seconds while a session and a sync key are present. The account service URL defaults to `https://polyagent.cloud`. Point it at `http://127.0.0.1:3000` to use a local download-site dev server. Without `RESEND_API_KEY` on that server, a development response includes the code in the panel so you can try the flow. Production does not.

Last write wins by timestamp. Schedules still run only on a desktop that is open or in the tray. A phone that syncs a task does not run it. The Expo app in `apps/polyagent-mobile` uses this same account and ciphertext.

## Wallet

Reads use the Arbitrum One contracts:

| Contract | Address |
| --- | --- |
| PolypadWalletFactoryV2 | `0x50658989D62971F121B24626384BDFcbEAa72C3a` |
| PolypadAgent4337Module | `0x6b3d7D96e2ECF30bCe0fE7139c81bAb3bDaaE2D3` |
| PolypadSessionKeyModuleV2 | `0x92F77eD424Fa6f3b6300E5B949780CC72589B06a` |
| PolypadPaymaster | `0xA99A794f5dC091e49e6B243971d1CDaa7ae5B935` |

Staking and token launches stay on Robinhood Chain (4663). The wallet panel does not point those reads at Arbitrum.

Writes are off. [PR #66](https://github.com/polydash-labs/Polydash/pull/66) fixes a session-key spend-cap bypass and is not deployed. `walletWritesEnabled` in `src/lib/approvals.ts` returns true only when `VITE_POLYAGENT_WALLET_WRITES` is `on` and the Settings toggle is on. Leave both alone until that fix is on chain. The code that encodes `createWallet` throws while the flag is off, which the unit tests cover.

## Approvals

`src/lib/approvals.ts` classifies each tool call. Reads pass. Sends, posts, spends, and signs open a dialog, as do unmarked tools, file writes, browser navigation, and non-read-only shell. The dialog is the gate inside `runTurn`. Tests cover the classifier and a denied spend that must not execute.

## Updater

`tauri.conf.json` has `createUpdaterArtifacts: true` and a real minisign public key (key id `1082CEA8A8D67491`, committed Dec 8, 2026). The matching private key is in the GitHub secret `TAURI_SIGNING_PRIVATE_KEY` with its password in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; the key material itself lives nowhere in the repo or on disk. The release workflow signs updater artifacts whenever both secrets are non-empty, and the manifest job publishes `latest.json` to the `polyagent-stable` release.

One catch: releases up to 0.1.3 shipped the old placeholder public key, so those installs reject signatures from the new key. The first release carrying this key must be installed from its installer; auto-update starts working from that release onward. The app checks on demand from Settings → Updates ("Check for updates"); it reports availability but does not download or install yet — download-and-install on user confirmation is a follow-up.

If the key is ever rotated, generate a new pair and replace both the public key here and the two secrets together — a public key without its matching private-key secret (or the reverse) silently disables updates:

```bash
pnpm tauri signer generate -w ~/.tauri/polyagent.key
```

1. Put the contents of `~/.tauri/polyagent.key.pub` into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
2. Put the contents of the private key file in the GitHub secret `TAURI_SIGNING_PRIVATE_KEY`.
3. If you set a password, put it in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Commit only the public key. Delete the private key file when the secrets are set.

The updater endpoint is:

`https://github.com/polydash-labs/Polydash/releases/download/polyagent-stable/latest.json`

It is not `releases/latest`, because this repository also publishes contract releases. The release workflow copies `latest.json` onto the `polyagent-stable` release and then marks the newest non-Polyagent release as GitHub's Latest again.

## Release

Push a tag when `src-tauri/tauri.conf.json` `version` matches it:

```bash
git tag polyagent-v0.1.10
git push origin polyagent-v0.1.10
```

Or run the **Polyagent release** workflow with `workflow_dispatch`. It builds, on `tauri-apps/tauri-action`:

- macOS universal (`--target universal-apple-darwin`)
- Windows x64
- Linux x64, on Ubuntu 22.04

Artifacts go to a GitHub Release named `polyagent-v<version>`. This workflow does not run on a pull request.

### Secrets Jonathan adds

Names only. Create them under the repository's Actions secrets. None of these values belong in git.

| Secret | Used for |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | Minisign private key. Required. Updater artifacts are not produced without it. **Set Dec 8, 2026** (matches the public key in `tauri.conf.json`, key id `1082CEA8A8D67491`). |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for that key. **Set Dec 8, 2026.** |
| `APPLE_CERTIFICATE` | Base64 of the Developer ID Application `.p12`. |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the `.p12`. |
| `APPLE_SIGNING_IDENTITY` | Certificate common name, for example `Developer ID Application: Your Name (TEAMID)`. |
| `APPLE_ID` | Apple ID email used for notarization. |
| `APPLE_PASSWORD` | App-specific password for notarization. |
| `APPLE_TEAM_ID` | Ten-character Apple team id. |
| `WINDOWS_CERTIFICATE` | Base64 of the Authenticode `.pfx`. Optional. |
| `WINDOWS_CERTIFICATE_PASSWORD` | Password for the `.pfx`. Optional. |
| `AZURE_CLIENT_ID` | Azure Artifact Signing app registration. Optional. Windows signing stays off unless this and the other Azure secrets are set. |
| `AZURE_CLIENT_SECRET` | Client secret for that app registration. |
| `AZURE_TENANT_ID` | Azure tenant id. |
| `AZURE_SIGNING_ACCOUNT` | Artifact Signing account name. |
| `AZURE_SIGNING_PROFILE` | Certificate profile name. |
| `AZURE_SIGNING_ENDPOINT` | Optional. Defaults to `https://wus2.codesigning.azure.net`. |

`GITHUB_TOKEN` is provided by Actions. The release workflow forwards Apple, Windows certificate, and Azure Trusted Signing variables only when those secrets are non-empty. An empty secret is not the same as an unset one: Tauri would try to import it and fail. Without the Apple secrets the macOS job builds an unsigned universal `.dmg`. Without the Azure secrets (or a Windows certificate) the Windows job builds an unsigned `.msi` and NSIS `.exe`. Linux is unchanged. Updater artifacts are signed only when both `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are non-empty — both are set as of Dec 8, 2026, so the next release will produce a signed `latest.json` and the `polyagent-stable` manifest. If either is missing, the build sets `bundle.createUpdaterArtifacts` to false and does not publish `latest.json`. The public key stays in the app so a later signed release can still update these installs. Nothing in the workflow file contains a certificate or a key.

## Tests and a local release build

```bash
pnpm test
pnpm build
```

A full installer build needs a throwaway updater key because `createUpdaterArtifacts` is on. Generate one, point the env vars at it, build, and delete it. Do not commit that key. CI does the same and does not publish the artifacts.

```bash
pnpm exec tauri signer generate -w /tmp/polyagent-ci.key -f --ci --password ci-placeholder
export TAURI_SIGNING_PRIVATE_KEY="$(cat /tmp/polyagent-ci.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=ci-placeholder
pnpm tauri build
rm -f /tmp/polyagent-ci.key
```

Linux output is under `src-tauri/target/release/bundle/`.
