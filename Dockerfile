FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src/ src/
RUN npm run build && npm prune --omit=dev --offline --no-audit

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules/
COPY --from=build /app/dist dist/
USER node

FROM runtime AS worker
CMD ["node", "dist/worker.js"]

FROM runtime AS api
COPY public/ public/
CMD ["node", "dist/api.js", "--container"]
