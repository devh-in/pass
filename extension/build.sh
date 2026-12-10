#!/bin/sh
# Builds the Firefox add-on from this source: .output/devh-pass-extension-<version>-firefox.zip
# Needs Bun 1.4 (https://bun.sh: curl -fsSL https://bun.sh/install | bash -s bun-v1.4.0) on Linux or macOS.
set -e
cd "$(dirname "$0")"
unset WXT_PASS_URL   # the default server, https://pass.devh.in
bun install --frozen-lockfile
bun run zip:firefox
ls -l .output/*-firefox.zip
