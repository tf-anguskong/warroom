FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY . .
# npm keeps a package in server/node_modules when another one needs a different version of it.
RUN npm run build && npm prune --omit=dev && mkdir -p server/node_modules

FROM node:24-alpine
LABEL org.opencontainers.image.source=https://github.com/tf-anguskong/warroom \
      org.opencontainers.image.licenses=LicenseRef-PolyForm-Small-Business-1.0.0
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    CLIENT_DIST=/app/client/dist
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
# The license and its Required Notice travel with every copy of the image.
COPY LICENSE.md COMMERCIAL.md ./
RUN mkdir -p /data /keys && chown node:node /data /keys
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/dist/index.js"]
