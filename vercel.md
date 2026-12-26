# Publishing NAQSH Print Studio on Vercel

NAQSH Print Studio is a **100% static Vite + React + TypeScript app**. All image processing (OpenCV.js 5.0 WebAssembly, GrabCut, CIELAB masking, perspective correction, and lossless RGBA PNG export with 300 PPI metadata) runs inside the visitor's browser via a Web Worker.

- **No backend server needed**
- **No database needed**
- **No API keys or environment variables needed**
- **No AI APIs or paid services**

---

## Option 1: Publish via GitHub → Vercel Dashboard (Recommended)

### Step 1: Push this project to GitHub
1. Download or export the full project folder.
2. Create a new repository on [github.com/new](https://github.com/new) (public or private).
3. Push all files to the repository's `main` branch:
   ```bash
   git init
   git add .
   git commit -m "Initial static NAQSH Print Studio for Vercel"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```

### Step 2: Import the repository on Vercel
1. Go to [vercel.com/new](https://vercel.com/new) and sign in.
2. Click **Import** next to your GitHub repository.
3. Verify the Build & Output settings (these are also pre-configured automatically by `vercel.json`):
   - **Framework Preset:** `Vite`
   - **Root Directory:** `./` (leave default)
   - **Install Command:** `npm install` *(works cleanly even without a `package-lock.json`)*
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
4. Leave **Environment Variables** completely empty — none are required.
5. Click **Deploy**.

### Step 3: Wait ~1 minute and open your live URL
Vercel builds `dist/` (and automatically copies `node_modules/@techstark/opencv-js/dist/opencv.js` into `dist/vendor/opencv.js`), then gives you a live HTTPS URL like `https://<your-project>.vercel.app`.

Every future `git push` to `main` automatically rebuilds and redeploys your site.

---

## Option 2: Publish via Vercel CLI

If you prefer deploying straight from your terminal:

```bash
npm install
npm run lint
npm run build
npx vercel login
npx vercel --prod
```

Accept the default prompts (framework: Vite, output directory: `dist`).

---

## What `vercel.json` Already Configures for You

- **SPA rewrite** that serves `/index.html` for page routes while explicitly preserving `/assets/*`, `/vendor/*` (`opencv.js`), `/cv-worker.js`, `/cv-engine.js`, `/robots.txt`, and favicons.
- **Fast CDN caching:**
  - `/assets/*` and `/vendor/opencv.js` cached with `public, max-age=31536000, immutable` so repeat visits are instant.
  - `/cv-worker.js` and `/cv-engine.js` cached with `max-age=3600, must-revalidate`.
  - `/index.html` always revalidated (`max-age=0, must-revalidate`).
- **Security headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and `Strict-Transport-Security`.

---

## Post-Deploy Verification Checklist

1. Open your `https://<your-project>.vercel.app` URL on **desktop** and **phone**.
2. Confirm the header shows **On-Device CV** (green) and zero errors appear in the browser DevTools Console.
3. Open DevTools **Network** tab and confirm zero requests go to `localhost`, `127.0.0.1`, `/api`, or any external AI endpoint. All scripts load from your Vercel domain (`/assets/*`, `/cv-worker.js`, `/cv-engine.js`, `/vendor/opencv.js`).
4. Upload a JPG, PNG, or WebP photo (< 25 MB, ≤ 8192 px, ≤ 24 MP) and verify:
   - Invalid files (e.g., a `.txt` renamed to `.jpg`) are rejected cleanly.
   - Color extraction (including white artwork) and GrabCut with FG/BG brushes work.
   - Erase/restore brushes, undo/redo, 4-corner perspective correction, and checkerboard/dark/light previews work.
   - Export downloads a lossless transparent RGBA PNG at exact pixel dimensions with 300 PPI metadata.
5. On a phone (or narrow browser window), verify the canvas is immediately visible and the **Controls** button toggles the settings drawer cleanly.

---

## Troubleshooting

| Issue | Fix |
| --- | --- |
| **`npm ci` fails with missing `package-lock.json`** | `vercel.json` already sets `installCommand` to `npm install`. If you overrode it in the Vercel UI, change it back to `npm install` (or run `npm install` locally and commit `package-lock.json`). |
| **Header shows "CV Error" / OpenCV failed to load** | Verify `/vendor/opencv.js`, `/cv-worker.js`, and `/cv-engine.js` return `200 OK` with `Content-Type: application/javascript` in DevTools Network. Clear cache and hard-refresh. |
| **Node version error during build** | In Vercel Project Settings → General → Node.js Version, select **22.x** (matches `engines.node` in `package.json`). |
| **Slow first load on mobile data** | OpenCV.js WASM (~13 MB raw / compressed over Vercel CDN) downloads once and is cached immutably (`max-age=31536000`). Subsequent visits load instantaneously. |
| **Out-of-memory error on a very large photo** | Photos are capped at 24 MP / 8192 px and exports at 36 MP / 8192 px to protect browser RAM. Crop closer or resize the source image first. |
