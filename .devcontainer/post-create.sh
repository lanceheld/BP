#!/usr/bin/env bash
# Runs once, from the repo root, each time the dev container is created.
set -euo pipefail

# A new volume is owned by root, and so is any parent directory Docker
# creates for one (~/.config, ~/.cache).
sudo chown vscode:vscode \
  ~/.claude ~/.config ~/.config/gh ~/.cache ~/.cache/ms-playwright ~/.pnpm-store \
  node_modules apps/desktop/src-tauri/target
sudo chown -R vscode /usr/local/cargo/registry

pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps
