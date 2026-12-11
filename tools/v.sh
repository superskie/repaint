#!/usr/bin/env bash
# Runs the vastai CLI with the API key from ../.env (never printed).
# Usage: bash tools/v.sh <vastai args...>
here="$(cd "$(dirname "$0")/.." && pwd -W 2>/dev/null || pwd)"
key="$(python -c "import re,sys;t=open(sys.argv[1],encoding='utf-8-sig').read();m=re.search(r'^VAST_API_KEY=(.*)$',t,re.M);print(m.group(1).strip() if m else '')" "$here/.env")"
if [ -z "$key" ]; then echo "VAST_API_KEY is empty in .env" >&2; exit 2; fi
exec vastai "$@" --api-key "$key"
