FROM node:24-trixie-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 CHAT_DATA_DIR=/data

RUN install -d -m 0700 -o node -g node /data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
# Keep packaged code and assets owned by root. The node user writes to /data and temporary storage.
COPY . ./

USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz', { signal: AbortSignal.timeout(2000) }).then(r => { if (!r.ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })"]
CMD ["node", "server.js"]
