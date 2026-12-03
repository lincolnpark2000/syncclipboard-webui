FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production PORT=8080 SESSION_DIR=/app/session-data
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules/pngjs ./node_modules/pngjs
COPY server ./server
RUN chmod -R a+rX dist server \
    && mkdir -m 700 /app/session-data \
    && chown node:node /app/session-data
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]
