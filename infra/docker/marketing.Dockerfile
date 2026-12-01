# syntax=docker/dockerfile:1
# Public marketing website (insyokuten.jp). Next.js standalone output. Build context: repository root.
#   docker build -f infra/docker/marketing.Dockerfile -t restaurant-platform/marketing .
# Independent of the RMS: it needs no database, Redis or API, and holds no secrets at build time.
# Public URLs are baked into the client bundle at build time, so pass them as build args per environment.

ARG NODE_IMAGE=node:26-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@10.34.9 && npm cache clean --force
WORKDIR /repo

FROM base AS build
ARG NEXT_PUBLIC_SITE_URL=https://insyokuten.jp
ARG NEXT_PUBLIC_RMS_LOGIN_URL=https://app.insyokuten.jp/login
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NEXT_PUBLIC_RMS_LOGIN_URL=${NEXT_PUBLIC_RMS_LOGIN_URL}
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/marketing/package.json apps/marketing/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@restaurant-platform/marketing..."
COPY tsconfig.base.json ./
COPY apps/marketing apps/marketing
RUN pnpm --filter "@restaurant-platform/marketing" run build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3100
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/marketing/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/marketing/.next/static ./apps/marketing/.next/static
COPY --from=build --chown=node:node /repo/apps/marketing/public ./apps/marketing/public
USER node
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3100/robots.txt').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# Runtime env (not baked in): SITE_ENV=production (allows indexing), INQUIRY_WEBHOOK_URL, INQUIRY_WEBHOOK_SECRET,
# TRUST_PROXY=1 behind the load balancer.
CMD ["node", "apps/marketing/server.js"]
