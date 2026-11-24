#!/usr/bin/env bash
# Enable Fabric worker with a verified NOT_BEFORE cutoff. Never prints secrets.
set -euo pipefail
ENV="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend/.env"
ROOT="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean"
export NODE_PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules:$ROOT/backend/node_modules"
export PATH="/home/hp/sijil-fabric-local/backend-linux/node_modules/.bin:$PATH"

cd "$ROOT/backend"
node --require ./scripts/polyfill-ws.cjs "$ROOT/_ops_cutoff_probe.mjs" | tee /tmp/sijil_cutoff_out.txt

if ! grep -q 'CUTOFF_SAFE' /tmp/sijil_cutoff_out.txt; then
  echo "REFUSING: cutoff probe unsafe"
  exit 2
fi

CUTOFF="$(awk -F= '/^proposed_FABRIC_ANCHOR_NOT_BEFORE=/{print $2}' /tmp/sijil_cutoff_out.txt)"
if [ -z "$CUTOFF" ]; then
  echo "REFUSING: empty cutoff"
  exit 2
fi

python3 - <<PY
from pathlib import Path
path = Path("$ENV")
text = path.read_text(encoding="utf-8")
lines = text.splitlines()
wanted = {
  "FABRIC_ENABLED": "true",
  "FABRIC_ANCHOR_NOT_BEFORE": "$CUTOFF",
  "FABRIC_REVOCATION_SUBMIT": "false",
  "FABRIC_RECONCILE_SUBMIT": "false",
  "FABRIC_ALLOW_ADMIN_IDENTITY": "false",
}
out = []
seen = set()
for line in lines:
  if not line.strip() or line.lstrip().startswith("#") or "=" not in line:
    out.append(line)
    continue
  k = line.split("=", 1)[0].strip()
  if k in wanted:
    out.append(f"{k}={wanted[k]}")
    seen.add(k)
  else:
    out.append(line)
for k, v in wanted.items():
  if k not in seen:
    out.append(f"{k}={v}")
path.write_text("\n".join(out) + "\n", encoding="utf-8")
print("UPDATED")
for k in sorted(wanted):
  print(f"{k}={wanted[k]}")
PY

echo "VERIFY_ENV"
grep -E '^(FABRIC_ENABLED|FABRIC_ANCHOR_NOT_BEFORE|FABRIC_REVOCATION_SUBMIT|FABRIC_RECONCILE_SUBMIT|FABRIC_ALLOW_ADMIN_IDENTITY)=' "$ENV" | tr -d '\r'
