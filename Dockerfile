# Imagem do modo remoto (Streamable HTTP + OAuth). Ver docs/DEPLOY.md.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production \
    MCP_TRANSPORT=http \
    PORT=8080 \
    GRAPH_TOKEN_CACHE_PATH=/data/token-cache.json \
    GRAPH_ACCOUNTS_PATH=/data/accounts.json
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# /data guarda o cache de tokens do MSAL e a lista de contas. Em produção é um volume persistente.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
