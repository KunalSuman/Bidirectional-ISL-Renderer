FROM node:22-slim

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    PORT=3000

# Install Python 3 + pip + SpaCy English model (kept warm in memory by server.js)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir "spacy>=3.7.0,<4.0.0" \
    && /opt/venv/bin/python -m spacy download en_core_web_sm

ENV PYTHON_BIN=/opt/venv/bin/python

WORKDIR /app
COPY . /app

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
