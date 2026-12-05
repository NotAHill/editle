#!/usr/bin/env bash
# Build edit.le locally (photos come from the SSD) and deploy the built folder to Vercel.
#   scripts/deploy.sh          preview deployment
#   scripts/deploy.sh --prod   production
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .vercel/project.json ]; then
  echo "Not linked to a Vercel project yet. Run: vercel link" >&2
  exit 1
fi

OUT="${EDITLE_OUT:-/Volumes/external_ssd/editle/dist}"
[ -d /Volumes/external_ssd ] || OUT="${EDITLE_OUT:-dist}"
EDITLE_OUT="$OUT" npm run build

# Deploy the static folder to the project this repo is linked to.
VERCEL_ORG_ID="$(node -p "require('./.vercel/project.json').orgId")" \
VERCEL_PROJECT_ID="$(node -p "require('./.vercel/project.json').projectId")" \
  vercel deploy "$OUT" "$@"
