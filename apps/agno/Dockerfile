FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --disable-pip-version-check --no-cache-dir -r requirements.txt && pip check
COPY server.py .
COPY --from=samples notes.json .
ENV HOME=/tmp AGNO_TELEMETRY=false PYTHONDONTWRITEBYTECODE=1
USER 10001:10001
EXPOSE 8000
CMD ["python","-m","uvicorn","server:app","--host","0.0.0.0","--port","8000","--no-access-log"]
