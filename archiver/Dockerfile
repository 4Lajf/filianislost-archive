# sharp ships prebuilt linux-x64 binaries for glibc; the slim Debian base picks
# those up without a compile step. Alpine would force a musl source build.
FROM node:22-bookworm-slim

WORKDIR /app

# Dependencies first so image rebuilds after a source edit stay cached.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

COPY src ./src

ENV NODE_ENV=production

# A capture allocates a ~100 MB canvas plus decode buffers, and at minute
# cadence it also holds ~3 MB of tile bytes for conditional requests. Give V8
# room so a long-running container does not spend its life in GC.
ENV NODE_OPTIONS=--max-old-space-size=1024

# The archive is remote, so liveness is "can this process still reach storage
# and the wall", not "is a port open".
HEALTHCHECK --interval=15m --timeout=60s --start-period=30s --retries=3 \
	CMD node src/index.js --verify || exit 1

USER node

CMD ["node", "src/index.js"]
