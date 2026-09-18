# The API runs TypeScript directly through Node's type stripping, so there is no
# build step and no compiled output to keep in sync with the source. That needs
# Node 22 or newer.
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

RUN corepack enable

# Workspace manifests first, so a dependency install is only redone when a
# dependency actually changes rather than on every source edit.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY packages/core/package.json ./packages/core/
COPY packages/chains/package.json ./packages/chains/
COPY packages/morpho/package.json ./packages/morpho/
COPY packages/reserve/package.json ./packages/reserve/

RUN pnpm install --frozen-lockfile --filter @staq/api...

COPY packages ./packages
COPY apps/api ./apps/api

# Run as a non-root user. A process that never needs to write to its own image
# should not be able to.
USER node

EXPOSE 3000
CMD ["node", "--experimental-strip-types", "apps/api/src/server.ts"]
