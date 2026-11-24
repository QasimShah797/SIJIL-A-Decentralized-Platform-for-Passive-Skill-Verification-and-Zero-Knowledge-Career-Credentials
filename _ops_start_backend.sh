#!/usr/bin/env bash
# Start SIJIL backend in WSL with Linux-native tsx. Keeps this shell alive
# (sleep infinity) so WSL does not reap the background Node process.
set -euo pipefail
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
cd "$ROOT/backend"
export PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules/.bin:$PATH"
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:$ROOT/backend/node_modules"

pkill -f 'tsx.*src/server.ts' 2>/dev/null || true
pkill -f 'node.*dist/server.js' 2>/dev/null || true
sleep 1
: > /tmp/sijil-backend.log

echo "Starting backend FABRIC_ENABLED=$(grep '^FABRIC_ENABLED=' .env | tr -d '\r' | cut -d= -f2)"
echo "NOT_BEFORE=$(grep '^FABRIC_ANCHOR_NOT_BEFORE=' .env | tr -d '\r' | cut -d= -f2-)"

nohup tsx --require ./scripts/polyfill-ws.cjs src/server.ts >> /tmp/sijil-backend.log 2>&1 &
BPID=$!
disown "$BPID" 2>/dev/null || true
echo "$BPID" > /tmp/sijil-backend.pid
echo "spawned pid=$BPID (cold start from /mnt/c can take ~60-90s)"

for i in $(seq 1 90); do
  sleep 2
  if ! kill -0 "$BPID" 2>/dev/null; then
    echo "BACKEND_FAILED process died"
    tail -n 80 /tmp/sijil-backend.log || true
    exit 1
  fi
  if curl -sS -m 2 --noproxy '*' http://127.0.0.1:5000/api/health 2>/dev/null | grep -q ok; then
    echo "BACKEND_UP pid=$BPID after $((i*2))s"
    tail -n 30 /tmp/sijil-backend.log || true
    echo "Keeping this terminal open so WSL does not kill the backend. Ctrl+C stops keeper only after you stop the server separately."
    exec sleep infinity
  fi
done

echo "BACKEND_FAILED timeout"
tail -n 80 /tmp/sijil-backend.log || true
exit 1
