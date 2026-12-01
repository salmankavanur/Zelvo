#!/bin/sh
# Renders /etc/asterisk-templates/*.conf into /etc/asterisk, substituting ONLY
# our own variables (Asterisk dialplan uses ${...} syntax too, so we can't
# substitute everything).
set -eu

: "${DOMAIN:?DOMAIN is required}"
: "${PUBLIC_IP:?PUBLIC_IP is required}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}"
: "${INTERNAL_API_KEY:?INTERNAL_API_KEY is required}"
export APP_NAME="${APP_NAME:-Zelvo}"
export POSTGRES_USER="${POSTGRES_USER:-zelvo}"
export POSTGRES_DB="${POSTGRES_DB:-zelvo}"
export TRUNK_HOST="${TRUNK_HOST:-}"
export TRUNK_PORT="${TRUNK_PORT:-5060}"
export TRUNK_USER="${TRUNK_USER:-}"
export TRUNK_PASS="${TRUNK_PASS:-}"
export TRUNK_CALLERID="${TRUNK_CALLERID:-}"
export TRUNK_REGISTER="${TRUNK_REGISTER:-yes}"
export LOCAL_IP="${LOCAL_IP:-}"
if [ -n "$TRUNK_HOST" ]; then export TRUNK_ENABLED=yes; else export TRUNK_ENABLED=no; fi

VARS='$DOMAIN $PUBLIC_IP $LOCAL_IP $APP_NAME $POSTGRES_USER $POSTGRES_DB $POSTGRES_PASSWORD $INTERNAL_API_KEY $TRUNK_HOST $TRUNK_PORT $TRUNK_USER $TRUNK_PASS $TRUNK_CALLERID $TRUNK_ENABLED'

# Start from a clean config dir (keep asterisk.conf for the distro's paths).
find /etc/asterisk -type f ! -name asterisk.conf -delete

for f in /etc/asterisk-templates/*.conf; do
  name=$(basename "$f")
  case "$name" in
    pjsip_trunk.conf) [ "$TRUNK_ENABLED" = yes ] || continue ;;
    pjsip_trunk_register.conf) { [ "$TRUNK_ENABLED" = yes ] && [ "$TRUNK_REGISTER" = yes ]; } || continue ;;
  esac
  envsubst "$VARS" < "$f" > "/etc/asterisk/$name"
done

# NAT (e.g. AWS/GCP): map the private host IP to the public IP in ICE candidates.
if [ -n "$LOCAL_IP" ]; then
  printf '\n[ice_host_candidates]\n%s => %s\n' "$LOCAL_IP" "$PUBLIC_IP" >> /etc/asterisk/rtp.conf
fi

chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk 2>/dev/null || true
chmod 640 /etc/asterisk/*.conf

exec "$@"
