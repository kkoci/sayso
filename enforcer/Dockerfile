# Enforcer image. Build from the repo root:  docker build -f enforcer/Dockerfile -t mandate/enforcer .
# Base image pinned by digest. Runs TypeScript with tsx (no bundling, so the wasm in web-sdk loads as published).
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS deps
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN npm install -g pnpm@11.20.0 >/dev/null
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/receipt/package.json packages/receipt/
COPY enforcer/package.json enforcer/
RUN pnpm install --frozen-lockfile --prod --filter @mandate/enforcer... --config.dedupe-peer-dependents=false

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
WORKDIR /app
COPY --from=deps /app /app
COPY packages/receipt/src packages/receipt/src
COPY enforcer/src enforcer/src
ENV NODE_ENV=production PORT=8000 DSTACK_SOCKET=/var/run/dstack.sock
USER node
EXPOSE 8000
WORKDIR /app/enforcer
CMD ["node", "--import", "tsx", "src/main.ts"]
