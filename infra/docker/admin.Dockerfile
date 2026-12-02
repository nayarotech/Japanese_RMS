# syntax=docker/dockerfile:1
# Admin console image (Next.js standalone output). Serves admin.insyokuten.jp only. Build context: repository root.
#   docker build -f infra/docker/admin.Dockerfile -t restaurant-platform/admin .
# TEMPLATE (Phase 0): requires Next.js to be installed and `output: "standalone"` in apps/admin/next.config.ts.
# Runtime env: PLATFORM_API_INTERNAL_URL (private API URL) and PLATFORM_PUBLIC_HOST (e.g. admin.insyokuten.jp).
# No database credentials, MFA key or other secret is ever given to this image.

ARG NODE_IMAGE=node:26-trixie-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true \
    NEXT_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@10.34.9 && npm cache clean --force
WORKDIR /repo

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/admin/package.json apps/admin/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter "@restaurant-platform/admin..."
COPY tsconfig.base.json ./
COPY apps/admin apps/admin
RUN pnpm --filter "@restaurant-platform/admin..." run build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3100
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/admin/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/admin/.next/static ./apps/admin/.next/static
USER node
EXPOSE 3100
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3100/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "apps/admin/server.js"]
