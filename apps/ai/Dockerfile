FROM node:22-bookworm-slim
WORKDIR /app
COPY demo.mjs app-agent.mjs prompt.mjs evaluation.mjs index.html ./
USER 10001:10001
EXPOSE 8080
CMD ["node", "demo.mjs"]
