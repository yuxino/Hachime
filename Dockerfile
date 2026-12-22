# syntax=docker/dockerfile:1

# ---- Console build ----
FROM node:22-bookworm-slim AS console-build
WORKDIR /src/console
COPY apps/console/package.json apps/console/package-lock.json ./
RUN npm ci
COPY apps/console/ ./
ENV VITE_API_BASE_URL=/api/v1
RUN npm run build

# ---- Server build ----
FROM node:22-bookworm-slim AS server-build
WORKDIR /src/server
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY apps/server/package.json apps/server/package-lock.json ./
RUN npm ci
COPY apps/server/tsconfig.json ./
COPY apps/server/src ./src
RUN npm run build && npm prune --omit=dev

# ---- Runtime ----
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=2003 \
    MOFU_SETUP_ENABLED=true \
    MOFU_DATA_DIR=/data \
    MOFU_CONSOLE_DIST_DIR=/app/console-dist

COPY --from=server-build --chown=node:node /src/server/package.json ./
COPY --from=server-build --chown=node:node /src/server/node_modules ./node_modules
COPY --from=server-build --chown=node:node /src/server/dist ./dist
COPY --from=console-build --chown=node:node /src/console/dist ./console-dist

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 2003

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 2003) + '/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/app.js"]
