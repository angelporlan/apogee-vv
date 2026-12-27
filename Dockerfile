FROM node:22-alpine AS dependencies
WORKDIR /workspace
RUN npm install --global --no-audit --no-fund pnpm@11.22.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/mission-control/package.json packages/mission-control/
COPY packages/hil-simulator/package.json packages/hil-simulator/
COPY packages/telemetry-core/package.json packages/telemetry-core/
COPY packages/vv-engine/package.json packages/vv-engine/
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

FROM protocol AS web-build
COPY packages/mission-control packages/mission-control
RUN pnpm --filter @apogee/mission-control build

FROM nginx:1.28-alpine AS web
COPY packages/mission-control/nginx.conf /etc/nginx/nginx.conf
COPY --from=web-build /workspace/packages/mission-control/dist/ /srv/mission-control/
USER nginx
EXPOSE 8080
ENTRYPOINT ["nginx", "-g", "daemon off;"]

FROM protocol AS samples
COPY scripts/generate-samples.ts scripts/
RUN pnpm generate-samples

FROM protocol AS core-build
COPY packages/vv-engine packages/vv-engine
RUN pnpm --filter @apogee/vv-engine build
COPY packages/telemetry-core packages/telemetry-core
RUN --mount=type=cache,id=apogee-vv-store,target=/pnpm/store \
    pnpm --filter @apogee/telemetry-core build && \
    pnpm --store-dir /pnpm/store --filter @apogee/telemetry-core deploy --legacy --prod /output

FROM node:22-alpine AS core
WORKDIR /app
COPY --from=core-build /output/ ./
COPY --from=samples /workspace/scripts/samples/ scripts/samples/
COPY specs/ specs/
ENV RESOURCE_ROOT=/app
USER node
EXPOSE 4000 5500/udp
CMD ["node", "dist/main.js"]
