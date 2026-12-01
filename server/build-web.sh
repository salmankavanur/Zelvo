#!/bin/sh
# Builds the web/PWA client into ../client/dist (served by Caddy) using a throwaway Node container,
# so the server doesn't need Node installed.
set -eu
cd "$(dirname "$0")/.."
docker run --rm -v "$PWD/client:/app" -w /app node:22-alpine sh -c "npm ci && npm run build"
echo "Web client built into client/dist"
