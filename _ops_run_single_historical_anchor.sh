#!/usr/bin/env bash
set -euo pipefail
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
cd "$ROOT/backend"
export PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules/.bin:$PATH"
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:$ROOT/backend/node_modules"
export APPROVE_SINGLE_HISTORICAL_ANCHOR=yes

echo "health=$(curl -sS -m 3 --noproxy '*' http://127.0.0.1:5000/api/health || echo DOWN)"
echo "FABRIC_ENABLED=$(grep '^FABRIC_ENABLED=' .env | tr -d '\r' | cut -d= -f2)"
echo "NOT_BEFORE=$(grep '^FABRIC_ANCHOR_NOT_BEFORE=' .env | tr -d '\r' | cut -d= -f2-)"
echo "RECONCILE=$(grep '^FABRIC_RECONCILE_SUBMIT=' .env | tr -d '\r' | cut -d= -f2)"

tsx --require ./scripts/polyfill-ws.cjs scripts/controlled-single-historical-anchor.ts
