# Polyagent mobile

An Expo app that signs into the same account as the desktop app, syncs the encrypted library, and chats hosted on OpenAI through Poly credits — no API key needed. A bring-your-own xAI key is still supported as an alternative, and is the only way voice works on the phone for now.

The phone works before sign-in: chats stay in `polyagent-library.json` on the device. Sign-in and a sync passphrase (the same phrase as the desktop) merge that library with the ciphertext on the account service. The xAI key, when set, is stored with `expo-secure-store` and is not uploaded or synced.

## Chat

With no key saved and a session signed in, chat goes to the hosted proxy at `{baseUrl}/api/credits/chat/stream` (SSE), model GPT-6.2 Sol by default, paid with Poly credits. New accounts get $5 of trial credits once; the balance shows above the composer and Top up opens `{baseUrl}/credits/pay` in the browser. A send with image attachments goes to the JSON chat route instead, because the stream route takes text turns only. Hosted chat has no web or X search and runs no tools — if the model asks for a tool, the reply fails with a plain message instead of a silent answer.

With an xAI key saved instead, chat goes direct to `https://api.x.ai/v1/responses` with web and X search on, no balance checks, and no proxy. The key wins over the session whenever it is set.

## Sign-in and sync

The account service is `apps/polyagent-web` — the app defaults to `https://polyagent.cloud`. Email a code (`POST /api/account/magic-link`), then sign in with it (`POST /api/account/verify`); the session token and sync salt are kept in the secure store. In local dev the code appears on screen (`Development code: …`); in production it arrives by email and expires in 15 minutes.

Set the same sync passphrase as the desktop to derive the sync key (stored on the phone, never uploaded). Sync pushes the local library to `/api/sync/push` and pulls from `/api/sync/pull`, both end-to-end encrypted. Merge is per record, last write wins by `updatedAt`. Sign-out revokes the session server-side (`DELETE /api/account/session`); chats stay on the phone.

## Voice and images

Talk is push-to-talk transcription, not the desktop hands-free socket. It is bring-your-own xAI only: the recording (`.m4a`) goes straight to `https://api.x.ai/v1/stt`, model `grok-voice-transcribe-2.0`, with the saved xAI key. Without a key the Talk button says so instead of recording. Hosted transcription exists on the server but is not wired into the phone yet.

Image picks a photo from the library and attaches it to the next send (up to 4).

## Try it

From this directory, with the account service running (`apps/polyagent-web`):

```bash
pnpm install
pnpm start
```

Open the project in Expo Go or a dev build. Set the account service to `http://<your computer>:3000` when you are on a local `next dev` server. Sign in with the emailed (or development) code, enter the same sync passphrase as the desktop, then Sync.

`pnpm test` is `tsc --noEmit`. The encryption and SSE parser are tested in `apps/polyagent-sync`.

## Limits

- One library file per phone, per-record last-write-wins merge with the desktop.
- API keys are not synced from the phone and never leave the secure store.
- Streaming uses `fetch` when the runtime exposes a reader. Otherwise the app waits for the full SSE body.
- Voice is push-to-talk transcription through the saved xAI key; there is no hosted voice on the phone yet.
- Schedules still run on the desktop, not on the phone.
- The phone runs no tools: a reply that needs one fails with a plain message.
