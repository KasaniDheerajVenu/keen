FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci
COPY backend backend
RUN npm run build --workspace @keen/backend
COPY frontend frontend
RUN npm run build --workspace @keen/frontend

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --omit=dev --workspace @keen/backend --include-workspace-root=false && npm cache clean --force
COPY --from=build --chown=node:node /app/backend/dist backend/dist
COPY --from=build --chown=node:node /app/backend/drizzle backend/drizzle
COPY --from=build --chown=node:node /app/frontend/dist frontend/dist
WORKDIR /app/backend
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
