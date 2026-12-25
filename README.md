# NAQSH Print Studio

NAQSH Print Studio is a public web application for extracting visible artwork from customer hoodie photos and exporting lossless, print-ready transparent **RGBA PNG** files using **classical computer vision** (OpenCV, NumPy, Pillow) and manual correction tools.

- **No AI models, Gemini API, LLMs, neural networks, API keys, or external background-removal services.**
- **Classical CV pipeline:** CIE Lab ΔE76 color masking, GrabCut with foreground/background constraints, edge feathering, morphology, manual erase/restore brushes, 4-corner perspective correction (`getPerspectiveTransform` / `warpPerspective`), rotate/flip, tight crop, and lossless RGBA PNG export with embedded PPI metadata. *(Note: classical geometry cannot recover hidden artwork or fully remove severe fabric folds.)*

---

## Public Deployment Architecture

```text
Visitor Browser (Phone or Desktop, HTTPS, zero install)
   │
   ▼
Vercel (Static React 19 + TypeScript + Vite 8 + Konva.js)
   │  VITE_API_BASE_URL=https://<your-backend-domain>
   │  X-Session-Token: <unguessable HMAC-signed anonymous token>
   ▼
Render OR Google Cloud Run (Docker: Python 3.11 + FastAPI + OpenCV headless + NumPy + Pillow)
   │  - Strict HTTPS CORS allowlist (no wildcard *)
   │  - Sliding-window rate limiting (429) & bounded CV concurrency (503 / 504)
   │  - Private ephemeral temp storage (/tmp/naqsh_uploads, mode 0700/0600)
   │  - SHA-256 hashed owner isolation + TTL cleanup + 512 MB disk quota (507)
   │  - Single instance (numInstances: 1 / max-instances: 1, uvicorn --workers 1)
```

> **AI Studio hosting note:** AI Studio's sandbox only runs stdlib Python 3.11 (no `pip`, `fastapi`, `cv2`, `numpy`, `pillow`, or `pytest`), so AI Studio **cannot** host the live Python backend or deploy to Render/Cloud Run/Vercel for you. Push this exported repository to GitHub and follow the dashboard steps below.

### Storage & Scaling Design (Important)
- **Current foundation (`ephemeral_single_instance`):** Visitor uploads, masks, and exports live in a private temporary folder (`0700`/`0600` permissions) inside **one** container instance (`--workers 1`, `numInstances: 1` on Render, `--max-instances 1` on Cloud Run). Every artifact is stamped with the SHA-256 hash of its visitor's short-lived session token and automatically swept by a background TTL task every 5 minutes. **Persistence across container restarts or scaling to multiple instances is NOT promised.**
- **Upgrade path for multi-instance hosting:** Replace `TempUploadStore` in `backend/app/storage.py` with private object storage (Google Cloud Storage or S3/R2) using lifecycle auto-deletion rules (e.g., 1 hour) and keep `SESSION_SECRET` shared across replicas.

---

## Deploying to Public HTTPS URLs (Step-by-Step)

### Step 1: Push the Repository to GitHub
Export/download this project, commit all files to a GitHub repository (private or public). No secrets are inside the repository.

### Step 2: Deploy the Backend (Choose Render **or** Google Cloud Run)

#### Option A: Render (Blueprint via `render.yaml`)
1. Sign in to [render.com](https://render.com) → **New +** → **Blueprint**.
2. Connect your GitHub repository — Render reads `/render.yaml` automatically (`rootDir: backend`, `dockerfilePath: ./Dockerfile`, `healthCheckPath: /health`, `numInstances: 1`).
3. When prompted for **`ALLOWED_ORIGINS`**, enter a temporary placeholder like `https://example.vercel.app` (you will update it right after Step 3).
4. `SESSION_SECRET` is generated automatically by Render.
5. Wait for the build and verify the health probe at `https://<your-render-service>.onrender.com/health`.

#### Option B: Google Cloud Run (`backend/deploy-cloudrun.sh`)
```bash
export GCP_PROJECT_ID="your-gcp-project-id"
export GCP_REGION="us-central1"
export ALLOWED_ORIGINS="https://your-app.vercel.app"
bash backend/deploy-cloudrun.sh
```
Copy the printed `https://naqsh-print-studio-api-xxxxx.a.run.app` URL.

### Step 3: Deploy the Frontend to Vercel
1. Sign in to [vercel.com](https://vercel.com) → **Add New…** → **Project**.
2. Import your GitHub repository (`vercel.json` automatically configures Vite, `npm run build`, `dist`, SPA rewrites, and HTTPS security headers).
3. Under **Environment Variables**, add:
   - `VITE_API_BASE_URL` = `https://<your-backend-service-url>` *(no trailing slash, no `localhost`)*
4. Click **Deploy** and copy your live Vercel HTTPS URL (e.g., `https://naqsh-print-studio.vercel.app`).

### Step 4: Lock Backend CORS to Your Live Vercel URL
In Render (**Environment** tab) or Cloud Run (**Edit & Deploy New Revision → Variables**):
- Set `ALLOWED_ORIGINS` = `https://naqsh-print-studio.vercel.app` *(exact HTTPS origin, no trailing slash, comma-separated if adding a custom domain)*.
- Redeploy/restart the backend revision so CORS changes apply.

### Step 5: Verify the Public Deployment
1. Open `https://<your-backend-url>/health` — confirm `"status": "ok"`, `"processing_mode": "classical_cv"`, `"session_isolation": true`, `"ai_enabled": false`.
2. Open your Vercel HTTPS URL on **both a desktop and a phone**, upload a hoodie photo, extract, refine, export a transparent PNG, and inspect the downloaded file with `scripts/verify_png_transparency.py`.

---

## Environment Variables Reference

### Frontend (Vercel)
| Variable | Required in Prod | Example | Purpose |
| --- | --- | --- | --- |
| `VITE_API_BASE_URL` | **Yes** | `https://naqsh-print-studio-api.onrender.com` | Public HTTPS URL of your FastAPI backend (never `localhost`). |
| `BACKEND_URL` | Local dev only | `http://127.0.0.1:8000` | Target for Vite's local `/api` dev proxy. |

### Backend (Render / Cloud Run)
| Variable | Default (Prod) | Purpose |
| --- | --- | --- |
| `APP_ENV` | `production` | Enforces HTTPS-only `ALLOWED_ORIGINS` and production defaults. |
| `ALLOWED_ORIGINS` | *(empty — must set!)* | Exact comma-separated HTTPS frontend origins (no `*`). |
| `SESSION_SECRET` | Auto-generated | 32+ char secret for HMAC-signing anonymous session tokens. |
| `TRUST_PROXY_HEADERS` | `true` | Uses first `X-Forwarded-For` IP for hashed rate limiting. |
| `ENABLE_DOCS` | `false` | Disables public `/docs` and `/openapi.json` in production. |
| `SESSION_TTL_SECONDS` | `3600` | Anonymous visitor session lifetime (1 hour). |
| `UPLOAD_TTL_SECONDS` | `1800` | Auto-delete uploads, masks & exports after 30 minutes. |
| `MAX_UPLOAD_MB` | `25` | Max upload size per file. |
| `MAX_IMAGE_PIXELS` | `64000000` | Decompression-bomb pixel ceiling (64 MP). |
| `MAX_TOTAL_STORAGE_MB` | `512` | Ephemeral disk quota before returning HTTP `507`. |
| `MAX_CONCURRENT_JOBS` | `2` | Simultaneous OpenCV/Pillow jobs before queueing / HTTP `503`. |
| `PROCESSING_QUEUE_TIMEOUT_SECONDS` | `10` | Max wait for a free CV worker slot. |
| `PROCESSING_TIMEOUT_SECONDS` | `90` | Hard per-job timeout before returning HTTP `504`. |
| `RATE_LIMIT_PER_MINUTE` | `120` | Global requests per minute per hashed client IP. |
| `RATE_LIMIT_UPLOADS_PER_MINUTE` | `20` | Upload requests per minute per hashed client IP. |
| `RATE_LIMIT_PROCESSING_PER_MINUTE` | `24` | Extract/refine/export requests per minute per hashed client IP. |

---

## Hosting, Storage & Bandwidth Cost Estimates

*(Approximate public pricing tiers; check vendor pricing pages before launching high traffic.)*

| Component | Recommended Tier | Typical Cost | Limits & Trade-offs |
| --- | --- | --- | --- |
| **Frontend (Vercel)** | Hobby / Pro | $0/mo (Hobby, non-commercial) · $20/mo (Pro) | Static SPA bundle; global HTTPS CDN included. |
| **Backend (Render)** | Standard (2 GB RAM, 1 CPU) | ~$25/mo | Always-on, single instance (`numInstances: 1`). Free/512 MB tier is **not** recommended for full-res GrabCut or 4500×5400 PNG export (OOM risk + slow cold starts). |
| **Backend (Cloud Run)** | Scale-to-zero (2 vCPU, 2 GiB, `max-instances=1`) | $0 idle; pay per request-second | Great for low/bursty traffic; cold starts add ~2–5 s when waking. Set budget alerts in GCP billing. |
| **Temp storage** | Container `/tmp` ephemeral disk | $0 (included) | Capped at `512 MB` (`MAX_TOTAL_STORAGE_MB`), auto-swept every 5 min and on restart. |
| **Bandwidth** | Egress per photo workflow | Depends on traffic | A 4 MB upload + 8 MB transparent PNG export ≈ 12 MB/session (~12 GB per 1,000 sessions). |

---

## Security & Privacy Summary

- **Anonymous session isolation:** Every visitor calls `POST /session` and sends `X-Session-Token` (stored only in browser `sessionStorage` + memory, never in URLs or query strings). The server stores **only** the SHA-256 hash in metadata JSON and verifies ownership via `hmac.compare_digest` on every read/extract/refine/export/delete.
- **No public upload folders:** Zero `StaticFiles` mounts. Downloads use authenticated `blob:` object URLs in the browser.
- **No image or token logging:** Uvicorn runs with `--no-access-log` in Docker; application code never logs tokens, filenames, client IPs, or image bytes.
- **Hardened HTTP headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and Vercel HSTS.
- **Upload validation:** Magic bytes + full Pillow decode + pixel ceiling + opaque UUID4 hex filenames + path confinement + `DELETE /session` instant wipe button support.

---

## Running Locally on Windows 11 (Git Bash)

Local dev needs **Python 3.11** and **Node.js 22 LTS** (`>=22.12.0` or `^20.19.0`):

```bash
# One-time install
bash scripts/setup-gitbash.sh

# Terminal 1 (backend on http://127.0.0.1:8000)
bash scripts/start-backend.sh

# Terminal 2 (frontend on http://localhost:3000)
bash scripts/start-frontend.sh
```

Health checks: `curl http://127.0.0.1:8000/health` and `curl http://localhost:3000/api/health`.  
Verify any exported PNG's alpha channel, corners, dimensions, and PPI:

```bash
backend/.venv/Scripts/python.exe scripts/verify_png_transparency.py ~/Downloads/naqsh-print-XXXXXXXX.png
```

### Automated Tests (run locally with `backend/.venv` active)
```bash
cd backend && source .venv/Scripts/activate && pytest -v && ruff check app tests && cd ..
npx tsx scripts/verify-phase2.ts
npx tsx scripts/verify-phase3.ts
npx tsx scripts/verify-phase4.ts
npx tsx scripts/verify-phase5.ts
npx tsx scripts/verify-e2e-contracts.ts
npm run lint && npm run build
```

### Troubleshooting (Windows 11 + Git Bash)
- **Missing Python 3.11:** Run `py -0p`; install 64-bit Python 3.11 from python.org with **Add python.exe to PATH** and **py launcher** checked.
- **Missing / old Node.js:** Run `node --version`; install Node.js 22 LTS from nodejs.org.
- **Port conflict:** `netstat -ano | grep ":8000"` then `taskkill //PID <PID> //F` (note Git Bash double slashes).
- **CRLF script error:** Run `sed -i 's/\r$//' scripts/*.sh`.
- **CORS error in production:** Confirm `ALLOWED_ORIGINS` matches your exact `https://` Vercel URL with no trailing slash and no `*`.
