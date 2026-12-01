FROM alpine:3.20
RUN apk add --no-cache git curl docker-cli docker-cli-compose tini
COPY update.sh /update.sh
RUN sed -i 's/\r$//' /update.sh && chmod +x /update.sh
ENTRYPOINT ["/sbin/tini", "--", "/update.sh"]
