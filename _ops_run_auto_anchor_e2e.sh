#!/usr/bin/env bash
set -euo pipefail
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
cd "$ROOT/backend"
export PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules/.bin:$PATH"
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:$ROOT/backend/node_modules"

echo "cwd=$(pwd)"
echo "FABRIC_ENABLED=$(grep '^FABRIC_ENABLED=' .env | tr -d '\r' | cut -d= -f2)"
echo "NOT_BEFORE=$(grep '^FABRIC_ANCHOR_NOT_BEFORE=' .env | tr -d '\r' | cut -d= -f2-)"
echo "health=$(curl -sS -m 3 http://127.0.0.1:5000/api/health || echo FAIL)"

tsx --require ./scripts/polyfill-ws.cjs scripts/controlled-auto-anchor-e2e.ts
