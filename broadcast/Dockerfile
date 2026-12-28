FROM node:22-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg nginx libnginx-mod-rtmp && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.mjs zoom.mjs ./
USER node
# Gate changes to the relay on local WebM, MP4 and Zoom RTMP playback.
FROM runtime AS verified
COPY relay.test.mjs ./
RUN npm test && touch /tmp/relay-verified

FROM runtime
COPY --from=verified /tmp/relay-verified /tmp/relay-verified
ENV PORT=8080
EXPOSE 8080 1935
CMD ["node", "server.mjs"]
