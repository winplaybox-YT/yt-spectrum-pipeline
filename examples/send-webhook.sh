#!/usr/bin/env bash
# Usage: WEBHOOK_SECRET=... ./examples/send-webhook.sh examples/single-video.json [http://localhost:8787]
set -euo pipefail
body=$(cat "$1")
sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" | sed 's/^.* //')
curl -sS -X POST "${2:-http://localhost:8787}/webhooks/ingest" \
  -H "Content-Type: application/json" -H "X-Signature: sha256=$sig" --data "$body"
echo
