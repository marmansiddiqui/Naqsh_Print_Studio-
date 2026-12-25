# NAQSH Print Studio — End-to-End Verification Report

**Date:** 2026-12-25  
**Scope:** End-to-end integration pass (`upload → select area → sample colors / FG & BG marks → extract → erase/restore → perspective correction → print settings → download PNG`), request/response contracts, CORS, upload security, temporary cleanup, undo/redo, frontend type check & production build, Python syntax/AST checks, and integration test suite.

> **Environment constraint:** This sandbox runs **Python 3.11.2 stdlib only** (`pip`, `fastapi`, `uvicorn`, `cv2`, `numpy`, `PIL`, `multipart`, `pydantic`, `pytest`, and `httpx` are not installed). Every backend live-execution check that depends on those packages is explicitly marked **Not run** below. No mocked or skipped test is reported as Passed.

---

## Summary of Bugs Found & Fixed During Integration Pass

1. **Stale export detection missed toggles (`src/types/studio.ts`, `src/components/ExportModal.tsx`, `src/App.tsx`):** Added `configSnapshot` on `ExportPreviewAsset` and checked `trimTransparent` and `allowUpscale` in addition to dimensions, unit, PPI, padding, and alignment.
2. **Untrimmed preview stretched inside layout box when `trimTransparent` was enabled (`src/components/ExportModal.tsx`):** Added `resultBbox` prop so the layout preview visually clips to the non-transparent artwork bounds rather than fitting the full untrimmed image into the trimmed placement box.
3. **Empty-mask export button could remain enabled (`src/App.tsx`):** Changed `artworkWidthPx`, `artworkHeightPx`, and `resultBbox` props on `ExportModal` to resolve to `0` / `null` when `refinedPreview.meta.is_empty` or `extractionPreview.meta.confidence === 'empty'`.
4. **Undo/redo interception after returning to selection tools (`src/App.tsx`):** Narrowed `isMaskHistoryActive` so `Ctrl+Z` / `Ctrl+Shift+Z` uses selection history while on `crop` or `polygon` tools, and mask history when using mask brushes or neutral tools (`pan`/`select`) after edits exist.
5. **No-op mask undo/redo/reset marked refinement pending (`src/App.tsx`):** Guarded `handleUndoMask`, `handleRedoMask`, and `handleResetMaskToExtraction` so empty/unchanged stacks do not trigger `hasPendingRefinement`.
6. **Upload deletion left extraction artifacts on disk (`backend/app/storage.py`):** Updated `delete_upload(image_id)` to immediately delete linked extraction/refinement metadata, preview PNGs, and mask PNGs referencing that `image_id` instead of waiting for TTL expiration.

---

## Feature & Check Matrix

| Feature / Check | Status | Method / Reason |
| --- | --- | --- |
| **Frontend TypeScript check (`tsc --noEmit`)** | **Passed** | `lint_applet` exited 0 with zero errors across `src/` and `scripts/`. |
| **Frontend production build (Vite)** | **Passed** | `compile_applet` succeeded (`Build succeeded - the applet is compiled`). |
| **Frontend coordinate mapping & zoom/pan round-trip** | **Passed** | `scripts/verify-phase2.ts`, `verify-phase4.ts`, and `verify-e2e-contracts.ts` passed (`< 1e-9` drift across scales `0.2`–`4.25`). |
| **Frontend upload validation (type, magic bytes, 25 MB limit)** | **Passed** | `scripts/verify-phase2.ts` passed magic-byte and validation checks. |
| **Selection history (crop / polygon undo & redo)** | **Passed** | `scripts/verify-phase2.ts` and `scripts/verify-e2e-contracts.ts` passed. |
| **Mask history (erase / restore undo, redo, reversible reset)** | **Passed** | `scripts/verify-phase4.ts` and `scripts/verify-e2e-contracts.ts` passed (reset keeps prior stack for undo). |
| **Perspective quad validation & tight crop bounds** | **Passed** | `scripts/verify-phase4.ts` passed client-side geometry checks. |
| **Print presets, unit conversion & aspect-preserving placement** | **Passed** | `scripts/verify-phase5.ts` passed (`12 × 16 in @ 300 PPI`, `4500 × 5400 px`, padding, alignment). |
| **Export stale snapshot & empty-mask UI guards** | **Passed** | Verified via `scripts/verify-e2e-contracts.ts` and `tsc --noEmit`. |
| **Vite `/api` proxy rewrite contract** | **Passed** | `scripts/verify-e2e-contracts.ts` verified `/api` strips prefix to match FastAPI root routes. |
| **Zero-AI / no-external-service / no-`window.alert`/`open` check** | **Passed** | Verified via grep and `scripts/verify-e2e-contracts.ts`. |
| **Python syntax compilation (`py_compile`)** | **Passed** | `python3 -m py_compile backend/app/*.py backend/tests/*.py` exited 0. |
| **Frontend ↔ Backend JSON schema AST contract check** | **Passed** | Stdlib `ast` check confirmed all keys sent by `src/lib/api.ts` match `ExtractRequest`, `RefineRequest`, and `ExportRequest` in `backend/app/schemas.py`. |
| **CORS restriction configuration (code audit)** | **Passed** | Verified in `backend/app/config.py` + `main.py` via `scripts/verify-e2e-contracts.ts`: explicit origin allowlist, `*` stripped, `allow_credentials=False`. |
| **No public static directory / `nosniff` / safe filenames (code audit)** | **Passed** | Verified zero `StaticFiles` mounts, `_safe_path` traversal guards, opaque UUID4 hex IDs, `X-Content-Type-Options: nosniff`, and generated `naqsh-print-{export_id[:8]}.png` download filename. |
| **Temp file cleanup & linked extraction deletion (code audit)** | **Passed** | Verified TTL `cleanup_expired()` on uploads/extractions/exports and `delete_upload` calling `_remove_extraction_files(stem)`. |
| **Live CORS preflight runtime enforcement** | **Not run** | Requires `fastapi`/`httpx`/`pytest` (not installed in sandbox). Covered by `test_cors_and_path_traversal_guards` in `backend/tests/test_e2e_integration.py`. |
| **Live upload validation, decoded image limits & path traversal runtime tests** | **Not run** | Requires `fastapi`/`pillow`/`pytest` (not installed in sandbox). Covered by `backend/tests/test_uploads.py` and `test_e2e_integration.py`. |
| **Live Color Lab & GrabCut extraction (`POST /extract`)** | **Not run** | Requires `cv2`/`numpy`/`pillow`/`fastapi`/`pytest` (not installed in sandbox). Covered by `backend/tests/test_extraction.py` and `test_e2e_integration.py`. |
| **Live mask erase/restore, perspective warp, rotate/flip & tight crop (`POST /refine`)** | **Not run** | Requires `cv2`/`numpy`/`pillow`/`fastapi`/`pytest` (not installed in sandbox). Covered by `backend/tests/test_refinement.py` and `test_e2e_integration.py`. |
| **Live lossless RGBA PNG export & `pHYs` 300 PPI metadata (`POST /export` & download)** | **Not run** | Requires `pillow`/`numpy`/`fastapi`/`pytest` (not installed in sandbox). Covered by `backend/tests/test_export.py` and `test_e2e_integration.py`. |
| **Live browser end-to-end click-through against running FastAPI server** | **Not run** | FastAPI backend cannot start in this sandbox because Python third-party packages are unavailable. |
| **Backend unit & E2E integration test suite (`pytest`)** | **Not run** | `pytest` and backend dependencies are not installed in this sandbox. |

---

## How to Run the Remaining Live Backend & E2E Tests Locally

From the project root:

```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
pytest -v
```

To run the full app locally with both frontend and backend connected:

```bash
# Terminal 1 (from backend/ with .venv active)
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

# Terminal 2 (from project root)
npm install
npm run dev
```

Open `http://localhost:3000` (already in the backend's default `ALLOWED_ORIGINS` allowlist). The Vite dev server proxies `/api/*` requests to `http://127.0.0.1:8000`.
