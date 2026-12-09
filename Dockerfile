# Multi-stage build for chess: Node web build → tiny runtime with Stockfish.

# ---- Stage 1: build everything ----
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Native deps for better-sqlite3 compile
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# Workspace install — `npm ci` enforces the lockfile so the image is
# reproducible across machines and CI.
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --include=dev

# Sources
COPY server ./server
COPY web ./web

# Build server (TS → JS) and web (Vite → static dist)
RUN npm run build

# ---- Stage 2: production node_modules (built with native toolchain) ----
FROM node:20-bookworm-slim AS prod-deps
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --omit=dev --workspace=server

# ---- Stage 3: runtime ----
FROM node:20-bookworm-slim AS runtime
WORKDIR /app

# Stockfish from Debian repos + tini as PID 1 to reap child Stockfish processes
RUN apt-get update && apt-get install -y --no-install-recommends \
    stockfish ca-certificates tini util-linux \
 && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY server/package.json ./server/
COPY --from=prod-deps /app/node_modules ./node_modules

# Copy built artifacts from builder
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/web/dist ./web/dist
# Operator-invoked snapshots use the same native SQLite ABI as this image.
COPY scripts/database-snapshot.mjs ./scripts/database-snapshot.mjs

# CHANGELOG is read at runtime by /api/meta/changelog
COPY CHANGELOG.md ./CHANGELOG.md

# Persistent data lives here — mount a volume to keep DB across container restarts
RUN mkdir -p /app/data && chown -R node:node /app/data
VOLUME ["/app/data"]

ENV NODE_ENV=production \
    PORT=8800 \
    HOST=0.0.0.0 \
    DB_PATH=/app/data/chess.db \
    STOCKFISH_PATH=/usr/games/stockfish

USER node
EXPOSE 8800
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8800) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/dist/index.js"]
