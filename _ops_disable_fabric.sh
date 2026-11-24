#!/usr/bin/env bash
set -euo pipefail
ENV="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend/.env"
python3 - <<'PY'
from pathlib import Path
path = Path("/mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend/.env")
lines = path.read_text(encoding="utf-8").splitlines()
out = []
seen = False
for line in lines:
  if line.startswith("FABRIC_ENABLED="):
    out.append("FABRIC_ENABLED=false")
    seen = True
  else:
    out.append(line)
if not seen:
  out.append("FABRIC_ENABLED=false")
path.write_text("\n".join(out) + "\n", encoding="utf-8")
print("FABRIC_ENABLED=false")
PY
# Restart not automatic — caller should restart backend.
grep -E '^FABRIC_ENABLED=' "$ENV" | tr -d '\r'
