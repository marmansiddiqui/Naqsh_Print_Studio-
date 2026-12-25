import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { stagePointToImagePoint, imagePointToStagePoint } from '../src/lib/coordinates';
import {
  createInitialSelectionHistory,
  pushSelectionHistory,
  undoSelectionHistory,
  redoSelectionHistory,
} from '../src/lib/selectionHistory';
import {
  createInitialMaskHistory,
  pushMaskStroke,
  undoMaskHistory,
  redoMaskHistory,
  resetMaskHistory,
} from '../src/lib/maskHistory';
import { API_BASE_URL, resolveApiAssetUrl } from '../src/lib/api';

const root = process.cwd();

function readText(relPath: string): string {
  return fs.readFileSync(path.join(root, relPath), 'utf8');
}

// 1. Security & architecture static checks across frontend & backend
const backendMain = readText('backend/app/main.py');
const backendConfig = readText('backend/app/config.py');
const backendStorage = readText('backend/app/storage.py');
const viteConfig = readText('vite.config.ts');
const appTsx = readText('src/App.tsx');
const exportModalTsx = readText('src/components/ExportModal.tsx');

const backendSecurity = readText('backend/app/security.py');
const dockerfile = readText('backend/Dockerfile');
const renderYaml = readText('render.yaml');
const vercelJson = readText('vercel.json');
const apiTs = readText('src/lib/api.ts');
const rightInspectorTsx = readText('src/components/RightInspector.tsx');

assert.equal(/StaticFiles/.test(backendMain), false, 'Backend must not mount StaticFiles');
assert.equal(/allow_origins\s*=\s*\[\s*["']\*["']\s*\]/.test(backendMain), false, 'No wildcard CORS');
assert.equal(backendConfig.includes('origin != "*"'), true, 'Config strips wildcard origins');
assert.equal(backendConfig.includes('origin.startswith("https://")'), true, 'Production CORS enforces HTTPS origins');
assert.equal(backendMain.includes('allow_credentials=False'), true, 'Credentials disabled on CORS');
assert.equal(backendMain.includes('X-Content-Type-Options'), true, 'nosniff headers set');
assert.equal(backendMain.includes('naqsh-print-{export_id[:8]}.png'), true, 'Safe generated download filename');
assert.equal(backendMain.includes('Depends(require_session)'), true, 'Protected routes require session');
assert.equal(backendSecurity.includes('hmac.compare_digest'), true, 'Constant-time HMAC verification');
assert.equal(backendSecurity.includes('hashlib.sha256'), true, 'SHA-256 hashed session owner storage');
assert.equal(backendStorage.includes('_safe_path'), true, 'Path traversal guard present');
assert.equal(backendStorage.includes('_owner_matches'), true, 'Owner isolation enforced in storage');
assert.equal(backendStorage.includes('self._remove_extraction_files(stem)'), true, 'delete_upload removes linked extraction artifacts');
assert.equal(apiTs.includes("SESSION_HEADER = 'X-Session-Token'"), true, 'Frontend sends X-Session-Token');
assert.equal(exportModalTsx.includes('href={exportPreview.previewObjectUrl}'), true, 'Export download uses authenticated blob URL');
assert.equal(rightInspectorTsx.includes('refinedPreview.previewObjectUrl'), true, 'Preview download uses authenticated blob URL');
assert.equal(dockerfile.includes('USER appuser'), true, 'Docker runs as non-root user');
assert.equal(dockerfile.includes('--workers 1'), true, 'Docker uses 1 worker for single-instance ephemeral storage');
assert.equal(renderYaml.includes('numInstances: 1'), true, 'Render blueprint configured as single instance');
assert.equal(renderYaml.includes('healthCheckPath: /health'), true, 'Render health check configured');
assert.equal(vercelJson.includes('"outputDirectory": "dist"'), true, 'Vercel outputs dist');
assert.equal(/localhost|127\.0\.0\.1/.test(vercelJson), false, 'No localhost in vercel.json');
assert.equal(/localhost|127\.0\.0\.1/.test(renderYaml), false, 'No localhost in render.yaml');

// Verify Vite proxy strips /api prefix to match FastAPI root routes
assert.equal(viteConfig.includes("'/api'"), true, 'Vite proxy configures /api');
assert.equal(viteConfig.includes("replace(/^\\/api/, '')"), true, 'Vite proxy rewrites /api prefix');

// Verify API URL resolution matches proxy convention
assert.equal(API_BASE_URL, '/api');
assert.equal(resolveApiAssetUrl('/exports/abc/download'), '/api/exports/abc/download');
assert.equal(resolveApiAssetUrl('https://example.com/x.png'), 'https://example.com/x.png');

// Verify zero AI/LLM packages in frontend or backend source
const combinedSource = [backendMain, backendConfig, backendSecurity, backendStorage, appTsx, exportModalTsx, rightInspectorTsx, apiTs].join('\n');
for (const forbidden of ['@google/genai', 'gemini', 'openai', 'anthropic', 'rembg', 'window.alert', 'window.open']) {
  assert.equal(combinedSource.toLowerCase().includes(forbidden.toLowerCase()), false, `Forbidden reference found: ${forbidden}`);
}

// Verify ExportModal stale snapshot check and trimmed preview crop fix
assert.equal(exportModalTsx.includes('exportPreview.configSnapshot'), true, 'ExportModal compares configSnapshot');
assert.equal(exportModalTsx.includes('exportPreview.configSnapshot.trimTransparent === config.trimTransparent'), true, 'trimTransparent checked for staleness');
assert.equal(exportModalTsx.includes('exportPreview.configSnapshot.allowUpscale === config.allowUpscale'), true, 'allowUpscale checked for staleness');
assert.equal(appTsx.includes('configSnapshot: { ...exportConfig }'), true, 'App saves configSnapshot on export');
assert.equal(appTsx.includes('resultBbox='), true, 'App passes resultBbox to ExportModal');

// 2. Coordinate round-trip across zoom/pan viewports
const viewports = [
  { scale: 0.25, x: 40, y: 24 },
  { scale: 1, x: 0, y: 0 },
  { scale: 4.25, x: -312.5, y: 148.75 },
  { scale: 0.2, x: 520, y: -90 },
];
const testPoints = [
  { x: 0, y: 0 },
  { x: 1999.5, y: 1499.25 },
  { x: 3999, y: 2999 },
];
for (const vp of viewports) {
  for (const pt of testPoints) {
    const screen = imagePointToStagePoint(pt, { x: vp.x, y: vp.y }, vp.scale);
    const roundTrip = stagePointToImagePoint(screen, { x: vp.x, y: vp.y }, vp.scale);
    assert.ok(Math.abs(roundTrip.x - pt.x) < 1e-9, `X drift at scale ${vp.scale}`);
    assert.ok(Math.abs(roundTrip.y - pt.y) < 1e-9, `Y drift at scale ${vp.scale}`);
  }
}

// 3. Selection undo/redo & Mask undo/redo/reset state machine
let selHist = createInitialSelectionHistory();
assert.equal(selHist.present.cropRect, null);
selHist = pushSelectionHistory(selHist, {
  cropRect: { x: 10, y: 20, width: 100, height: 150 },
  polygon: null,
});
selHist = pushSelectionHistory(selHist, {
  cropRect: { x: 10, y: 20, width: 100, height: 150 },
  polygon: {
    points: [
      { x: 10, y: 10 },
      { x: 90, y: 10 },
      { x: 50, y: 90 },
    ],
    closed: true,
  },
});
assert.equal(selHist.past.length, 2);
selHist = undoSelectionHistory(selHist);
assert.equal(selHist.present.polygon, null);
assert.ok(selHist.present.cropRect !== null);
selHist = redoSelectionHistory(selHist);
assert.equal(selHist.present.polygon?.closed, true);

let maskHist = createInitialMaskHistory();
maskHist = pushMaskStroke(maskHist, {
  id: 'm1',
  mode: 'erase',
  radius: 18,
  points: [{ x: 20, y: 20 }],
});
maskHist = pushMaskStroke(maskHist, {
  id: 'm2',
  mode: 'restore',
  radius: 12,
  points: [{ x: 30, y: 30 }],
});
assert.equal(maskHist.present.length, 2);
maskHist = undoMaskHistory(maskHist);
assert.equal(maskHist.present.length, 1);
maskHist = redoMaskHistory(maskHist);
assert.equal(maskHist.present.length, 2);
maskHist = resetMaskHistory(maskHist);
assert.equal(maskHist.present.length, 0);
assert.equal(maskHist.past.length, 3);
maskHist = undoMaskHistory(maskHist);
assert.equal(maskHist.present.length, 2);

console.log('verify-e2e-contracts: all security, contract, coordinate, and undo/redo checks passed.');
