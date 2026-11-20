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

# Manifests first, so dependencies are only reinstalled when they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# The pnpm the repo pins in package.json's packageManager, read from it so the
# version lives in one place. (The API's image uses corepack for this; this
# image's Node has none.)
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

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
CMD ["node", "--experimental-strip-types", "src/bot.ts"]
