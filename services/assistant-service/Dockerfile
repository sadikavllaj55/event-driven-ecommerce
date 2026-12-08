# syntax=docker/dockerfile:1.7

# ---- deps: production node_modules only ----
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts

# ---- runtime: Node runs .ts directly (type stripping), so no build stage is needed ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    PORT=8086
WORKDIR /app
RUN apk add --no-cache tini
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node ollama ./ollama
COPY --chown=node:node knowledge ./knowledge
USER node
EXPOSE 8086
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# tini forwards SIGTERM so graceful shutdown runs and reaps zombies.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--import", "./src/instrumentation.ts", "src/index.ts"]
