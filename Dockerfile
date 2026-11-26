# ALICE Recap — Production multi-stage Dockerfile (M7 §14.3)
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fontconfig ca-certificates curl && rm -rf /var/lib/apt/lists/*
COPY packages/core/assets/fonts/PT16_Burmese-Bold.ttf /usr/local/share/fonts/PT16_Burmese-Bold.ttf
RUN fc-cache -f -v
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/ai/package.json packages/ai/package.json
COPY packages/pipeline/package.json packages/pipeline/package.json
RUN pnpm install --frozen-lockfile

FROM deps AS builder
COPY . .
RUN pnpm db:generate
ENV NEXT_STANDALONE=1
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @alice/web build

FROM base AS web
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV STORAGE_ROOT=/data/storage
WORKDIR /app
COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder /app/packages/core/assets/fonts ./packages/core/assets/fonts
RUN mkdir -p /data/storage
VOLUME ["/data/storage"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "apps/web/server.js"]

FROM deps AS worker
ENV NODE_ENV=production
ENV STORAGE_ROOT=/data/storage
WORKDIR /app
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/worker ./apps/worker
COPY --from=builder /app/tsconfig.base.json ./tsconfig.base.json
COPY --from=builder /app/node_modules ./node_modules
RUN mkdir -p /data/storage
VOLUME ["/data/storage"]
CMD ["pnpm", "--filter", "@alice/worker", "start"]
