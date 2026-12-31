FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 FEDGRID_PUBLIC_DEPLOYMENT=1 FEDGRID_DB_PATH=/storage/fedgrid.sqlite
COPY --from=build /app/package.json /app/server.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/src ./src
COPY --from=build /app/fedgrid-agents/sample-data ./fedgrid-agents/sample-data
COPY --from=build /app/data/bengaluru-directory.json /app/data/bengaluru-basemap.geojson.gz /app/data/bengaluru-map-font.pbf ./data/
RUN mkdir /storage && chown node:node /storage
COPY docker-start.mjs ./
CMD ["node","docker-start.mjs"]
