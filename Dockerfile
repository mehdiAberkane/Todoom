# Todoom in a browser, in a container (TOD-146): `todoom serve` on a data folder
# mounted at /data. The base image is pinned by digest (Dependabot updates it);
# nothing is installed when the container runs.

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No dependency script runs, as in the CI.
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm run build:cli

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
# The server and the interface are built files: no package manager is left in the image.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn* \
  && mkdir -p /state && chown node:node /state
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-cli/todoom.mjs ./todoom.mjs
# Inside the container the server listens to every address, so it demands
# TODOOM_TOKEN; what the host publishes is chosen in compose.yaml.
# The filesystem is read-only: the `todoom` command, run inside the container,
# keeps its locks in /state, and shares the server's snapshots and settings.
ENV NODE_ENV=production \
    TODOOM_DIR=/data \
    TODOOM_STATIC=/app/dist \
    TODOOM_STATE_DIR=/state \
    XDG_CONFIG_HOME=/state \
    TODOOM_SNAPSHOT_DIR=/state/snapshots \
    TODOOM_LOCAL_SETTINGS=/state/settings.json \
    TODOOM_HOST=0.0.0.0 \
    TODOOM_PORT=8080 \
    TODOOM_HOSTNAME=docker
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${TODOOM_PORT}/health" || exit 1
ENTRYPOINT ["node", "/app/todoom.mjs", "serve"]
