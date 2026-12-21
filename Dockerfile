# Multi-stage Dockerfile for SONIX VIDEO Stremio addon
# --- build stage ---
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund

COPY tsconfig.json prebuild.js ./
COPY scripts ./scripts
COPY public ./public
COPY src ./src

RUN npm run typecheck \
 && npm run build \
 && node prebuild.js

# --- runtime stage ---
FROM node:20-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

COPY --from=build --chown=node:node /app/dist ./dist
RUN mkdir -p dist/cache/catalog dist/cache/hints \
 && touch dist/sonix_video_catalog_cache.json \
 && chown -R node:node /app/dist

USER node

ENV PORT=5000
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/addon.js"]
