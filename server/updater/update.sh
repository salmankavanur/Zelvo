#!/bin/sh
# Zelvo auto-updater: polls the git remote and redeploys the stack when the
# tracked branch moves. Runs in its own container (docker-compose.updater.yml)
# so redeploying Zelvo never restarts the updater itself.
#
# Safe by design:
# - pull-only: needs no inbound port and no CI runner on this host;
# - .env and secrets/ are git-ignored, so updates never touch them;
# - if the new version fails its health check it rolls back to the previous commit.
set -u

REPO="${REPO_DIR:-/DATA/zelvo}"
BRANCH="${BRANCH:-master}"
INTERVAL="${INTERVAL:-60}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
COMPOSE="docker compose -p zelvo -f $REPO/server/docker-compose.yml --env-file $REPO/server/.env"

log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*"; }

git config --global --add safe.directory "$REPO"

healthy() {
  i=0
  while [ $i -lt 30 ]; do
    curl -fsS -m 3 "$HEALTH_URL" >/dev/null 2>&1 && return 0
    i=$((i + 1)); sleep 2
  done
  return 1
}

deploy() {
  log "building web client"
  docker run --rm -v "$REPO/client:/app" -w /app node:22-alpine sh -c "npm ci --no-audit --no-fund && npm run build" || return 1
  log "building images"
  $COMPOSE build || return 1
  log "starting stack"
  $COMPOSE up -d --remove-orphans || return 1
  healthy
}

log "watching $REPO ($BRANCH) every ${INTERVAL}s"
while true; do
  if git -C "$REPO" fetch --quiet origin "$BRANCH"; then
    cur=$(git -C "$REPO" rev-parse HEAD)
    new=$(git -C "$REPO" rev-parse "origin/$BRANCH")
    if [ "$cur" != "$new" ]; then
      log "update $(echo "$cur" | cut -c1-7) -> $(echo "$new" | cut -c1-7): $(git -C "$REPO" log -1 --format=%s "$new")"
      git -C "$REPO" reset --quiet --hard "$new"
      if deploy; then
        log "deployed $(echo "$new" | cut -c1-7), healthy"
      else
        log "deploy of $(echo "$new" | cut -c1-7) FAILED, rolling back to $(echo "$cur" | cut -c1-7)"
        git -C "$REPO" reset --quiet --hard "$cur"
        if deploy; then log "rollback healthy"; else log "ROLLBACK ALSO FAILED - check: docker compose -p zelvo logs"; fi
        # Don't retry the broken commit every minute: wait for the next push.
        while [ "$(git -C "$REPO" rev-parse "origin/$BRANCH")" = "$new" ]; do
          sleep "$INTERVAL"; git -C "$REPO" fetch --quiet origin "$BRANCH" || true
        done
      fi
    fi
  else
    log "git fetch failed (network?); retrying"
  fi
  sleep "$INTERVAL"
done
