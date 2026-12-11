# devh Pass for Chrome and Firefox

Manifest V3, built with [WXT](https://wxt.dev) (React template). Everything happens in the toolbar popup or inside the
page, in extension frames under a closed shadow root: no extra windows (good on tiling window managers).

- **Fill**: a menu in login, 2FA, card and identity fields; "Fill" in the popup; Ctrl+Shift+L; the right-click menu.
  Optional fill on page load; the 2FA code is copied after a fill. Split one-character code boxes are handled.
- **Save**: offers to save new logins and update changed passwords (a bar in the page, also after it navigates);
  "never here" list.
- **Passkeys**: answers `navigator.credentials.create/get` (ES256, attestation none) with keys kept in the vault, the
  same format the app uses, so they work on the phone too. Conditional (autofill) passkeys show in the field menu.
  "Use another device or security key" hands the request to the browser.
- **Vault**: search, filters (favourites, logins, 2FA, passkeys, cards, UPI, banks, IDs, identities, notes, SSH, weak,
  reused, trash), folders, details with live 2FA codes, editing (logins, cards, identities, notes, custom fields,
  URI match detection per URI, master-password reprompt), password history, trash/restore/delete.
- **Generator**: passwords, passphrases, usernames (word, plus-address, catch-all, random), history; Ctrl+Shift+9.
- **Lock**: master password (Argon2id, as the app), optional PIN until the browser closes, idle and screen-lock auto-lock.
- **Sync**: the pass.devh.in wire format; edits go up as single records, the later edit wins on a clash.
- The Pass colour from profile.devh.in for devh users.

```sh
bun install
bun run dev            # Chrome with the extension loaded
bun run build          # .output/chrome-mv3
bun run build:firefox  # .output/firefox-mv3
bun run zip && bun run zip:firefox
WXT_PASS_URL=http://127.0.0.1:18903 bun run build   # against a local server
```

## Releases

Bump `version` in `package.json` and push. The mirror's `extension-release` workflow then publishes release
`extension-v<version>` on devh-in/pass, with notes made from the commits since the last release:

- Chrome zip, and a `.crx` signed with the key in repository secret `CRX_KEY`. The manifest `key` keeps the ID at
  `cjdlbdjdnbkamgdcikiedkgiincmefnj`, so Load unpacked over the same folder keeps the vault.
- `devh-pass-extension-<version>.1-firefox.xpi`: the same Firefox build as version `<version>.1` with an
  `update_url` (`PASS_XPI=1`), signed by AMO as unlisted. pass.devh.in serves it and its `updates.json`, so it
  installs and updates itself without waiting for review.
- Firefox zip and sources zip, which are also submitted to the addons.mozilla.org listing.

`AMO_JWT_ISSUER` and `AMO_JWT_SECRET` (repository secrets) are needed for the `.xpi` and the AMO submission.
pass.devh.in/extension offers the right download per browser, and Chrome builds show an update notice in the
popup when a newer release is out. CI warns when extension code changes without a version bump.

## Building the Firefox add-on (for reviewers)

Every file here is source written by hand; the add-on is built from it with WXT (Vite, React, Tailwind CSS).
Third-party code comes from npm at the versions pinned in `bun.lock`.

Requirements: Linux or macOS (tested on Arch Linux x86_64), Bun 1.4.0:

    curl -fsSL https://bun.sh/install | bash -s bun-v1.4.0

Build:

    sh build.sh

which runs `bun install --frozen-lockfile` and `bun run zip:firefox`. The add-on is written to
`.output/devh-pass-extension-<version>-firefox.zip`; its files are identical to the submitted add-on's.

