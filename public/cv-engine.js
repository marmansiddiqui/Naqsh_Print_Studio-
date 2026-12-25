/*
 * NAQSH Print Studio — Classical OpenCV.js image processing engine.
 * Shared between public/cv-worker.js (browser Web Worker) and Node.js tests.
 * No AI models, no network requests, no external services.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.NaqshCvEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CM_PER_INCH = 2.54;
  var MAX_GRABCUT_PIXELS = 2000000;
  var DEFAULT_MAX_EXPORT_DIM = 8192;
  var DEFAULT_MAX_EXPORT_PIXELS = 36000000;

  function safeDelete(obj) {
    if (obj && typeof obj.delete === 'function') {
      try {
        obj.delete();
      } catch (_err) {
        // Ignore already-deleted Emscripten handles.
      }
    }
  }

  function detectCapabilities(cv) {
    var has = function (name) {
      return Boolean(cv && cv[name] !== undefined);
    };
    return {
      ready: has('Mat') && has('cvtColor'),
      grabCut:
        has('grabCut') &&
        has('GC_INIT_WITH_RECT') &&
        has('GC_INIT_WITH_MASK') &&
        has('GC_BGD') &&
        has('GC_FGD') &&
        has('GC_PR_BGD') &&
        has('GC_PR_FGD'),
      labColor: has('COLOR_RGB2Lab') && has('COLOR_RGBA2RGB'),
      morphology: has('morphologyEx') && has('getStructuringElement') && has('MORPH_OPEN') && has('MORPH_CLOSE'),
      connectedComponents: has('connectedComponentsWithStats') && has('CC_STAT_AREA'),
      contours: has('findContours') && has('drawContours') && has('RETR_CCOMP') && has('CHAIN_APPROX_SIMPLE'),
      feathering: has('GaussianBlur'),
      perspective: has('getPerspectiveTransform') && has('warpPerspective'),
      resize: has('resize') && has('INTER_AREA') && has('INTER_LANCZOS4'),
      transform: has('rotate') && has('flip'),
    };
  }

  function clampInt(value, minVal, maxVal) {
    var n = Math.round(Number(value) || 0);
    if (n < minVal) return minVal;
    if (n > maxVal) return maxVal;
    return n;
  }

  function clampFloat(value, minVal, maxVal) {
    var n = Number(value);
    if (!Number.isFinite(n)) return minVal;
    if (n < minVal) return minVal;
    if (n > maxVal) return maxVal;
    return n;
  }

  function rgbToOpenCvLab(cv, r, g, b) {
    var px = cv.matFromArray(1, 1, cv.CV_8UC3, [
      clampInt(r, 0, 255),
      clampInt(g, 0, 255),
      clampInt(b, 0, 255),
    ]);
    var lab = new cv.Mat();
    try {
      cv.cvtColor(px, lab, cv.COLOR_RGB2Lab);
      return [lab.data[0], lab.data[1], lab.data[2]];
    } finally {
      safeDelete(px);
      safeDelete(lab);
    }
  }

  function buildRegionMask(cv, width, height, region) {
    var mask = new cv.Mat(height, width, cv.CV_8UC1, new cv.Scalar(0));
    var crop = region && region.crop_rect ? region.crop_rect : null;
    var polygon = region && Array.isArray(region.polygon) && region.polygon.length >= 3 ? region.polygon : null;

    var rx1 = 0;
    var ry1 = 0;
    var rx2 = width;
    var ry2 = height;

    if (crop) {
      rx1 = clampInt(crop.x, 0, width - 1);
      ry1 = clampInt(crop.y, 0, height - 1);
      rx2 = clampInt(crop.x + crop.width, rx1 + 1, width);
      ry2 = clampInt(crop.y + crop.height, ry1 + 1, height);
    }

    if (polygon) {
      var polyMask = new cv.Mat(height, width, cv.CV_8UC1, new cv.Scalar(0));
      var flat = [];
      for (var i = 0; i < polygon.length; i++) {
        flat.push(clampInt(polygon[i].x, 0, width - 1));
        flat.push(clampInt(polygon[i].y, 0, height - 1));
      }
      var pts = cv.matFromArray(polygon.length, 1, cv.CV_32SC2, flat);
      var ptsVec = new cv.MatVector();
      try {
        ptsVec.push_back(pts);
        cv.fillPoly(polyMask, ptsVec, new cv.Scalar(255));
        if (crop) {
          var cropMask = new cv.Mat(height, width, cv.CV_8UC1, new cv.Scalar(0));
          try {
            cv.rectangle(
              cropMask,
              new cv.Point(rx1, ry1),
              new cv.Point(rx2 - 1, ry2 - 1),
              new cv.Scalar(255),
              -1
            );
            cv.bitwise_and(polyMask, cropMask, mask);
          } finally {
            safeDelete(cropMask);
          }
        } else {
          polyMask.copyTo(mask);
        }
      } finally {
        safeDelete(pts);
        safeDelete(ptsVec);
        safeDelete(polyMask);
      }
    } else {
      cv.rectangle(
        mask,
        new cv.Point(rx1, ry1),
        new cv.Point(rx2 - 1, ry2 - 1),
        new cv.Scalar(255),
        -1
      );
    }

    // Recompute tight bounding box of the active mask
    var regionPixels = 0;
    var minX = width;
    var minY = height;
    var maxX = -1;
    var maxY = -1;
    var data = mask.data;
    for (var y = 0; y < height; y++) {
      var rowOff = y * width;
      for (var x = 0; x < width; x++) {
        if (data[rowOff + x] > 0) {
          regionPixels++;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (regionPixels === 0 || maxX < minX || maxY < minY) {
      safeDelete(mask);
      throw new Error('Selected region is empty. Draw a larger crop rectangle or closed polygon.');
    }

    return {
      mask: mask,
      regionPixels: regionPixels,
      bbox: {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      },
    };
  }

  function paintStrokeList(cv, mat, strokes, colorResolver, scaleX, scaleY) {
    if (!Array.isArray(strokes)) return;
    for (var i = 0; i < strokes.length; i++) {
      var stroke = strokes[i];
      if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) continue;
      var scalar = colorResolver(stroke);
      if (!scalar) continue;
      var r = Math.max(1, Math.round((Number(stroke.radius) || 10) * ((scaleX + scaleY) / 2)));
      var thickness = Math.max(1, r * 2);

      if (stroke.points.length === 1) {
        var px = Math.round(stroke.points[0].x * scaleX);
        var py = Math.round(stroke.points[0].y * scaleY);
        cv.circle(mat, new cv.Point(px, py), r, scalar, -1);
      } else {
        for (var j = 1; j < stroke.points.length; j++) {
          var p0 = stroke.points[j - 1];
          var p1 = stroke.points[j];
          cv.line(
            mat,
            new cv.Point(Math.round(p0.x * scaleX), Math.round(p0.y * scaleY)),
            new cv.Point(Math.round(p1.x * scaleX), Math.round(p1.y * scaleY)),
            scalar,
            thickness,
            cv.LINE_8
          );
        }
      }
    }
  }

  function computeMaskStats(maskData, width, height) {
    var fgPixels = 0;
    var minX = width;
    var minY = height;
    var maxX = -1;
    var maxY = -1;
    for (var y = 0; y < height; y++) {
      var rowOff = y * width;
      for (var x = 0; x < width; x++) {
        if (maskData[rowOff + x] > 0) {
          fgPixels++;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    return {
      foregroundPixels: fgPixels,
      bbox:
        fgPixels > 0 && maxX >= minX && maxY >= minY
          ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
          : null,
    };
  }

  function countComponentsAndRemoveSmall(cv, binMask, minComponentArea) {
    var labels = new cv.Mat();
    var stats = new cv.Mat();
    var centroids = new cv.Mat();
    try {
      var numLabels = cv.connectedComponentsWithStats(binMask, labels, stats, centroids, 8, cv.CV_32S);
      var areaCol = cv.CC_STAT_AREA !== undefined ? cv.CC_STAT_AREA : 4;
      var keep = new Uint8Array(numLabels);
      var keptCount = 0;
      for (var lbl = 1; lbl < numLabels; lbl++) {
        var area = stats.intPtr(lbl, areaCol)[0];
        if (minComponentArea <= 0 || area >= minComponentArea) {
          keep[lbl] = 1;
          keptCount++;
        }
      }
      if (minComponentArea > 0) {
        var labelData = labels.data32S;
        var outData = binMask.data;
        for (var i = 0; i < outData.length; i++) {
          if (!keep[labelData[i]]) outData[i] = 0;
        }
      }
      return keptCount;
    } finally {
      safeDelete(labels);
      safeDelete(stats);
      safeDelete(centroids);
    }
  }

  function fillSmallHoles(cv, binMask, maxHoleArea) {
    if (!maxHoleArea || maxHoleArea <= 0) return;
    var contours = new cv.MatVector();
    var hierarchy = new cv.Mat();
    try {
      cv.findContours(binMask, contours, hierarchy, cv.RETR_CCOMP, cv.CHAIN_APPROX_SIMPLE);
      if (hierarchy.rows === 0 || hierarchy.cols === 0) return;
      var hData = hierarchy.data32S;
      var count = contours.size();
      for (var idx = 0; idx < count; idx++) {
        var parentIdx = hData[idx * 4 + 3];
        if (parentIdx >= 0) {
          var contour = contours.get(idx);
          try {
            var area = cv.contourArea(contour);
            if (area > 0 && area <= maxHoleArea) {
              cv.drawContours(binMask, contours, idx, new cv.Scalar(255), -1);
            }
          } finally {
            safeDelete(contour);
          }
        }
      }
    } finally {
      safeDelete(contours);
      safeDelete(hierarchy);
    }
  }

  function applyMorphology(cv, binMask, operation, kernelSize) {
    if (!operation || operation === 'none') return;
    var k = clampInt(kernelSize, 3, 15);
    if (k % 2 === 0) k += 1;
    var opCode = operation === 'open' ? cv.MORPH_OPEN : cv.MORPH_CLOSE;
    var kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k));
    var dst = new cv.Mat();
    try {
      cv.morphologyEx(binMask, dst, opCode, kernel);
      dst.copyTo(binMask);
    } finally {
      safeDelete(kernel);
      safeDelete(dst);
    }
  }

  function applyFeathering(cv, maskMat, featherRadius) {
    var r = clampFloat(featherRadius, 0, 20);
    if (r <= 0.1) return maskMat;
    var k = Math.max(3, Math.round(r * 2) * 2 + 1);
    var blurred = new cv.Mat();
    try {
      cv.GaussianBlur(
        maskMat,
        blurred,
        new cv.Size(k, k),
        r,
        r,
        cv.BORDER_REPLICATE
      );
      blurred.copyTo(maskMat);
      return maskMat;
    } finally {
      safeDelete(blurred);
    }
  }

  function runExtraction(cv, payload) {
    var width = payload.width;
    var height = payload.height;
    var rgbaBytes = new Uint8Array(payload.rgbaBuffer);
    if (rgbaBytes.length !== width * height * 4) {
      throw new Error('Invalid image buffer dimensions for extraction.');
    }

    var mode = payload.mode === 'grabcut' ? 'grabcut' : 'color';
    var settings = payload.settings || {};
    var caps = detectCapabilities(cv);
    var warnings = [];

    if (mode === 'grabcut' && !caps.grabCut) {
      throw new Error(
        'GrabCut is not supported by this OpenCV.js build. Switch to Color extraction mode.'
      );
    }

    var srcRgba = null;
    var srcRgb = null;
    var regionInfo = null;
    var alphaMask = null;

    try {
      srcRgba = cv.matFromArray(height, width, cv.CV_8UC4, rgbaBytes);
      srcRgb = new cv.Mat();
      cv.cvtColor(srcRgba, srcRgb, cv.COLOR_RGBA2RGB);

      regionInfo = buildRegionMask(cv, width, height, payload.region);
      var regionMask = regionInfo.mask;
      var regionData = regionMask.data;
      alphaMask = new cv.Mat(height, width, cv.CV_8UC1, new cv.Scalar(0));
      var alphaData = alphaMask.data;

      if (mode === 'color') {
        var fgColors = Array.isArray(settings.foreground_colors) ? settings.foreground_colors : [];
        if (fgColors.length === 0) {
          throw new Error(
            'Sample at least one foreground artwork color before running Color extraction.'
          );
        }
        var bgColors = Array.isArray(settings.background_colors) ? settings.background_colors : [];
        var fgTol = clampFloat(settings.foreground_tolerance, 1, 150);
        var bgTol = clampFloat(settings.background_tolerance, 1, 150);
        // Scale Lab delta-E distance cleanly to match OpenCV 8-bit Lab channel space.
        var fgTolSq = Math.pow(fgTol * 2.55, 2);
        var bgTolSq = Math.pow(bgTol * 2.55, 2);

        var fgLabs = fgColors.map(function (c) {
          return rgbToOpenCvLab(cv, c.r, c.g, c.b);
        });
        var bgLabs = bgColors.map(function (c) {
          return rgbToOpenCvLab(cv, c.r, c.g, c.b);
        });

        var labMat = new cv.Mat();
        try {
          cv.cvtColor(srcRgb, labMat, cv.COLOR_RGB2Lab);
          var labData = labMat.data;
          var totalPx = width * height;
          for (var p = 0; p < totalPx; p++) {
            if (regionData[p] === 0) continue;
            var off = p * 3;
            var L = labData[off];
            var a = labData[off + 1];
            var b = labData[off + 2];

            var matchFg = false;
            for (var fi = 0; fi < fgLabs.length; fi++) {
              var dl = L - fgLabs[fi][0];
              var da = a - fgLabs[fi][1];
              var db = b - fgLabs[fi][2];
              if (dl * dl + da * da + db * db <= fgTolSq) {
                matchFg = true;
                break;
              }
            }
            if (!matchFg) continue;

            var excluded = false;
            for (var bi = 0; bi < bgLabs.length; bi++) {
              var bdl = L - bgLabs[bi][0];
              var bda = a - bgLabs[bi][1];
              var bdb = b - bgLabs[bi][2];
              if (bdl * bdl + bda * bda + bdb * bdb <= bgTolSq) {
                excluded = true;
                break;
              }
            }
            if (!excluded) {
              alphaData[p] = 255;
            }
          }
        } finally {
          safeDelete(labMat);
        }
      } else {
        // Real OpenCV.js GrabCut with optional polygon + FG/BG brush constraints
        var iters = clampInt(settings.grabcut_iterations, 1, 10);
        var strokes = Array.isArray(settings.strokes) ? settings.strokes : [];
        var hasPolygon =
          payload.region &&
          Array.isArray(payload.region.polygon) &&
          payload.region.polygon.length >= 3;
        var hasStrokes = strokes.length > 0;

        var bbox = regionInfo.bbox;
        // Crop working buffer to a small margin around the selected region for speed and low RAM
        var pad = Math.min(24, Math.max(8, Math.round(Math.max(bbox.width, bbox.height) * 0.04)));
        var wx1 = Math.max(0, bbox.x - pad);
        var wy1 = Math.max(0, bbox.y - pad);
        var wx2 = Math.min(width, bbox.x + bbox.width + pad);
        var wy2 = Math.min(height, bbox.y + bbox.height + pad);
        var workW = wx2 - wx1;
        var workH = wy2 - wy1;
        if (workW < 4 || workH < 4) {
          throw new Error('Selected region is too small for GrabCut. Expand the selection.');
        }

        var scale = 1;
        if (workW * workH > MAX_GRABCUT_PIXELS) {
          scale = Math.sqrt(MAX_GRABCUT_PIXELS / (workW * workH));
          warnings.push(
            'Large region was temporarily downscaled for browser GrabCut speed; original full-resolution RGB pixels are preserved in the output.'
          );
        }
        var procW = Math.max(8, Math.round(workW * scale));
        var procH = Math.max(8, Math.round(workH * scale));
        var sx = procW / workW;
        var sy = procH / workH;

        var workRect = new cv.Rect(wx1, wy1, workW, workH);
        var roiRgb = srcRgb.roi(workRect);
        var roiRegion = regionMask.roi(workRect);
        var procRgb = new cv.Mat();
        var procRegion = new cv.Mat();
        var gcMask = new cv.Mat(procH, procW, cv.CV_8UC1, new cv.Scalar(cv.GC_BGD));
        var bgdModel = new cv.Mat();
        var fgdModel = new cv.Mat();
        var procBinary = new cv.Mat(procH, procW, cv.CV_8UC1, new cv.Scalar(0));
        var fullBinaryRoi = new cv.Mat();

        try {
          if (scale < 1) {
            cv.resize(roiRgb, procRgb, new cv.Size(procW, procH), 0, 0, cv.INTER_AREA);
            cv.resize(roiRegion, procRegion, new cv.Size(procW, procH), 0, 0, cv.INTER_NEAREST);
          } else {
            roiRgb.copyTo(procRgb);
            roiRegion.copyTo(procRegion);
          }

          var initMode = hasPolygon || hasStrokes ? cv.GC_INIT_WITH_MASK : cv.GC_INIT_WITH_RECT;
          if (initMode === cv.GC_INIT_WITH_MASK) {
            var gcData = gcMask.data;
            var prData = procRegion.data;
            for (var gp = 0; gp < gcData.length; gp++) {
              gcData[gp] = prData[gp] > 0 ? cv.GC_PR_FGD : cv.GC_BGD;
            }
            if (hasStrokes) {
              var localStrokes = strokes.map(function (st) {
                return {
                  label: st.label,
                  radius: st.radius,
                  points: (st.points || []).map(function (pt) {
                    return { x: pt.x - wx1, y: pt.y - wy1 };
                  }),
                };
              });
              paintStrokeList(
                cv,
                gcMask,
                localStrokes,
                function (st) {
                  if (st.label === 'fg') return new cv.Scalar(cv.GC_FGD);
                  if (st.label === 'bg') return new cv.Scalar(cv.GC_BGD);
                  return null;
                },
                sx,
                sy
              );
            }

            // Guard: GrabCut requires both foreground and background seeds in mask mode.
            var hasFgSeed = false;
            var hasBgSeed = false;
            for (var check = 0; check < gcData.length; check++) {
              var v = gcData[check];
              if (v === cv.GC_FGD || v === cv.GC_PR_FGD) hasFgSeed = true;
              if (v === cv.GC_BGD || v === cv.GC_PR_BGD) hasBgSeed = true;
              if (hasFgSeed && hasBgSeed) break;
            }
            if (!hasFgSeed) {
              throw new Error(
                'GrabCut has no foreground area to keep. Paint a foreground brush stroke or expand the selection.'
              );
            }
            if (!hasBgSeed) {
              // Seed outer 1px border as probable background so whole-image selections still work.
              for (var bx = 0; bx < procW; bx++) {
                gcData[bx] = cv.GC_PR_BGD;
                gcData[(procH - 1) * procW + bx] = cv.GC_PR_BGD;
              }
              for (var by = 0; by < procH; by++) {
                gcData[by * procW] = cv.GC_PR_BGD;
                gcData[by * procW + (procW - 1)] = cv.GC_PR_BGD;
              }
            }

            cv.grabCut(
              procRgb,
              gcMask,
              new cv.Rect(0, 0, procW, procH),
              bgdModel,
              fgdModel,
              iters,
              cv.GC_INIT_WITH_MASK
            );
          } else {
            var rx = clampInt((bbox.x - wx1) * sx, 1, Math.max(1, procW - 3));
            var ry = clampInt((bbox.y - wy1) * sy, 1, Math.max(1, procH - 3));
            var rw = clampInt(bbox.width * sx, 2, procW - rx - 1);
            var rh = clampInt(bbox.height * sy, 2, procH - ry - 1);
            cv.grabCut(
              procRgb,
              gcMask,
              new cv.Rect(rx, ry, rw, rh),
              bgdModel,
              fgdModel,
              iters,
              cv.GC_INIT_WITH_RECT
            );
          }

          var resData = gcMask.data;
          var binData = procBinary.data;
          for (var rp = 0; rp < binData.length; rp++) {
            var labelVal = resData[rp];
            binData[rp] =
              labelVal === cv.GC_FGD || labelVal === cv.GC_PR_FGD ? 255 : 0;
          }

          if (scale < 1) {
            cv.resize(procBinary, fullBinaryRoi, new cv.Size(workW, workH), 0, 0, cv.INTER_LINEAR);
            var fbrData = fullBinaryRoi.data;
            for (var kp = 0; kp < fbrData.length; kp++) {
              fbrData[kp] = fbrData[kp] >= 128 ? 255 : 0;
            }
          } else {
            procBinary.copyTo(fullBinaryRoi);
          }

          // Write GrabCut result back onto full-resolution alpha mask, clipped to selected region.
          var fullData = fullBinaryRoi.data;
          for (var yy = 0; yy < workH; yy++) {
            var srcOff = yy * workW;
            var dstOff = (wy1 + yy) * width + wx1;
            for (var xx = 0; xx < workW; xx++) {
              if (regionData[dstOff + xx] > 0 && fullData[srcOff + xx] > 0) {
                alphaData[dstOff + xx] = 255;
              }
            }
          }
        } finally {
          safeDelete(roiRgb);
          safeDelete(roiRegion);
          safeDelete(procRgb);
          safeDelete(procRegion);
          safeDelete(gcMask);
          safeDelete(bgdModel);
          safeDelete(fgdModel);
          safeDelete(procBinary);
          safeDelete(fullBinaryRoi);
        }
      }

      // Optional morphological cleanup (off by default)
      if (caps.morphology && settings.morph_operation && settings.morph_operation !== 'none') {
        applyMorphology(cv, alphaMask, settings.morph_operation, settings.morph_kernel_size || 3);
      }

      // Optional hole fill (off by default to preserve intentional inner holes)
      var fillHolesMax = clampInt(settings.fill_holes_max_area, 0, 1000000);
      if (caps.contours && fillHolesMax > 0) {
        fillSmallHoles(cv, alphaMask, fillHolesMax);
      }

      // Component count & optional small-component removal (off by default)
      var minArea = clampInt(settings.min_component_area, 0, 1000000);
      var componentCount = 0;
      if (caps.connectedComponents) {
        componentCount = countComponentsAndRemoveSmall(cv, alphaMask, minArea);
      }

      // Keep final mask strictly clipped to selected region
      cv.bitwise_and(alphaMask, regionMask, alphaMask);

      var binaryStats = computeMaskStats(alphaMask.data, width, height);

      // Optional Gaussian edge feathering
      if (caps.feathering && Number(settings.feather_radius) > 0) {
        applyFeathering(cv, alphaMask, settings.feather_radius);
        cv.bitwise_and(alphaMask, regionMask, alphaMask);
      }

      var finalAlpha = alphaMask.data;
      var previewRgba = new Uint8ClampedArray(width * height * 4);
      var maskGray = new Uint8Array(width * height);
      for (var i = 0; i < width * height; i++) {
        var aVal = finalAlpha[i];
        maskGray[i] = aVal;
        var o = i * 4;
        if (aVal > 0) {
          previewRgba[o] = rgbaBytes[o];
          previewRgba[o + 1] = rgbaBytes[o + 1];
          previewRgba[o + 2] = rgbaBytes[o + 2];
          previewRgba[o + 3] = aVal;
        }
      }

      var fgPixels = binaryStats.foregroundPixels;
      var ratio = regionInfo.regionPixels > 0 ? fgPixels / regionInfo.regionPixels : 0;
      var confidence = 'high';
      if (fgPixels === 0) {
        confidence = 'empty';
        warnings.push(
          mode === 'color'
            ? 'No artwork pixels matched your sampled colors. Increase tolerance, sample additional colors, or check background exclusions.'
            : 'GrabCut returned an empty mask. Add foreground and background brush strokes inside the selection and rerun.'
        );
      } else if (ratio > 0.94) {
        confidence = 'uncertain';
        warnings.push(
          'Over 94% of the selected region was kept. Check that hoodie fabric background was not included, lower tolerance, or add background exclusions/strokes.'
        );
      } else if (ratio < 0.015) {
        confidence = 'uncertain';
        warnings.push(
          'Very little foreground was extracted (< 1.5% of the region). Check your color samples, tolerance, or brush strokes.'
        );
      }

      return {
        width: width,
        height: height,
        confidence: confidence,
        warnings: warnings,
        stats: {
          foreground_pixels: fgPixels,
          region_pixels: regionInfo.regionPixels,
          foreground_ratio: Math.round(ratio * 10000) / 10000,
          component_count: componentCount,
          result_bbox: binaryStats.bbox,
        },
        previewBuffer: previewRgba.buffer,
        maskBuffer: maskGray.buffer,
      };
    } finally {
      safeDelete(srcRgba);
      safeDelete(srcRgb);
      if (regionInfo) safeDelete(regionInfo.mask);
      safeDelete(alphaMask);
    }
  }

  function orderAndValidateQuad(corners, width, height) {
    if (!Array.isArray(corners) || corners.length !== 4) {
      throw new Error('Perspective correction requires exactly 4 corner points.');
    }
    var pts = corners.map(function (c) {
      return {
        x: clampFloat(c.x, 0, width - 1),
        y: clampFloat(c.y, 0, height - 1),
      };
    });
    // Cross-product convexity check (rejects collapsed or bowtie quads).
    var sign = 0;
    var areaTwice = 0;
    for (var i = 0; i < 4; i++) {
      var a = pts[i];
      var b = pts[(i + 1) % 4];
      var c = pts[(i + 2) % 4];
      var cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 1e-3) {
        throw new Error('Perspective corners are collinear. Adjust the four handles into a clear quadrilateral.');
      }
      var s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) {
        throw new Error('Perspective handles cross each other (bowtie shape). Reorder corners into a convex quad.');
      }
      areaTwice += a.x * b.y - b.x * a.y;
    }
    if (Math.abs(areaTwice) * 0.5 < 100) {
      throw new Error('Perspective selection area is too small. Drag the corner handles further apart.');
    }
    return pts;
  }

  function runRefinement(cv, payload) {
    var origW = payload.width;
    var origH = payload.height;
    var rgbaBytes = new Uint8Array(payload.rgbaBuffer);
    var baseMaskBytes = new Uint8Array(payload.baseMaskBuffer);
    var maxOutputDim = payload.maxOutputDim || DEFAULT_MAX_EXPORT_DIM;
    var warnings = [];

    if (rgbaBytes.length !== origW * origH * 4 || baseMaskBytes.length !== origW * origH) {
      throw new Error('Invalid image or mask dimensions for refinement.');
    }

    var rgbMat = null;
    var maskMat = null;
    var outRgb = null;
    var outMask = null;

    try {
      var srcRgba = cv.matFromArray(origH, origW, cv.CV_8UC4, rgbaBytes);
      rgbMat = new cv.Mat();
      try {
        cv.cvtColor(srcRgba, rgbMat, cv.COLOR_RGBA2RGB);
      } finally {
        safeDelete(srcRgba);
      }
      maskMat = cv.matFromArray(origH, origW, cv.CV_8UC1, baseMaskBytes);

      // 1. Apply non-destructive erase/restore mask edits at full resolution
      var maskEdits = Array.isArray(payload.mask_edits) ? payload.mask_edits : [];
      if (maskEdits.length > 0) {
        paintStrokeList(
          cv,
          maskMat,
          maskEdits,
          function (st) {
            if (st.mode === 'restore') return new cv.Scalar(255);
            if (st.mode === 'erase') return new cv.Scalar(0);
            return null;
          },
          1,
          1
        );
      }

      // 2. Optional 4-corner perspective warp (getPerspectiveTransform + warpPerspective)
      var perspective = payload.perspective || {};
      if (perspective.enabled && Array.isArray(perspective.corners)) {
        var quad = orderAndValidateQuad(perspective.corners, origW, origH);
        var topW = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
        var botW = Math.hypot(quad[2].x - quad[3].x, quad[2].y - quad[3].y);
        var leftH = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
        var rightH = Math.hypot(quad[2].x - quad[1].x, quad[2].y - quad[1].y);
        var dstW = Math.max(16, Math.round(Math.max(topW, botW)));
        var dstH = Math.max(16, Math.round(Math.max(leftH, rightH)));
        if (dstW > maxOutputDim || dstH > maxOutputDim) {
          var scaleDown = maxOutputDim / Math.max(dstW, dstH);
          dstW = Math.max(16, Math.round(dstW * scaleDown));
          dstH = Math.max(16, Math.round(dstH * scaleDown));
          warnings.push(
            'Perspective output exceeded safe browser limit (' +
              maxOutputDim +
              ' px) and was scaled down to prevent memory exhaustion.'
          );
        }

        var srcQuad = cv.matFromArray(4, 1, cv.CV_32FC2, [
          quad[0].x, quad[0].y,
          quad[1].x, quad[1].y,
          quad[2].x, quad[2].y,
          quad[3].x, quad[3].y,
        ]);
        var dstQuad = cv.matFromArray(4, 1, cv.CV_32FC2, [
          0, 0,
          dstW - 1, 0,
          dstW - 1, dstH - 1,
          0, dstH - 1,
        ]);
        var H = null;
        var warpedRgb = new cv.Mat();
        var warpedMask = new cv.Mat();
        try {
          H = cv.getPerspectiveTransform(srcQuad, dstQuad);
          cv.warpPerspective(
            rgbMat,
            warpedRgb,
            H,
            new cv.Size(dstW, dstH),
            cv.INTER_CUBIC,
            cv.BORDER_CONSTANT,
            new cv.Scalar(0, 0, 0)
          );
          cv.warpPerspective(
            maskMat,
            warpedMask,
            H,
            new cv.Size(dstW, dstH),
            cv.INTER_LINEAR,
            cv.BORDER_CONSTANT,
            new cv.Scalar(0)
          );
          safeDelete(rgbMat);
          safeDelete(maskMat);
          rgbMat = warpedRgb;
          maskMat = warpedMask;
          warpedRgb = null;
          warpedMask = null;
        } finally {
          safeDelete(srcQuad);
          safeDelete(dstQuad);
          safeDelete(H);
          safeDelete(warpedRgb);
          safeDelete(warpedMask);
        }
      }

      // 3. Rotation and flip applied identically to RGB and alpha
      var transform = payload.transform || {};
      var rotation = ((Number(transform.rotation) || 0) % 360 + 360) % 360;
      if (rotation === 90 || rotation === 180 || rotation === 270) {
        var rotCode =
          rotation === 90
            ? cv.ROTATE_90_CLOCKWISE
            : rotation === 180
              ? cv.ROTATE_180
              : cv.ROTATE_90_COUNTERCLOCKWISE;
        var rRgb = new cv.Mat();
        var rMask = new cv.Mat();
        try {
          cv.rotate(rgbMat, rRgb, rotCode);
          cv.rotate(maskMat, rMask, rotCode);
          safeDelete(rgbMat);
          safeDelete(maskMat);
          rgbMat = rRgb;
          maskMat = rMask;
          rRgb = null;
          rMask = null;
        } finally {
          safeDelete(rRgb);
          safeDelete(rMask);
        }
      }

      var flipH = Boolean(transform.flip_horizontal);
      var flipV = Boolean(transform.flip_vertical);
      if (flipH || flipV) {
        var flipCode = flipH && flipV ? -1 : flipH ? 1 : 0;
        var fRgb = new cv.Mat();
        var fMask = new cv.Mat();
        try {
          cv.flip(rgbMat, fRgb, flipCode);
          cv.flip(maskMat, fMask, flipCode);
          safeDelete(rgbMat);
          safeDelete(maskMat);
          rgbMat = fRgb;
          maskMat = fMask;
          fRgb = null;
          fMask = null;
        } finally {
          safeDelete(fRgb);
          safeDelete(fMask);
        }
      }

      // 4. Optional tight crop to non-transparent pixels
      var curW = rgbMat.cols;
      var curH = rgbMat.rows;
      var preStats = computeMaskStats(maskMat.data, curW, curH);
      var tightCrop = payload.tight_crop || {};
      if (tightCrop.enabled && preStats.bbox) {
        var padPx = clampInt(tightCrop.padding_px, 0, 1000);
        var cx1 = Math.max(0, preStats.bbox.x - padPx);
        var cy1 = Math.max(0, preStats.bbox.y - padPx);
        var cx2 = Math.min(curW, preStats.bbox.x + preStats.bbox.width + padPx);
        var cy2 = Math.min(curH, preStats.bbox.y + preStats.bbox.height + padPx);
        var cropRect = new cv.Rect(cx1, cy1, Math.max(1, cx2 - cx1), Math.max(1, cy2 - cy1));
        var roiRgb = rgbMat.roi(cropRect);
        var roiMask = maskMat.roi(cropRect);
        outRgb = new cv.Mat();
        outMask = new cv.Mat();
        try {
          roiRgb.copyTo(outRgb);
          roiMask.copyTo(outMask);
        } finally {
          safeDelete(roiRgb);
          safeDelete(roiMask);
        }
      } else {
        outRgb = rgbMat;
        outMask = maskMat;
        rgbMat = null;
        maskMat = null;
      }

      var finalW = outRgb.cols;
      var finalH = outRgb.rows;
      var finalStats = computeMaskStats(outMask.data, finalW, finalH);
      var isEmpty = finalStats.foregroundPixels === 0;
      if (isEmpty) {
        warnings.push('The mask is currently empty after edits. Restore pixels or reset to the last extraction.');
      }

      var outRgbData = outRgb.data;
      var outMaskData = outMask.data;
      var outRgba = new Uint8ClampedArray(finalW * finalH * 4);
      var outGray = new Uint8Array(finalW * finalH);
      for (var i = 0; i < finalW * finalH; i++) {
        var a = outMaskData[i];
        outGray[i] = a;
        var oo = i * 4;
        if (a > 0) {
          outRgba[oo] = outRgbData[i * 3];
          outRgba[oo + 1] = outRgbData[i * 3 + 1];
          outRgba[oo + 2] = outRgbData[i * 3 + 2];
          outRgba[oo + 3] = a;
        }
      }

      return {
        width: finalW,
        height: finalH,
        original_width: origW,
        original_height: origH,
        foreground_pixels: finalStats.foregroundPixels,
        is_empty: isEmpty,
        result_bbox: finalStats.bbox,
        warnings: warnings,
        previewBuffer: outRgba.buffer,
        maskBuffer: outGray.buffer,
      };
    } finally {
      safeDelete(rgbMat);
      safeDelete(maskMat);
      safeDelete(outRgb);
      safeDelete(outMask);
    }
  }

  function runExportLayout(cv, payload) {
    var srcW = payload.width;
    var srcH = payload.height;
    var srcRgbaBytes = new Uint8Array(payload.rgbaBuffer);
    if (srcRgbaBytes.length !== srcW * srcH * 4) {
      throw new Error('Invalid artwork buffer for print export.');
    }

    var unit = payload.unit || 'in';
    var reqW = Number(payload.targetWidth);
    var reqH = Number(payload.targetHeight);
    var ppi = clampInt(payload.ppi, 36, 1200);
    var maxDim = payload.maxDim || DEFAULT_MAX_EXPORT_DIM;
    var maxPixels = payload.maxPixels || DEFAULT_MAX_EXPORT_PIXELS;

    if (!Number.isFinite(reqW) || reqW <= 0 || !Number.isFinite(reqH) || reqH <= 0) {
      throw new Error('Print width and height must be positive numbers.');
    }

    var widthPx =
      unit === 'in'
        ? Math.round(reqW * ppi)
        : unit === 'cm'
          ? Math.round((reqW / CM_PER_INCH) * ppi)
          : Math.round(reqW);
    var heightPx =
      unit === 'in'
        ? Math.round(reqH * ppi)
        : unit === 'cm'
          ? Math.round((reqH / CM_PER_INCH) * ppi)
          : Math.round(reqH);

    if (widthPx < 16 || heightPx < 16) {
      throw new Error('Export canvas must be at least 16 × 16 pixels.');
    }
    if (widthPx > maxDim || heightPx > maxDim) {
      throw new Error(
        'Requested export size (' +
          widthPx +
          ' × ' +
          heightPx +
          ' px) exceeds the safe browser limit (' +
          maxDim +
          ' px per side).'
      );
    }
    if (widthPx * heightPx > maxPixels) {
      throw new Error(
        'Requested canvas (' +
          ((widthPx * heightPx) / 1e6).toFixed(1) +
          ' MP) exceeds the safe browser export limit (' +
          (maxPixels / 1e6).toFixed(0) +
          ' MP). Reduce dimensions or PPI slightly to avoid running out of browser memory.'
      );
    }

    // Find tight non-transparent bounding box in source RGBA
    var minX = srcW;
    var minY = srcH;
    var maxX = -1;
    var maxY = -1;
    for (var y = 0; y < srcH; y++) {
      var row = y * srcW;
      for (var x = 0; x < srcW; x++) {
        if (srcRgbaBytes[(row + x) * 4 + 3] > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) {
      throw new Error('Cannot export an empty transparent mask. Restore or extract artwork first.');
    }

    var trimTransparent = Boolean(payload.trim_transparent);
    var cropX = trimTransparent ? minX : 0;
    var cropY = trimTransparent ? minY : 0;
    var artSrcW = trimTransparent ? maxX - minX + 1 : srcW;
    var artSrcH = trimTransparent ? maxY - minY + 1 : srcH;

    var paddingPx = clampInt(payload.padding_px, 0, Math.min(widthPx, heightPx));
    var availW = widthPx - paddingPx * 2;
    var availH = heightPx - paddingPx * 2;
    if (availW <= 0 || availH <= 0) {
      throw new Error('Padding is too large for the requested canvas dimensions.');
    }

    var allowUpscale = Boolean(payload.allow_upscale);
    var rawScale = Math.min(availW / artSrcW, availH / artSrcH);
    var scaleFactor = allowUpscale ? rawScale : Math.min(1, rawScale);
    var targetArtW = Math.max(1, Math.min(availW, Math.round(artSrcW * scaleFactor)));
    var targetArtH = Math.max(1, Math.min(availH, Math.round(artSrcH * scaleFactor)));

    var alignX = payload.align_x || 'center';
    var alignY = payload.align_y || 'center';
    var pasteX =
      alignX === 'left'
        ? paddingPx
        : alignX === 'right'
          ? widthPx - paddingPx - targetArtW
          : paddingPx + Math.round((availW - targetArtW) / 2);
    var pasteY =
      alignY === 'top'
        ? paddingPx
        : alignY === 'bottom'
          ? heightPx - paddingPx - targetArtH
          : paddingPx + Math.round((availH - targetArtH) / 2);

    var interpolated = targetArtW !== artSrcW || targetArtH !== artSrcH;
    var upscaled = targetArtW > artSrcW || targetArtH > artSrcH;
    var effectiveScale = targetArtW / artSrcW;
    var effectivePpi = Math.round((ppi / effectiveScale) * 10) / 10;
    var warnings = [];

    if (upscaled) {
      warnings.push(
        'Artwork was upscaled ' +
          effectiveScale.toFixed(2) +
          '× via Lanczos4 interpolation (' +
          effectivePpi +
          ' effective source PPI). Resizing does not add missing real detail.'
      );
    } else if (!allowUpscale && rawScale > 1.01) {
      warnings.push(
        'Source artwork is smaller than the requested print canvas and was placed at 1:1 native resolution with transparent padding.'
      );
    }
    if (effectivePpi < 150) {
      warnings.push(
        'Low effective resolution (' +
          effectivePpi +
          ' PPI) for this print size. Consider a smaller print size or higher-resolution photo.'
      );
    }

    var resamplingMethod = !interpolated
      ? 'none (1:1 native pixels)'
      : upscaled
        ? 'OpenCV Lanczos4 interpolation'
        : 'OpenCV Area downsampling';

    var srcMat = null;
    var cropMat = null;
    var resizedMat = null;
    var outMat = null;

    try {
      srcMat = cv.matFromArray(srcH, srcW, cv.CV_8UC4, srcRgbaBytes);
      var roi = srcMat.roi(new cv.Rect(cropX, cropY, artSrcW, artSrcH));
      cropMat = new cv.Mat();
      try {
        roi.copyTo(cropMat);
      } finally {
        safeDelete(roi);
      }

      if (interpolated) {
        resizedMat = new cv.Mat();
        // Premultiply RGB by alpha before resizing to avoid dark/colored edge fringes on transparent PNGs.
        var premul = new Uint8Array(cropMat.data);
        for (var pi = 0; pi < premul.length; pi += 4) {
          var alpha = premul[pi + 3];
          if (alpha === 0) {
            premul[pi] = 0;
            premul[pi + 1] = 0;
            premul[pi + 2] = 0;
          } else if (alpha < 255) {
            var af = alpha / 255;
            premul[pi] = Math.round(premul[pi] * af);
            premul[pi + 1] = Math.round(premul[pi + 1] * af);
            premul[pi + 2] = Math.round(premul[pi + 2] * af);
          }
        }
        var premulMat = cv.matFromArray(artSrcH, artSrcW, cv.CV_8UC4, premul);
        try {
          var interp = upscaled ? cv.INTER_LANCZOS4 : cv.INTER_AREA;
          cv.resize(premulMat, resizedMat, new cv.Size(targetArtW, targetArtH), 0, 0, interp);
          var rData = resizedMat.data;
          for (var ri = 0; ri < rData.length; ri += 4) {
            var ra = rData[ri + 3];
            if (ra === 0) {
              rData[ri] = 0;
              rData[ri + 1] = 0;
              rData[ri + 2] = 0;
            } else if (ra < 255) {
              var inv = 255 / ra;
              rData[ri] = Math.min(255, Math.round(rData[ri] * inv));
              rData[ri + 1] = Math.min(255, Math.round(rData[ri + 1] * inv));
              rData[ri + 2] = Math.min(255, Math.round(rData[ri + 2] * inv));
            }
          }
        } finally {
          safeDelete(premulMat);
        }
      } else {
        resizedMat = cropMat;
        cropMat = null;
      }

      // Composite onto a strictly transparent RGBA canvas (0, 0, 0, 0).
      outMat = new Uint8ClampedArray(widthPx * heightPx * 4);
      var artData = resizedMat.data;
      for (var dy = 0; dy < targetArtH; dy++) {
        var srcRow = dy * targetArtW * 4;
        var dstRow = ((pasteY + dy) * widthPx + pasteX) * 4;
        outMat.set(artData.subarray(srcRow, srcRow + targetArtW * 4), dstRow);
      }

      var hasTransparency = false;
      for (var ti = 3; ti < outMat.length; ti += 4) {
        if (outMat[ti] < 255) {
          hasTransparency = true;
          break;
        }
      }

      var widthIn = Math.round((widthPx / ppi) * 100) / 100;
      var heightIn = Math.round((heightPx / ppi) * 100) / 100;

      return {
        width_px: widthPx,
        height_px: heightPx,
        width_in: widthIn,
        height_in: heightIn,
        width_cm: Math.round(widthIn * CM_PER_INCH * 100) / 100,
        height_cm: Math.round(heightIn * CM_PER_INCH * 100) / 100,
        ppi: ppi,
        source_width_px: srcW,
        source_height_px: srcH,
        artwork_width_px: targetArtW,
        artwork_height_px: targetArtH,
        placement: {
          x: pasteX,
          y: pasteY,
          width: targetArtW,
          height: targetArtH,
        },
        padding_px: paddingPx,
        align_x: alignX,
        align_y: alignY,
        scale_factor: Math.round(effectiveScale * 10000) / 10000,
        interpolated: interpolated,
        upscaled: upscaled,
        resampling_method: resamplingMethod,
        effective_ppi: effectivePpi,
        has_transparency: hasTransparency,
        warnings: warnings,
        rgbaBuffer: outMat.buffer,
      };
    } finally {
      safeDelete(srcMat);
      safeDelete(cropMat);
      safeDelete(resizedMat);
    }
  }

  return {
    MAX_GRABCUT_PIXELS: MAX_GRABCUT_PIXELS,
    DEFAULT_MAX_EXPORT_DIM: DEFAULT_MAX_EXPORT_DIM,
    DEFAULT_MAX_EXPORT_PIXELS: DEFAULT_MAX_EXPORT_PIXELS,
    detectCapabilities: detectCapabilities,
    runExtraction: runExtraction,
    runRefinement: runRefinement,
    runExportLayout: runExportLayout,
  };
});
