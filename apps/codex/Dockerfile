FROM node:22-bookworm-slim
WORKDIR /opt/cli
COPY package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force \
    && node -e 'require("node:fs").writeFileSync("ca-certificates.pem", require("node:tls").rootCertificates.join("\n"))' \
    && ./node_modules/.bin/codex --version
WORKDIR /app
COPY worker.mjs prompt.mjs ./
COPY --from=samples notes.json .
ENV HOME=/tmp CODEX_HOME=/var/lib/codex SSL_CERT_FILE=/opt/cli/ca-certificates.pem CODEX_CA_CERTIFICATE=/opt/cli/ca-certificates.pem
USER 10001:10001
EXPOSE 8080
CMD ["node","/app/worker.mjs"]
