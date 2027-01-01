# One image for every process. The build context is the repository:
#   docker build --file backend/Dockerfile .
FROM oven/bun:1.5-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS base
WORKDIR /app
COPY package.json bun.lock ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/

# --ignore-scripts because `prepare` calls lefthook, which is not installed here.
FROM base AS web
RUN bun install --frozen-lockfile --ignore-scripts
COPY backend ./backend
COPY frontend ./frontend
RUN bun run --cwd frontend build

# Bun installs optional peers as well. Nothing here loads these.
FROM base AS deps
RUN bun install --frozen-lockfile --production --ignore-scripts --filter @paperwasp/backend \
	&& rm -rf node_modules/.bun/typescript@* node_modules/.bun/@typescript+* \
		node_modules/.bun/@electric-sql+* node_modules/.bun/bun-types@*

# Not bundled: Bun runs the same TypeScript files the tests run.
FROM oven/bun:1.5-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645 AS runtime
# Security fixes that came out after this base image.
RUN apk upgrade --no-cache
ENV NODE_ENV=production
# Bun links a workspace's packages into the root store, so both folders are needed.
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=deps /app/backend/node_modules /app/backend/node_modules
COPY backend /app/backend
COPY deploy/sql /app/deploy/sql
COPY LICENSE THIRD_PARTY_NOTICES /app/
# WEB_ROOT is /app/web/user for the API and /app/web/admin for the Admin API.
COPY --from=web /app/frontend/dist /app/web

WORKDIR /app/backend
USER bun
EXPOSE 3000 3100 9464
# The other processes: src/gateway.ts, src/dispatcher.ts, src/notifier.ts and src/sealer.ts
CMD ["bun", "run", "src/index.ts"]
