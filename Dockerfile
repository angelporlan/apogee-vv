FROM node:22-alpine AS dependencies
WORKDIR /workspace
RUN npm install --global --no-audit --no-fund pnpm@11.22.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/hil-simulator/package.json packages/hil-simulator/
COPY packages/telemetry-core/package.json packages/telemetry-core/
RUN --mount=type=cache,id=apogee-vv-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

FROM dependencies AS protocol
COPY packages/protocol packages/protocol
RUN pnpm --filter @apogee/protocol build

FROM protocol AS simulator-build
COPY packages/hil-simulator packages/hil-simulator
RUN --mount=type=cache,id=apogee-vv-store,target=/pnpm/store \
    pnpm --filter @apogee/hil-simulator build && \
    pnpm --store-dir /pnpm/store --filter @apogee/hil-simulator deploy --legacy --prod /output

FROM node:22-alpine AS simulator
WORKDIR /app
COPY --from=simulator-build /output/ ./
USER node
EXPOSE 4100
CMD ["node", "dist/main.js"]
