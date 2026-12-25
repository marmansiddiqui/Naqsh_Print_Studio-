# NAQSH Print Studio

Extract visible artwork from customer hoodie photos and export **lossless transparent RGBA PNGs** with embedded PPI metadata — **100% inside your browser** using **OpenCV.js (WebAssembly)**, **Canvas**, and **Web Workers**.

- **Zero backend / zero server / zero database**
- **Zero AI models, Gemini API, LLM, or API keys**
- **Zero paid services** — deploys free on **Render Static Site**
- **Private by design** — photos never leave the visitor's browser memory

---

## Features

1. **Upload & Region Selection:** JPG, PNG, and WebP (magic-byte validated, up to 25 MB / 8192 px / 24 MP browser-safe limit), zoom/pan, rectangular crop, and polygon selection.
2. **Classical OpenCV.js Extraction (off the main thread in a Web Worker):**
   - **Color extraction:** Sample multiple foreground colors (including white ink) with adjustable CIELAB tolerance, plus optional background color exclusion.
   - **GrabCut:** Real `cv.grabCut` (verified available in `@techstark/opencv-js` 5.0.0) initialized from rectangle, polygon, or foreground/background brush strokes.
   - Optional morphological cleanup, hole fill (off by default to keep intentional holes), small-component removal (off by default to preserve small lettering/dots), and edge feathering.
3. **Non-Destructive Editing & Previews:** Erase/restore mask brushes, undo/redo, reset to extraction, 4-corner perspective warp (`getPerspectiveTransform` + `warpPerspective`), rotate/flip, tight crop, and checkerboard/dark/light/split-compare previews.
4. **Print-Ready RGBA PNG Export:** Inches, cm, or px with default 300 PPI, aspect-ratio lock, `12 × 16 in @ 300 PPI` and `4500 × 5400 px` presets, transparent padding, alignment, honest low-resolution interpolation warnings, and pure TypeScript lossless RGBA PNG encoding with embedded **`pHYs` PPI metadata**.
5. **Responsive Dark NAQSH UI:** Charcoal and subtle pink interface with a collapsible mobile Controls drawer below `1024 px`.

---

## Exact GitHub → Render Static Site Publishing Steps

1. **Push this repository to GitHub.**
   Confirm no private keys or `.env` files are committed (none are needed).
2. **Create a Render Static Site:**
   - Go to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Static Site** (or **Blueprint** using `/render.yaml`).
   - Connect your GitHub repository.
   - Enter these exact settings:
     - **Build Command:** `npm ci && npm run build`
     - **Publish Directory:** `dist`
     - **Environment Variables:** *(none required!)*
3. **Add SPA Rewrite Rule** *(automatic if using `render.yaml`)*:
   - In Render → **Redirects/Rewrites**, add:
     - **Source:** `/*`
     - **Destination:** `/index.html`
     - **Action:** `Rewrite`
4. **Click Deploy.**
   Vite automatically copies `node_modules/@techstark/opencv-js/dist/opencv.js` into `dist/vendor/opencv.js` during `npm run build` — no external CDN, no backend URL, and no CORS setup required.

---

## Local Development

```bash
npm ci
npm run dev
```

Production build check:

```bash
npm run lint
npm run build
```

Automated browser-CV engine & PNG verification:

```bash
npx tsx scripts/verify-browser-cv-engine.ts
npx tsx scripts/verify-phase2.ts
npx tsx scripts/verify-phase4.ts
npx tsx scripts/verify-phase5.ts
```

## Limitations & Browser Notes

- Classical computer vision cannot invent missing/occluded artwork or completely flatten severe fabric folds.
- Upscaling uses OpenCV Lanczos4 interpolation and warns when source resolution is too low — it never claims to add real missing detail.
- Very large images (> 24 MP or > 8192 px) and huge exports (> 36 MP or > 8192 px) are blocked to keep mobile and desktop browser memory safe.
- Requires a modern browser supporting **Web Workers** and **WebAssembly** (Chrome, Edge, Firefox, Safari).
