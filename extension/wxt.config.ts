import { defineConfig } from "wxt"
import tailwindcss from "@tailwindcss/vite"
import pkg from "./package.json"

// PASS_XPI=1 builds the self-distributed Firefox add-on (signed by AMO as unlisted, served from pass.devh.in):
// version <package version>.1 so it never collides with the AMO listing, and its own update manifest.
const xpi = process.env.PASS_XPI === "1"

// devh Pass for Chrome and Firefox (MV3). Everything shows in the toolbar popup or inside the page
// (extension iframes): no windows, so it behaves on tiling window managers.
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifestVersion: 3,
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: ({ browser }) => ({
    name: "devh Pass",
    short_name: "Pass",
    description: "Your devh Pass vault in the browser: fill logins, 2FA codes, cards and passkeys. End-to-end encrypted.",
    permissions: [
      "storage",
      "unlimitedStorage",
      "tabs",
      "activeTab",
      "contextMenus",
      "alarms",
      "clipboardWrite",
      "idle",
      ...(browser === "firefox" ? [] : ["offscreen"]),
    ],
    host_permissions: ["<all_urls>"],
    // Argon2id (master password) runs as WebAssembly
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
    web_accessible_resources: [
      { resources: ["menu.html", "bar.html", "passkey.html", "chunks/*", "assets/*"], matches: ["<all_urls>"] },
    ],
    commands: {
      _execute_action: { suggested_key: { default: "Ctrl+Shift+Y" }, description: "Open devh Pass" },
      autofill: { suggested_key: { default: "Ctrl+Shift+L" }, description: "Fill the login for this site" },
      generate: { suggested_key: { default: "Ctrl+Shift+9" }, description: "Generate a password and copy it" },
      lock: { description: "Lock the vault" },
    },
    action: { default_title: "devh Pass" },
    ...(browser === "firefox"
      ? {
          ...(xpi ? { version: `${pkg.version}.1` } : {}),
          browser_specific_settings: {
            gecko: {
              ...(xpi ? { update_url: "https://pass.devh.in/extension/updates.json" } : {}),
              id: "pass@devh.in", strict_min_version: "128.0", data_collection_permissions: { required: ["authenticationInfo", "personallyIdentifyingInfo"] } },
          },
        }
      : {
          // Fixed Chrome extension ID cjdlbdjdnbkamgdcikiedkgiincmefnj, whether loaded unpacked or from the signed .crx
          key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwF4bmMGpNT3SZy9FxCO1LVdUZeLbKhaV2UeobSMZjhPrKvSi/germ5KFy+Bn7xIGgSSAN0jf3u5CQQ7Jz+GUFXiKg8PTbOBHuPXEyiDGZb5dZ5ZbGPPmn/j1sxXBv4/l95F596KZxcVR53wMBETaU9ULaLFQvSIsbxQNwNjqNnJJDDB2wm+54QTWigk3uy2qW8rT2JGg3MBCrJvZrBdMqZsyB7s8Gfbe0jYnBKRkV6PiVaBaovjFLahFitPm8bOvDQAZu8CedknKevBrLoSM6qRv6RIcICSHJjwmqmNbF4YIHOp5SjGG+XFDcxRjAiM8V+Q/hg2HgOQ3xozAT83nYwIDAQAB",
        }),
  }),
})
