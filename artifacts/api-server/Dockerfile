FROM node:24-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10 --activate

WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY lib ./lib
COPY scripts ./scripts
COPY services/translation-worker/language_providers.json ./services/translation-worker/language_providers.json
COPY services/translation-worker/translation_policy.json ./services/translation-worker/translation_policy.json
COPY artifacts/api-server ./artifacts/api-server

RUN pnpm install --frozen-lockfile --filter @workspace/api-server...
RUN cd artifacts/api-server && node ./build.mjs

FROM node:24-slim AS runner

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /workspace

COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/artifacts/api-server/node_modules ./artifacts/api-server/node_modules
COPY --from=builder /workspace/artifacts/api-server/package.json ./artifacts/api-server/package.json
COPY --from=builder /workspace/artifacts/api-server/dist ./artifacts/api-server/dist
COPY --from=builder /workspace/services/translation-worker/language_providers.json ./services/translation-worker/language_providers.json
COPY --from=builder /workspace/services/translation-worker/translation_policy.json ./services/translation-worker/translation_policy.json

EXPOSE 8080

CMD ["node", "--enable-source-maps", "./artifacts/api-server/dist/index.mjs"]
