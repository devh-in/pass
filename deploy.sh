#!/bin/sh
# Build web + static binary, ship it xz-compressed (streamed, no temp files), swap and restart.
set -e
cd "$(dirname "$0")"
(cd web && bun run build >/dev/null)
(cd server && cargo build --release --target x86_64-unknown-linux-musl 2>&1 | tail -1)
xz -T0 -9 -c server/target/x86_64-unknown-linux-musl/release/devh-pass | ssh vps-root 'xz -d > /tmp/devh-pass.new'
ssh vps-root 'set -e
doas chown root:root /tmp/devh-pass.new && doas chmod 755 /tmp/devh-pass.new
doas mv /tmp/devh-pass.new /opt/devh-pass/devh-pass
doas devh-postdeploy devh-pass http://127.0.0.1:18103/healthz'
echo " deployed"
