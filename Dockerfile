# ─────────────────────────────────────────────────────────────
# AURORA · Dockerfile (runs the SSE gateway demo)
# ─────────────────────────────────────────────────────────────

FROM oven/bun:1.2.10-alpine AS base
WORKDIR /app

# ── dependencies (cached independently of source) ───────────
FROM base AS deps
COPY package.json ./
RUN bun install

# ── build & typecheck ────────────────────────────────────────
FROM deps AS build
COPY tsconfig.json ./
COPY tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN bun run build
RUN bun run typecheck

# ── runtime ──────────────────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY examples ./examples
# The SSE gateway example imports from the package source (src/), so the
# runtime image carries it alongside the built dist bundle.
COPY --from=build /app/src ./src
COPY package.json ./

# The container runs the SSE gateway demo, which streams scheduler
# events for a small DAG over Server-Sent Events on /events.
EXPOSE 8080
CMD ["bun", "run", "examples/sse-gateway.ts"]
