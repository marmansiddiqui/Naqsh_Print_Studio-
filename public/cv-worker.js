/*
 * NAQSH Print Studio — Dedicated Web Worker hosting OpenCV.js off the main thread.
 * Loads /vendor/opencv.js and /cv-engine.js locally from the static dist/ bundle.
 * Zero network uploads, zero AI models, zero server dependencies.
 */
'use strict';

var cvReadyPromise = null;
var cvInstance = null;

function ensureOpenCvLoaded() {
  if (cvInstance) return Promise.resolve(cvInstance);
  if (cvReadyPromise) return cvReadyPromise;

  cvReadyPromise = new Promise(function (resolve, reject) {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.instantiate !== 'function') {
      reject(
        new Error(
          'Your browser does not support WebAssembly, which is required for on-device OpenCV.js image processing.'
        )
      );
      return;
    }

    try {
      importScripts('/vendor/opencv.js', '/cv-engine.js');
    } catch (err) {
      reject(
        new Error(
          'Failed to load OpenCV.js assets in the browser worker: ' +
            (err && err.message ? err.message : String(err))
        )
      );
      return;
    }

    var rawCv = self.cv;
    if (!rawCv) {
      reject(new Error('OpenCV.js did not initialize properly on this device.'));
      return;
    }

    var finalize = function (instance) {
      if (!instance || !self.NaqshCvEngine) {
        reject(new Error('OpenCV.js processing engine failed to initialize.'));
        return;
      }
      cvInstance = instance;
      resolve(instance);
    };

    if (typeof rawCv.then === 'function') {
      rawCv.then(finalize).catch(function (err) {
        reject(
          new Error(
            'OpenCV.js runtime failed to start: ' +
              (err && err.message ? err.message : String(err))
          )
        );
      });
    } else if (rawCv.Mat) {
      finalize(rawCv);
    } else {
      rawCv.onRuntimeInitialized = function () {
        finalize(rawCv);
      };
    }
  }).catch(function (err) {
    cvReadyPromise = null;
    throw err;
  });

  return cvReadyPromise;
}

self.onmessage = function (event) {
  var msg = event.data || {};
  var id = msg.id;
  var type = msg.type;
  var payload = msg.payload || {};

  ensureOpenCvLoaded()
    .then(function (cv) {
      var engine = self.NaqshCvEngine;
      if (type === 'init') {
        self.postMessage({
          id: id,
          ok: true,
          result: {
            version: typeof cv.getBuildInformation === 'function' ? '5.0.0' : '5.x',
            capabilities: engine.detectCapabilities(cv),
          },
        });
        return;
      }

      if (type === 'extract') {
        var extResult = engine.runExtraction(cv, payload);
        self.postMessage(
          { id: id, ok: true, result: extResult },
          [extResult.previewBuffer, extResult.maskBuffer]
        );
        return;
      }

      if (type === 'refine') {
        var refResult = engine.runRefinement(cv, payload);
        self.postMessage(
          { id: id, ok: true, result: refResult },
          [refResult.previewBuffer, refResult.maskBuffer]
        );
        return;
      }

      if (type === 'export') {
        var expResult = engine.runExportLayout(cv, payload);
        self.postMessage(
          { id: id, ok: true, result: expResult },
          [expResult.rgbaBuffer]
        );
        return;
      }

      throw new Error('Unknown OpenCV worker command: ' + String(type));
    })
    .catch(function (err) {
      var message =
        err && typeof err === 'object' && err.message
          ? String(err.message)
          : String(err || 'OpenCV processing failed.');
      // Map cryptic Emscripten numeric exception pointers if thrown by WASM.
      if (/^\d+$/.test(message.trim())) {
        message =
          'OpenCV.js encountered an image-processing error (possibly out of memory or invalid region). Try cropping closer to the artwork.';
      }
      self.postMessage({ id: id, ok: false, error: message });
    });
};
