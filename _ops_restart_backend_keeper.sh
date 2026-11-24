#!/usr/bin/env bash
set -uo pipefail
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
# Stop previous keeper/backend (leave Fabric alone)
pkill -f '_ops_backend_keeper.sh' 2>/dev/null || true
pkill -f 'tsx.*src/server.ts' 2>/dev/null || true
sleep 2
exec bash "$ROOT/_ops_backend_keeper.sh"
