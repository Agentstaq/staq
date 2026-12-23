FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/mcp/package.json ./apps/mcp/
COPY packages/core/package.json ./packages/core/
COPY packages/chains/package.json ./packages/chains/
COPY packages/morpho/package.json ./packages/morpho/
COPY packages/swap/package.json ./packages/swap/

RUN pnpm install --frozen-lockfile --prod --filter @staq/mcp...

COPY packages ./packages
COPY apps/mcp ./apps/mcp

USER node

EXPOSE 3000
CMD ["node", "--experimental-strip-types", "apps/mcp/src/server.ts"]
