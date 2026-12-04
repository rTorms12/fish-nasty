/* Fish Nasty — depth math shared by the page and the depth worker. No DOM in here: everything works on plain arrays,
   so the same code runs on a background thread (js/depth-worker.js) or, on browsers without one, on the page itself.

   The DNR publishes a continuous depth surface for every mapped lake, but its map service only hands it out as a picture:
   a plain gray ramp, white at the surface, darker with depth, about 0.41 ft per gray level, clipped near 105 ft. grid()
   turns that picture back into feet; fill(), slope() and lines() turn the feet into what the map shows. */
(function (root) {
  'use strict';

  /* px: RGBA bytes of the G x G depth picture. k: feet per gray level.
     Returns the smoothed depth in feet per cell (z), which cells are water (ok), and the deepest gray seen (for the scale check).
     The smoothing removes the 0.4-ft gray steps: a 3-cell mean across, then down, twice, that never reaches over the shoreline. */
  function grid(px, G, k) {
    const n = G * G, raw = new Float32Array(n), ok = new Uint8Array(n);
    let any = false, deepest = 255, deepIdx = -1;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (px[p + 3] > 200 && px[p] > 1) { ok[i] = 1; raw[i] = (255 - px[p]) * k; any = true; if (px[p] < deepest) { deepest = px[p]; deepIdx = i; } }
    }
    if (!any) return { any, ok, z: raw, deepest, deepIdx };
    const last = n - G;
    const pass = (src, step) => {
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        if (!ok[i]) continue;
        let v = src[i], c = 1;
        if (step === 1 ? i % G > 0 : i >= G) { const j = i - step; if (ok[j]) { v += src[j]; c++; } }
        if (step === 1 ? i % G < G - 1 : i < last) { const j = i + step; if (ok[j]) { v += src[j]; c++; } }
        out[i] = v / c;
      }
      return out;
    };
    return { any, ok, z: pass(pass(pass(pass(raw, 1), G), 1), G), deepest, deepIdx };
  }

  /* bands: [{ max, shade: [r, g, b] }]. A color for every tenth of a foot, with a short blend where two bands meet. */
  function buildLut(bands) {
    const n = 1100, lut = new Uint8Array(n * 3), blend = 0.4;
    const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    for (let i = 0; i < n; i++) {
      const ft = i / 10;
      let k = 0; while (k + 1 < bands.length && bands[k].max <= ft) k++;
      const lo = k ? bands[k - 1].max : 0, hi = bands[k].max;
      let c = bands[k].shade;
      if (k + 1 < bands.length && hi - ft < blend) c = mix(c, bands[k + 1].shade, 0.5 - (hi - ft) / (2 * blend));
      else if (k && ft - lo < blend) c = mix(bands[k - 1].shade, c, 0.5 + (ft - lo) / (2 * blend));
      lut[i * 3] = c[0]; lut[i * 3 + 1] = c[1]; lut[i * 3 + 2] = c[2];
    }
    return lut;
  }

  /* Depth colors for one tile: N x N RGBA. o: { N, M, G, groundM, lo, hi, lut }.
     The color of the depth band, shaded by the bottom's shape with light from the northwest. Outside the highlighted
     depth range (lo..hi) the water is a dim blue-gray, so the chosen depths stand out. */
  function fill(g, o) {
    const { N, M, G, groundM, lo, hi, lut } = o, { ok, z } = g;
    const out = new Uint8ClampedArray(N * N * 4);
    const ve = 7 * 0.3048 / groundM;   // feet of depth per cell, as a slope, exaggerated so gentle lake bottoms still show their shape
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y + M) * G + x + M; if (!ok[i]) continue;
      const zl = ok[i - 1] ? z[i - 1] : z[i], zr = ok[i + 1] ? z[i + 1] : z[i], zu = ok[i - G] ? z[i - G] : z[i], zd = ok[i + G] ? z[i + G] : z[i];
      const gx = (zl - zr) / 2 * ve, gy = (zd - zu) / 2 * ve;          // slope of the bottom's height toward the east and the north
      const lit = (1 + 0.707 * (gx - gy)) / Math.sqrt(1 + gx * gx + gy * gy);
      const f = Math.max(0.74, Math.min(1.14, 0.5 + 0.5 * lit));
      const k = Math.min(1099, Math.max(0, Math.round(z[i] * 10))) * 3, q = (y * N + x) * 4;
      if (z[i] < lo || z[i] > hi) {
        const gray = (lut[k] * 0.3 + lut[k + 1] * 0.59 + lut[k + 2] * 0.11) * f;
        out[q] = 15 + gray * 0.16; out[q + 1] = 26 + gray * 0.18; out[q + 2] = 41 + gray * 0.2; out[q + 3] = 205;
      } else { out[q] = lut[k] * f; out[q + 1] = lut[k + 1] * f; out[q + 2] = lut[k + 2] * f; out[q + 3] = 255; }
    }
    return out;
  }

  /* Drop-off shading for one tile: N x N RGBA. How fast the bottom falls away: yellow = a break, red = a sharp drop. */
  function slope(g, o) {
    const { N, M, G, groundM, lo, hi } = o, { ok, z } = g;
    const out = new Uint8ClampedArray(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y + M) * G + x + M;
      if (!ok[i] || !ok[i - 1] || !ok[i + 1] || !ok[i - G] || !ok[i + G] || z[i] < lo || z[i] > hi) continue;
      const dzx = (z[i + 1] - z[i - 1]) / 2, dzy = (z[i + G] - z[i - G]) / 2;
      const s = Math.sqrt(dzx * dzx + dzy * dzy) * 0.3048 / groundM;   // rise over run
      if (s < 0.025) continue;
      const t = Math.min(1, (s - 0.025) / 0.11), q = (y * N + x) * 4;
      out[q] = 255; out[q + 1] = 220 - 150 * t; out[q + 2] = 40 + 10 * t; out[q + 3] = 255 * (0.30 + 0.42 * t);
    }
    return out;
  }

  /* 1-ft contour lines for one tile, by marching squares with linear interpolation (smooth at any zoom).
     Returns line segments as x1, y1, x2, y2 in grid cells measured from the tile's corner: `minor` for the 1-ft lines,
     `major` for every fifth foot. On a steep bank the 1-ft lines would pile into a solid band, so only the 5-ft ones are kept. */
  function lines(g, o) {
    const { N, M, G, lo, hi } = o, { ok, z } = g;
    const minor = [], major = [];
    for (let gy = M - 1; gy < M + N; gy++) for (let gx = M - 1; gx < M + N; gx++) {
      const i = gy * G + gx;
      if (!ok[i] || !ok[i + 1] || !ok[i + G] || !ok[i + G + 1]) continue;
      const a = z[i], b = z[i + 1], c = z[i + G + 1], d = z[i + G];           // corners: top-left, top-right, bottom-right, bottom-left
      const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
      const crowded = mx - mn > 0.62;
      for (let L1 = Math.max(1, Math.ceil(mn)); L1 <= mx; L1++) {
        if (L1 === mn && L1 === mx) continue;
        if (L1 < lo || L1 > hi) continue;
        if (crowded && L1 % 5 !== 0) continue;
        const x = gx - M, y = gy - M, pts = [];
        if ((a < L1) !== (b < L1)) pts.push(x + (L1 - a) / (b - a), y);
        if ((b < L1) !== (c < L1)) pts.push(x + 1, y + (L1 - b) / (c - b));
        if ((d < L1) !== (c < L1)) pts.push(x + (L1 - d) / (c - d), y + 1);
        if ((a < L1) !== (d < L1)) pts.push(x, y + (L1 - a) / (d - a));
        const dst = L1 % 5 === 0 ? major : minor;
        for (let k = 0; k + 3 < pts.length; k += 4) dst.push(pts[k], pts[k + 1], pts[k + 2], pts[k + 3]);
      }
    }
    return { minor: new Float32Array(minor), major: new Float32Array(major) };
  }

  root.FNDepth = { grid, buildLut, fill, slope, lines };
})(typeof self !== 'undefined' ? self : this);
