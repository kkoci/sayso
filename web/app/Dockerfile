# Sayso app server + frontend, for a public host (docs/hosting.md). Build from the repo root:
#   docker build -f web/app/Dockerfile -t sayso-app .
# Runs TypeScript with tsx like the enforcer (no bundling, so web-sdk's wasm loads as published).
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN npm install -g pnpm@11.20.0 >/dev/null
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/receipt/package.json packages/receipt/
COPY verifier/package.json verifier/
COPY web/app/package.json web/app/
RUN pnpm install --frozen-lockfile --filter @mandate/app... --config.dedupe-peer-dependents=false
COPY packages/receipt packages/receipt
COPY verifier/src verifier/src
COPY verifier/tsconfig.json verifier/
COPY web/app web/app
RUN pnpm --filter @mandate/app build
ENV NODE_ENV=production SAYSO_HOSTED=1 PORT=8787 DATA_DIR=/var/data
# Runs as root: a host's mounted disk (Render's at /var/data) and secret files (/etc/secrets) are
# root-owned, and a non-root user can't write or read them. The container holds no other secrets.
RUN mkdir -p /var/data
EXPOSE 8787
WORKDIR /app/web/app
CMD ["node", "--import", "tsx", "server/main.ts"]
