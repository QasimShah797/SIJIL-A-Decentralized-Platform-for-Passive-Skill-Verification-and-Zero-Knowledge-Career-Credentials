#!/usr/bin/env bash
set -uo pipefail
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
cd "$ROOT/backend"
export PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules/.bin:$PATH"
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:$ROOT/backend/node_modules"

pkill -f 'tsx.*src/server.ts' 2>/dev/null || true
sleep 1
: > /tmp/sijil-backend.log

nohup tsx --require ./scripts/polyfill-ws.cjs src/server.ts >> /tmp/sijil-backend.log 2>&1 &
BPID=$!
disown "$BPID" 2>/dev/null || true
echo "$BPID" > /tmp/sijil-backend.pid
echo "spawned=$BPID" | tee /tmp/sijil-backend-keeper.out

# Wait until healthy, then keep this shell alive so WSL does not reap the backend.
for i in $(seq 1 90); do
  sleep 2
  if ! kill -0 "$BPID" 2>/dev/null; then
    echo "PROCESS_DIED" | tee -a /tmp/sijil-backend-keeper.out
    cat /tmp/sijil-backend.log
    exit 1
  fi
  if curl -sS -m 2 --noproxy '*' http://127.0.0.1:5000/api/health 2>/dev/null | grep -q ok; then
    echo "BACKEND_UP pid=$BPID t=$((i*2))s" | tee -a /tmp/sijil-backend-keeper.out
    tail -n 20 /tmp/sijil-backend.log | tee -a /tmp/sijil-backend-keeper.out
    # Keep WSL session alive
    echo "keeper_sleeping" | tee -a /tmp/sijil-backend-keeper.out
    exec sleep infinity
  fi
done
echo "BACKEND_TIMEOUT" | tee -a /tmp/sijil-backend-keeper.out
tail -n 80 /tmp/sijil-backend.log
exit 1
