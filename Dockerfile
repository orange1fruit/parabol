FROM node:24.16.0-trixie AS deps

ENV HUSKY=0 \
    PNPM_HOME=/pnpm
ENV PATH="${PNPM_HOME}:${PATH}"

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.30.0 --activate
RUN git config --global url."https://github.com/enahum/redux-offline.git".insteadOf git@github.com:enahum/redux-offline.git

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/client/package.json packages/client/package.json
COPY packages/embedder/package.json packages/embedder/package.json
COPY packages/integration-tests/package.json packages/integration-tests/package.json
COPY packages/mattermost-plugin/package.json packages/mattermost-plugin/package.json
COPY packages/server/package.json packages/server/package.json

RUN pnpm install --frozen-lockfile

FROM deps AS build

ARG DD_GIT_REPOSITORY_URL=""
ARG DD_GIT_COMMIT_SHA="unknown"

ENV NODE_ENV=production \
    HOST=localhost \
    PROTO=http \
    PORT=3000 \
    SERVER_ID=0 \
    FILE_STORE_PROVIDER=local \
    POSTGRES_USE_PGVECTOR=false \
    AI_EMBEDDING_MODELS=[] \
    AI_GENERATION_MODELS=[] \
    AI_EMBEDDER_WORKERS=0 \
    DD_GIT_REPOSITORY_URL=${DD_GIT_REPOSITORY_URL} \
    DD_GIT_COMMIT_SHA=${DD_GIT_COMMIT_SHA}

COPY . .

RUN pnpm build --no-deps

FROM node:24.16.0-trixie-slim AS runtime

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates fontconfig && \
    rm -rf /var/lib/apt/lists/*

ENV HOME=/home/node \
    USER=node \
    NODE_ENV=production \
    PORT=3000 \
    FILE_STORE_PROVIDER=local

WORKDIR /home/node/parabol

RUN mkdir -p /home/node/parabol/self-hosted /usr/share/fonts && \
    chown -R node:node /home/node/parabol

COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=build --chown=node:node /app/.env.example ./.env.example
COPY --from=build /app/static/fonts /usr/share/fonts
COPY --chown=node:node docker/entrypoint.sh /usr/local/bin/parabol-entrypoint

RUN chmod +x /usr/local/bin/parabol-entrypoint

USER node

EXPOSE 3000

ENTRYPOINT ["parabol-entrypoint"]
CMD ["web"]
