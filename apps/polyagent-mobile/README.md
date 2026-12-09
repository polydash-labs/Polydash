# Polyagent mobile

An Expo app that signs into the same optional account as the desktop app, syncs the encrypted library, and chats with xAI.

The phone works before sign-in: chats stay in `polyagent-library.json` on the device. Sign-in and a sync passphrase (the same phrase as the desktop) merge that library with the ciphertext on the account service. The xAI key is stored with `expo-secure-store` and is not uploaded.

## Try it

From this directory, with the account service running (`apps/polyagent-web`):

```bash
pnpm install
pnpm start
```

Open the project in Expo Go or a dev build. Set the account service to `http://<your computer>:3000` when you are on a local `next dev` server. Use the development sign-in code the desktop Settings panel shows, or the code from email once Resend is configured. Enter the same sync passphrase as the desktop, then Sync.

Add an xAI API key in the field on the phone. It stays in the secure store. Send a message to stream a reply with web and X search. Image picks a photo. Talk records and sends the clip to xAI speech-to-text (`grok-voice-transcribe-2.0`, about $0.10 per hour).

`pnpm test` is `tsc --noEmit`. The encryption and SSE parser are tested in `apps/polyagent-sync`.

## Limits

- One library file, last-write-wins, same as desktop.
- API keys are not synced from the phone. Turn that on from the desktop if you want the key encrypted in the account.
- Streaming uses `fetch` when the runtime exposes a reader. Otherwise the app waits for the full SSE body.
- Voice is push-to-talk transcription, not the desktop hands-free socket.
- Schedules still run on the desktop, not on the phone.
