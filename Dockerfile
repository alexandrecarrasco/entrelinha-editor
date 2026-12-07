# syntax=docker/dockerfile:1

# --- build: install everything, compile the packages ---
FROM node:26-bookworm-slim AS build
RUN npm install -g pnpm@12.26.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/ext-tables/package.json packages/ext-tables/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN pnpm install --frozen-lockfile

COPY packages packages
RUN pnpm build \
 && pnpm --filter @entrelinha/server deploy --prod --legacy /out

# --- runtime: the server with production dependencies and the built web app ---
FROM node:26-bookworm-slim
ENV NODE_ENV=production PORT=3000 STATIC_DIR=/app/web ASSETS_DIR=/data/assets
WORKDIR /app
RUN mkdir -p /data/assets && chown node:node /data/assets
COPY --from=build /out ./
COPY --from=build /app/packages/web/dist ./web
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/index.js"]
