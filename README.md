# devh Pass (pass.devh.in)

End-to-end encrypted sync for the SexyWallet vault (passwords, 2FA, passkeys, cards, UPI, banks, IDs, notes),
for anyone: people sign in with devh Verify using any email they own, and one account can hold several addresses.
The web app opens the same vault read-only in a browser after the master password is typed there.

- `server/` Rust (axum), SQLite `/var/lib/devh-pass/pass.db` (accounts, addresses, sessions), port 18103.
- `web/` Vite/React, embedded into the binary.
- `extension/` the Chrome/Firefox extension (MV3, WXT): fill, save, passkeys, generator, full vault. See its README.

## Storage

Each vault is one object. Anyone: R2 bucket `pass`, `vaults/<account>.psv`, at most `QUOTA_BYTES` (1 MB).
devh users (an address on the account is a devh mailbox, per the mox directory): a file in their own devh Drive,
`devh Pass/vault.psv`, with no cap of ours, written through Drive's loopback `/internal/files` (Drive's
`INTERNAL_SECRET` = our `DRIVE_INTERNAL_SECRET`). The vault moves between the two when that changes.

The server never holds a key: devices compress each item, then seal it with AES-256-GCM under the vault key, which is
wrapped by an Argon2id key from the master password. See `server/src/format.rs` for the wire format.

## API

| | |
|---|---|
| `GET /auth/login?next` | web sign-in (Verify) → cookie `pass_sid` |
| `GET /auth/app?nonce&device[&to=ext]` | app sign-in → `sexywallet://pass/callback?code` (extension: `/auth/ext-done?code`, read from the tab) → `POST /api/app/token {code, nonce}` → bearer token |
| `GET /auth/link[?ticket]` | add an address (`POST /api/link-ticket` gives the app a ticket URL) |
| `GET /api/me` | addresses, devices, storage |
| `GET /api/vault?since=N` | 204, or a PSV1 body of records newer than N |
| `POST /api/vault` | PSP1 body; `{rev, accepted, conflicts, size, quota}`; 409 `no_vault` / `other_vault` / `keys_changed`, 413 `quota` |
| `DELETE /api/vault` | reset the synced vault |
| `DELETE /api/emails/{e}`, `/api/sessions/{id}`, `/api/account` | |

Cookie requests that change things need the `X-Pass` header.

## Setup (done once)

- Verify app "devh Pass" (redirect `https://pass.devh.in/auth/callback`) → `VERIFY_CLIENT_ID`/`SECRET`.
- mox `config/devhauth.json`: client `pass` (directory lookups) and the switcher entry.
- `/etc/devh-pass/env` (mode 600, owner devh-pass): see `.env.example`.
- `ops/devh-pass.initd` → `/etc/init.d/devh-pass`; `ops/Caddyfile.snippet` into the Caddyfile.
- Deploys from GitHub Actions on push to main (`./deploy.sh`).
