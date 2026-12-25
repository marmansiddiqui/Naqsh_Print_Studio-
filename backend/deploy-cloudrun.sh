#!/usr/bin/env bash
set -euo pipefail

# Deploy NAQSH Print Studio FastAPI backend to Google Cloud Run (single-instance ephemeral mode).
#
# Required environment variables before running:
#   export GCP_PROJECT_ID="your-gcp-project-id"
#   export ALLOWED_ORIGINS="https://your-frontend.vercel.app"
#
# Optional:
#   export GCP_REGION="us-central1"
#   export SERVICE_NAME="naqsh-print-studio-api"
#   export SESSION_SECRET="$(openssl rand -hex 32)"

: "${GCP_PROJECT_ID:?Set GCP_PROJECT_ID to your Google Cloud project ID.}"
: "${ALLOWED_ORIGINS:?Set ALLOWED_ORIGINS to your exact Vercel HTTPS URL (no trailing slash).}"

GCP_REGION="${GCP_REGION:-us-central1}"
SERVICE_NAME="${SERVICE_NAME:-naqsh-print-studio-api}"
SESSION_SECRET="${SESSION_SECRET:-$(python3 -c 'import secrets; print(secrets.token_hex(32))')}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

gcloud run deploy "$SERVICE_NAME" \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --source "$SCRIPT_DIR" \
  --allow-unauthenticated \
  --port 8080 \
  --cpu 2 \
  --memory 2Gi \
  --timeout 120 \
  --min-instances 0 \
  --max-instances 1 \
  --concurrency 4 \
  --set-env-vars "APP_ENV=production,TRUST_PROXY_HEADERS=true,ENABLE_DOCS=false,ALLOWED_ORIGINS=${ALLOWED_ORIGINS},SESSION_SECRET=${SESSION_SECRET},SESSION_TTL_SECONDS=3600,UPLOAD_TTL_SECONDS=1800,MAX_UPLOAD_MB=25,MAX_IMAGE_PIXELS=64000000,MAX_TOTAL_STORAGE_MB=512,MAX_CONCURRENT_JOBS=2,RATE_LIMIT_PER_MINUTE=120,RATE_LIMIT_UPLOADS_PER_MINUTE=20,RATE_LIMIT_PROCESSING_PER_MINUTE=24"

echo ""
echo "Copy the printed HTTPS Service URL and set it in Vercel as:"
echo "  VITE_API_BASE_URL=<Service URL>"
