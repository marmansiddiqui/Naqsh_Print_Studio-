import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const OPENCV_SRC = path.resolve(__dirname, 'node_modules/@techstark/opencv-js/dist/opencv.js');

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Serves OpenCV.js from node_modules in dev and copies it into dist/vendor/opencv.js
      // during `npm run build` so the static bundle stays self-contained with zero CDN calls.
      {
        name: 'serve-and-copy-opencv',
        configureServer(server) {
          server.middlewares.use('/vendor/opencv.js', (_req, res, next) => {
            if (!fs.existsSync(OPENCV_SRC)) {
              next();
              return;
            }
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=3600');
            fs.createReadStream(OPENCV_SRC).pipe(res);
          });
        },
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (fs.existsSync(distDir) && fs.existsSync(OPENCV_SRC)) {
            const vendorDir = path.resolve(distDir, 'vendor');
            fs.mkdirSync(vendorDir, {recursive: true});
            fs.copyFileSync(OPENCV_SRC, path.resolve(vendorDir, 'opencv.js'));
          }
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react', 'konva', 'react-konva'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
