FROM alpine:3.20

# Asterisk with PJSIP (bundled), PostgreSQL realtime/CDR, SRTP (needed for WebRTC DTLS-SRTP)
RUN apk add --no-cache \
      asterisk asterisk-pgsql asterisk-srtp \
      asterisk-sounds-en asterisk-sounds-moh \
      gettext curl tini

COPY conf/ /etc/asterisk-templates/
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
CMD ["asterisk", "-f", "-vvv", "-U", "asterisk", "-G", "asterisk"]
