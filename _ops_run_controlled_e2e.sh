#!/usr/bin/env bash
set -euo pipefail
cd /mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend
unset NODE_PATH
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:/mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend/node_modules"
echo "cwd=$(pwd)"
echo "FABRIC_ENABLED=$(grep '^FABRIC_ENABLED=' .env | tr -d '\r' | cut -d= -f2)"
echo "node=$(node -v)"
# Preload WebSocket polyfill before any supabase import.
./node_modules/.bin/tsx --require ./scripts/polyfill-ws.cjs scripts/controlled-e2e-one.ts
