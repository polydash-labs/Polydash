# polyagent-sync

Shared helpers for Polyagent account sync and a small xAI Responses client used by the mobile app.

The sync key is derived on the device with PBKDF2-SHA256. `encryptJson` uses AES-GCM. The server is expected to store the nonce and ciphertext and never the passphrase.

```bash
pnpm install
pnpm test
```
