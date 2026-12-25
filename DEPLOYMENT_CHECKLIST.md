# NAQSH Print Studio — Render Static Site Deployment Checklist

> **Zero-budget static launch:** NAQSH Print Studio runs 100% inside the visitor's browser using OpenCV.js (WebAssembly), Canvas, and Web Workers. No Python server, backend, database, API key, or paid service is needed.

## Publishing Steps (GitHub → Render Static Site)

1. Push the project repository to **GitHub**.
2. Log in to [dashboard.render.com](https://dashboard.render.com).
3. Click **New +** → **Static Site** *(or choose **Blueprint** to auto-read `/render.yaml`)*.
4. Connect your GitHub repository and configure:
   - **Build Command:** `npm ci && npm run build`
   - **Publish Directory:** `dist`
   - **Environment Variables:** None required.
5. Under **Redirects / Rewrites**, verify the SPA rule (auto-applied when using `render.yaml`):
   - **Source:** `/*`
   - **Destination:** `/index.html`
   - **Action:** `Rewrite`
6. Click **Create Static Site** and wait for the build to complete.

## Post-Deploy Verification Checklist

- [ ] Site opens over HTTPS on **desktop** and **phone** with no console errors.
- [ ] Header shows **On-Device CV** (green) and the right panel lists `OpenCV.js (WASM)`, `GrabCut`, `CIELAB Color`, `Perspective Warp`, `Morphology & Holes`, and `Web Worker` as `OK`.
- [ ] DevTools Network tab shows **zero** requests to `localhost`, `127.0.0.1`, `/api`, or any external AI API — all assets come from your Render domain (`dist/assets/*`, `dist/cv-worker.js`, `dist/cv-engine.js`, `dist/vendor/opencv.js`).
- [ ] Upload a JPG, PNG, or WebP hoodie photo (< 25 MB, ≤ 8192 px, ≤ 24 MP); confirm invalid renamed `.txt` files are rejected cleanly.
- [ ] Test Color extraction (including white ink) and GrabCut with foreground/background strokes.
- [ ] Test Erase/Restore mask brushes, Undo/Redo, 4-corner perspective warp, rotate/flip, tight crop, and transparent checkerboard/dark/light previews.
- [ ] Export a `12 × 16 in @ 300 PPI` RGBA PNG and confirm real transparency and `pHYs` 300 PPI metadata (`scripts/verify_png_transparency.py <downloaded.png>`).
- [ ] Confirm mobile layout shows the canvas immediately and toggles controls via the **Controls** drawer button.
