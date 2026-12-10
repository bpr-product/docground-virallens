FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json ./
COPY apps/web/package.json apps/web/package.json
# A lockfile must be generated and committed before a reproducible public release.
RUN npm install --no-audit --no-fund

FROM dependencies AS backend
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY tsconfig.json ./
RUN chown -R node:node /app
USER node
CMD ["npm","run","api"]

FROM dependencies AS web-build
COPY apps/web apps/web
RUN npm run build -w @docground/web

FROM web-build AS web
ENV NODE_ENV=production
RUN chown -R node:node /app
USER node
EXPOSE 3000
CMD ["npm","run","start","-w","@docground/web"]
