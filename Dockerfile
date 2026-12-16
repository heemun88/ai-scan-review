FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci

# Reuse the npm cache and keep production installs independent of source edits.
FROM dependencies AS production
WORKDIR /production
COPY package*.json ./
RUN npm ci --omit=dev --offline --no-audit

FROM dependencies AS build
COPY tsconfig*.json ./
COPY src/ src/
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=production /production/node_modules node_modules/
COPY --from=build /app/dist dist/
USER node

FROM runtime AS worker
CMD ["node", "dist/worker.js"]

FROM aquasec/trivy@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb AS demo-trivy
FROM node:24-bookworm-slim AS demo-tools
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/demo \
    && /opt/demo/bin/pip install --no-cache-dir semgrep==1.125.0
COPY --from=demo-trivy /usr/local/bin/trivy /usr/local/bin/trivy

FROM demo-tools AS demo
COPY --from=runtime /app /app
WORKDIR /app
USER node

FROM runtime AS api
COPY public/ public/
CMD ["node", "dist/api.js", "--container"]
