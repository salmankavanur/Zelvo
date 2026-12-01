FROM alpine:3.20

# Asterisk with PJSIP (bundled), PostgreSQL realtime/CDR, SRTP (needed for WebRTC DTLS-SRTP)
RUN apk add --no-cache \
      asterisk asterisk-pgsql asterisk-srtp \
      asterisk-sounds-en asterisk-sounds-moh \
      gettext curl tini

COPY conf/ /etc/asterisk-templates/
COPY entrypoint.sh /entrypoint.sh
# Strip Windows line endings in case the repo was checked out with CRLF
RUN sed -i 's/\r$//' /entrypoint.sh /etc/asterisk-templates/* && chmod +x /entrypoint.sh

ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
CMD ["asterisk", "-f", "-vvv", "-U", "asterisk", "-G", "asterisk"]
