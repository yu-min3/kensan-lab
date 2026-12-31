FROM node:22-bookworm-slim
WORKDIR /app
COPY demo.mjs app-agent.mjs prompt.mjs evaluation.mjs index.html ./
COPY samples/notes.json architecture.html ./
COPY --from=tokens tokens.css /tmp/tokens.css
RUN sed -i "/^\/\* tokens \*\/$/r /tmp/tokens.css" architecture.html
USER 10001:10001
EXPOSE 8080
CMD ["node", "demo.mjs"]
