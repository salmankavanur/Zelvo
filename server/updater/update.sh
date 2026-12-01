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

CASAOS_APPS="${CASAOS_APPS_DIR:-}"   # e.g. /var/lib/casaos/apps on ZimaOS; empty = skip

log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*"; }

# ZimaOS dashboard: write the resolved compose file (absolute paths, so it
# works from the app folder) plus the x-casaos metadata. Same project name
# (zelvo), so the dashboard controls the containers this updater deploys.
register_dashboard() {
  [ -n "$CASAOS_APPS" ] && [ -d "$CASAOS_APPS" ] || return 0
  domain=$(grep -E '^DOMAIN=' "$REPO/server/.env" | cut -d= -f2-)
  dir="$CASAOS_APPS/zelvo"
  mkdir -p "$dir"
  if { $COMPOSE config 2>/dev/null && sed "s/__DOMAIN__/$domain/g" "$REPO/server/zimaos/x-casaos.yml"; } > "$dir/docker-compose.yml.new" \
     && grep -q '^services:' "$dir/docker-compose.yml.new"; then
    chmod 600 "$dir/docker-compose.yml.new" && mv "$dir/docker-compose.yml.new" "$dir/docker-compose.yml"
    log "dashboard app registered ($dir)"
  else
    rm -f "$dir/docker-compose.yml.new"; log "dashboard registration failed (deploy itself is fine)"
  fi
}

# VPN on the same host (e.g. the wg-easy app): its clients (VPN_SUBNET) live
# inside that container, so the host has no route back to them and Asterisk's
# audio to VPN devices is lost. Keep a host route via the container's current
# IP (it can change when the container restarts). Checked every loop.
ensure_vpn_route() {
  [ -n "${VPN_CONTAINER:-}" ] && [ -n "${VPN_SUBNET:-}" ] || return 0
  ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$VPN_CONTAINER" 2>/dev/null | cut -d' ' -f1)
  [ -n "$ip" ] || return 0
  case "$(ip route show "$VPN_SUBNET" 2>/dev/null)" in
    *"via $ip "*) return 0 ;;
  esac
  if ip route replace "$VPN_SUBNET" via "$ip" 2>/dev/null; then
    log "route $VPN_SUBNET via $VPN_CONTAINER ($ip)"
  else
    log "could not add route $VPN_SUBNET via $ip (needs NET_ADMIN)"
  fi
}

# The updater can't recreate its own container from inside it, so a short-lived
# helper container does it when the updater's own files changed.
self_update_if_changed() {
  if git -C "$REPO" diff --quiet "$1" "$2" -- server/updater server/docker-compose.updater.yml; then return 0; fi
  log "updater files changed: restarting the updater with the new version"
  docker run -d --rm --name zelvo-updater-selfupdate \
    -v /var/run/docker.sock:/var/run/docker.sock -v "$REPO:$REPO" -e DOCKER_CONFIG=/tmp/.docker \
    -w "$REPO/server" --entrypoint sh zelvo-updater-updater \
    -c 'sleep 5; docker compose -f docker-compose.updater.yml up -d --build' >/dev/null \
    || log "updater self-update failed; run: docker compose -f docker-compose.updater.yml up -d --build"
}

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
register_dashboard
while true; do
  ensure_vpn_route
  if git -C "$REPO" fetch --quiet origin "$BRANCH"; then
    cur=$(git -C "$REPO" rev-parse HEAD)
    new=$(git -C "$REPO" rev-parse "origin/$BRANCH")
    if [ "$cur" != "$new" ]; then
      log "update $(echo "$cur" | cut -c1-7) -> $(echo "$new" | cut -c1-7): $(git -C "$REPO" log -1 --format=%s "$new")"
      git -C "$REPO" reset --quiet --hard "$new"
      if deploy; then
        log "deployed $(echo "$new" | cut -c1-7), healthy"
        register_dashboard
        self_update_if_changed "$cur" "$new"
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
