# The X bot. Built from the repo root (Railway's default context):
#
#   docker build -f apps/xbot/Dockerfile .
#
# Cards are drawn in headless Chromium, so this starts from Playwright's own
# image, which has the browser and every library it needs. Its tag must match
# the playwright version in pnpm-lock.yaml exactly, or Playwright looks for a
# browser build that is not there: bump them together.
FROM mcr.microsoft.com/playwright:v1.64.1-noble

ENV NODE_ENV=production
WORKDIR /app

# The pnpm the repo pins in package.json's packageManager.
RUN npm install -g pnpm@10.12.4

# Manifests first, so dependencies are only reinstalled when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/xbot/package.json ./apps/xbot/
COPY packages/core/package.json ./packages/core/

RUN pnpm install --frozen-lockfile --prod --filter @staq/xbot...

COPY packages/core ./packages/core
COPY apps/xbot ./apps/xbot

# Playwright's unprivileged user. The app files stay root-owned and read-only
# to it; a dry run writes its cards to /tmp, the only place it may write.
USER pwuser
ENV XBOT_OUT_DIR=/tmp/out

WORKDIR /app/apps/xbot
CMD ["node", "--experimental-strip-types", "src/bot.mts"]
