# NAQSH Print Studio Backend - Production Docker Image (Render / Google Cloud Run)
# Classical computer vision stack only (OpenCV headless, NumPy, Pillow, FastAPI).
# No AI models, GPU drivers, or external inference SDKs.

FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=8000 \
    APP_ENV=production \
    TRUST_PROXY_HEADERS=true \
    UPLOAD_DIR=/tmp/naqsh_uploads

# Minimal runtime library required by OpenCV headless wheels on slim Debian.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# Create unprivileged runtime user and private ephemeral storage directory.
RUN groupadd --gid 10001 appgroup \
    && useradd --uid 10001 --gid appgroup --shell /usr/sbin/nologin --create-home appuser \
    && mkdir -p /tmp/naqsh_uploads \
    && chown -R appuser:appgroup /tmp/naqsh_uploads \
    && chmod 700 /tmp/naqsh_uploads

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=appuser:appgroup app ./app

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import os, urllib.request; port = os.getenv('PORT', '8000'); urllib.request.urlopen(f'http://127.0.0.1:{port}/health', timeout=4).read()" || exit 1

# Single worker intentionally matches single-instance ephemeral temp storage design.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --proxy-headers --forwarded-allow-ips='*' --no-access-log"]
