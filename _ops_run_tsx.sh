#!/usr/bin/env bash
# Run a backend tsx script with Linux-native node_modules (WSL).
set -euo pipefail
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
cd "$ROOT/backend"
export PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules/.bin:$PATH"
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:$ROOT/backend/node_modules"
exec tsx --require ./scripts/polyfill-ws.cjs "$@"
