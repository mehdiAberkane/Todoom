# Todoom in a browser, in a container (TOD-146): `todoom serve` on a data folder
# mounted at /data. The base image is pinned by digest (Dependabot updates it);
# nothing is installed when the container runs.

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No dependency script runs, as in the CI.
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm run build:cli

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
# Alpine's own fixes since the base image was made, which only comes with the next Node (TOD-242).
# The server and the interface are built files: no package manager is left in the image.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn* \
  && apk upgrade --no-cache \
  && mkdir -p /state && chown node:node /state
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-cli/todoom.mjs ./todoom.mjs
# The packages bundled in todoom.mjs (dist/ has its own): no node_modules is left for a
# scanner to see them, so the release adds these lists to the image's SBOM (TOD-209).
COPY --from=build /app/dist-cli/todoom.cdx.json ./todoom.cdx.json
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
