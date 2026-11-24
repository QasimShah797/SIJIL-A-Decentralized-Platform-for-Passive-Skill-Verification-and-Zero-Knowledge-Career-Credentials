#!/usr/bin/env bash
# Update FRONTEND_URL (share links / emails) after a Cloudflare Quick Tunnel URL is known.
# Does not change FABRIC_* flags, cutoff, or secrets.
set -euo pipefail
URL="${1:-}"
if [[ -z "$URL" || ! "$URL" =~ ^https://[a-zA-Z0-9.-]+\.trycloudflare\.com/?$ ]]; then
  echo "usage: $0 https://<name>.trycloudflare.com"
  exit 1
fi
URL="${URL%/}"
ENV_FILE="/mnt/c/Users/hp/Desktop/SIJIL-merge-clean/backend/.env"
tmp="$(mktemp)"
# strip CR for editing
tr -d '\r' < "$ENV_FILE" > "$tmp"
if grep -q '^FRONTEND_URL=' "$tmp"; then
  sed -i "s|^FRONTEND_URL=.*|FRONTEND_URL=${URL}|" "$tmp"
else
  printf '\nFRONTEND_URL=%s\n' "$URL" >> "$tmp"
fi
# Ensure localhost remains allowed for the operator
if grep -q '^CORS_ORIGIN=' "$tmp"; then
  cur=$(grep '^CORS_ORIGIN=' "$tmp" | cut -d= -f2-)
  if [[ "$cur" != *"$URL"* ]]; then
    sed -i "s|^CORS_ORIGIN=.*|CORS_ORIGIN=${cur},${URL}|" "$tmp"
  fi
fi
# write back with LF
cat "$tmp" > "$ENV_FILE"
rm -f "$tmp"
echo "FRONTEND_URL=$URL"
grep -E '^(FRONTEND_URL|CORS_ORIGIN|CORS_ALLOW_TRYCLOUDFLARE|FABRIC_ENABLED|FABRIC_ANCHOR_NOT_BEFORE)=' "$ENV_FILE" | tr -d '\r'
echo "Restart the backend keeper so FRONTEND_URL takes effect for share links."
