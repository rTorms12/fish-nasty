/* Fish Nasty — Leaflet map, basemaps, DNR depth layers, tap-to-depth */
window.FN = window.FN || {};

FN.map = (() => {
  const C = FN.config, U = FN.util;
  let map, accessGroup, locateGroup, pinsGroup, structGroup;
  const base = {}, overlays = {};
  const pinMarkers = new Map();
  const DEFAULTS = { basemap: 'sat', relief: true, contours: true, labels: true, names: true, opacity: 0.9, depthMin: 0, depthMax: 999, radar: false, radarLoop: true, fine: true, dropoffs: false, aerialYear: 'fsa2025', structure: true, landings: true };
  const settings = Object.assign({}, DEFAULTS, U.store.get(C.storageKeys.layers, {}));
  settings.radar = false;   // radar is a session thing: never on at launch
  const listeners = { tap: [], zoom: [], hold: [], label: [] };

  /* ArcGIS "export" / "exportImage" rendered per tile (no tile cache on the DNR servers) */
  const DynamicLayer = L.TileLayer.extend({
    initialize(baseUrl, options) {
      this._base = baseUrl;
      L.TileLayer.prototype.initialize.call(this, '', Object.assign({
        tileSize: 512, zoomOffset: -1, updateWhenIdle: true, updateWhenZooming: false, updateInterval: 150, keepBuffer: 2,
        crossOrigin: 'anonymous' // CORS responses can be cached by the service worker
      }, options));
    },
    getTileUrl(coords) {
      const b = this._tileCoordsToBounds(coords);
      const sw = L.CRS.EPSG3857.project(b.getSouthWest());
      const ne = L.CRS.EPSG3857.project(b.getNorthEast());
      // Render scale: fills do not need retina resolution; lines get 1.5x on retina screens
      const scale = L.Browser.retina ? (this.options.renderScale || 1.5) : 1;
      const px = Math.round(this.getTileSize().x * scale);
      const p = new URLSearchParams({
        bbox: `${sw.x},${sw.y},${ne.x},${ne.y}`, bboxSR: '3857', imageSR: '3857',
        size: `${px},${px}`, dpi: String(Math.round(96 * scale)), format: this.options.format || 'png32', transparent: 'true', f: 'image'
      });
      const params = typeof this.options.params === 'function' ? this.options.params(coords.z + (this.options.zoomOffset || 0) * -1) : (this.options.params || {});
      for (const [k, v] of Object.entries(params)) p.set(k, typeof v === 'string' ? v : JSON.stringify(v));
      return `${this._base}/${this.options.op || 'export'}?${p.toString()}`;
    }
  });

  /* ---------- aerial photos (MnGeo) ----------
     Statewide summer flights every two years (water color, clarity and glare differ a lot between them, so the year is a
     choice), plus "hi": the newest statewide photo with the sharper county flights drawn on top where they exist. The county
     flights are mostly early-spring photos: crisp on land, but the water is often too dark to see the bottom. */
  const AERIAL_YEARS = ['fsa2025', 'fsa2023', 'fsa2021', 'fsa2019', 'fsa2017', 'fsa2015'];
  // [layer name, west, south, east, north], oldest first so the newest photo ends up on top
  const AERIAL_HI = [
    ['nc13ft', -96.95, 45.44, -92.22, 47.94], ['meek13', -94.83, 44.87, -94.24, 45.45], ['carv13', -94.02, 44.63, -93.51, 44.98], ['scott13', -93.94, 44.51, -93.26, 44.82],
    ['wash13', -93.05, 44.73, -92.72, 45.30], ['nw14', -97.14, 45.25, -92.21, 48.20], ['polk', -97.23, 47.31, -94.28, 48.59], ['itas18', -94.45, 46.99, -93.02, 47.92],
    ['kooc20', -94.46, 47.82, -93.06, 48.73], ['rams20', -93.23, 44.88, -92.96, 45.14], ['carlton21', -93.07, 46.41, -92.29, 46.77], ['lesueur21', -94.03, 44.19, -93.52, 44.55],
    ['doug22', -95.78, 45.74, -95.12, 46.13], ['mcle22', -94.51, 44.62, -94.00, 44.99], ['steele22', -93.41, 43.85, -93.04, 44.20], ['hen22', -93.77, 44.78, -93.18, 45.25],
    ['belt23', -95.65, 47.35, -94.34, 48.59], ['rice23', -93.53, 44.19, -93.03, 44.55], ['lake24', -91.84, 46.91, -90.97, 48.21], ['lyon24', -96.11, 44.18, -95.57, 44.65],
    ['met25', -94.08, 44.43, -92.68, 45.44], ['wab25', -92.56, 44.09, -91.84, 44.46], ['dak26', -93.35, 44.46, -92.71, 44.94]
  ];
  const AerialLayer = L.TileLayer.WMS.extend({
    getTileUrl(coords) {
      const b = this._tileCoordsToBounds(coords);
      const hi = settings.aerialYear === 'hi' && coords.z >= 14 ? AERIAL_HI.filter(([, w, s, e, n]) => b.getEast() > w && b.getWest() < e && b.getNorth() > s && b.getSouth() < n).map(x => x[0]) : [];
      this.wmsParams.layers = [AERIAL_YEARS.includes(settings.aerialYear) ? settings.aerialYear : 'fsa2025', ...hi].join(',');
      return L.TileLayer.WMS.prototype.getTileUrl.call(this, coords);
    }
  });

  /* ---------- fine depth: 1-ft contours and drop-off shading, read from the DNR's depth surface ----------
     The DNR publishes a continuous depth raster for every mapped lake (it is what tap-to-read uses). Its map service only
     hands it out as a picture, but that picture is a plain gray ramp: white at the surface, darker with depth, about 0.41 ft
     per gray level, clipped near 105 ft. Each tile downloads that picture, turns gray back into feet, smooths it, then draws
     contour lines every foot (marching squares) and tints steep bottom. It is the same survey read more finely: lines between
     the DNR's 5-ft contours are estimated, not measured. */
  let demK = 0.412, demChecked = false;
  function calibrateDem(latlng, gray) {
    const p = new URLSearchParams({ geometry: `${latlng.lng},${latlng.lat}`, geometryType: 'esriGeometryPoint', sr: '4326', layers: 'all:3', tolerance: '1', mapExtent: `${latlng.lng - 0.01},${latlng.lat - 0.01},${latlng.lng + 0.01},${latlng.lat + 0.01}`, imageDisplay: '400,400,96', returnGeometry: 'false', f: 'json' });
    fetch(`${C.gis.bathy}/identify?${p}`).then(r => r.json()).then(j => {
      const a = j.results && j.results[0] && j.results[0].attributes;
      const v = a ? parseFloat(a['Stretch.Pixel Value'] != null ? a['Stretch.Pixel Value'] : a['Pixel Value']) : NaN;
      if (!isFinite(v)) return;
      const k = -v / (255 - gray);
      if (k > 0.37 && k < 0.455 && Math.abs(k - demK) > 0.006) { demK = k; for (const key of ['fine', 'slope', 'relief']) if (overlays[key] && map.hasLayer(overlays[key])) overlays[key].redraw(); }
    }).catch(() => { /* keep the built-in scale */ });
  }
  function drawFine(canvas, img, o) {
    const { N, M, G, dpr, size, groundM, origin, mode } = o;
    const tmp = document.createElement('canvas'); tmp.width = tmp.height = G;
    const tctx = tmp.getContext('2d', { willReadFrequently: true }); tctx.drawImage(img, 0, 0, G, G);
    const px = tctx.getImageData(0, 0, G, G).data;
    const raw = new Float32Array(G * G), ok = new Uint8Array(G * G);
    let any = false, deepest = 255, deepIdx = -1;
    for (let i = 0, p = 0; i < G * G; i++, p += 4) {
      if (px[p + 3] > 200 && px[p] > 1) { ok[i] = 1; raw[i] = (255 - px[p]) * demK; any = true; if (px[p] < deepest) { deepest = px[p]; deepIdx = i; } }
    }
    if (!any) return;
    if (!demChecked && deepIdx >= 0 && deepest < 215) {   // check the gray-to-feet scale once per session against a real depth reading
      demChecked = true;
      const mx = origin.x + ((deepIdx % G) + 0.5 - M) * origin.mpp, my = origin.y - (Math.floor(deepIdx / G) + 0.5 - M) * origin.mpp;
      calibrateDem(L.CRS.EPSG3857.unproject(L.point(mx, my)), deepest);
    }
    // Smooth away the 0.4-ft gray steps (two passes of a 3x3 mean that never reaches across the shoreline)
    const blur = src => {
      const out = new Float32Array(G * G);
      for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
        const i = y * G + x; if (!ok[i]) continue;
        let s = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= G) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= G) continue; const j = yy * G + xx; if (ok[j]) { s += src[j]; n++; } } }
        out[i] = s / n;
      }
      return out;
    };
    const z = blur(blur(raw));
    const ctx = canvas.getContext('2d');
    const sc = size * dpr / N;
    const lo = settings.depthMin || 0, hi = settings.depthMax >= 999 ? 1e9 : settings.depthMax;

    // ---- drop-off shading: how fast the bottom falls away (yellow = a break, red = a sharp drop) ----
    if (mode === 'slope') {
      const im = tctx.createImageData(N, N), out = im.data;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const gx = x + M, gy = y + M, i = gy * G + gx;
        if (!ok[i] || !ok[i - 1] || !ok[i + 1] || !ok[i - G] || !ok[i + G] || z[i] < lo || z[i] > hi) continue;
        const dzx = (z[i + 1] - z[i - 1]) / 2, dzy = (z[i + G] - z[i - G]) / 2;
        const slope = Math.sqrt(dzx * dzx + dzy * dzy) * 0.3048 / groundM;   // rise over run
        if (slope < 0.025) continue;
        const t = Math.min(1, (slope - 0.025) / 0.11), q = (y * N + x) * 4;
        out[q] = 255; out[q + 1] = Math.round(220 - 150 * t); out[q + 2] = Math.round(40 + 10 * t); out[q + 3] = Math.round(255 * (0.30 + 0.42 * t));
      }
      const sh = document.createElement('canvas'); sh.width = sh.height = N; sh.getContext('2d').putImageData(im, 0, 0);
      ctx.imageSmoothingEnabled = true; ctx.drawImage(sh, 0, 0, N, N, 0, 0, size * dpr, size * dpr);
      return;
    }

    // ---- 1-ft contours (marching squares with linear interpolation, so the lines are smooth at any zoom) ----
    {
      const minor = new Path2D(), major = new Path2D();
      const X = gx => (gx - M) * sc, Y = gy => (gy - M) * sc;
      for (let gy = M - 1; gy < M + N; gy++) for (let gx = M - 1; gx < M + N; gx++) {
        const i = gy * G + gx;
        if (!ok[i] || !ok[i + 1] || !ok[i + G] || !ok[i + G + 1]) continue;
        const a = z[i], b = z[i + 1], c = z[i + G + 1], d = z[i + G];           // corners: top-left, top-right, bottom-right, bottom-left
        const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
        const crowded = mx - mn > 0.62;   // on a steep bank the 1-ft lines would pile into a solid band: leave that to the 5-ft lines
        for (let L1 = Math.max(1, Math.ceil(mn)); L1 <= mx; L1++) {
          if (L1 === mn && L1 === mx) continue;
          if (L1 < lo || L1 > hi) continue;
          if (crowded && L1 % 5 !== 0) continue;
          const pts = [];
          if ((a < L1) !== (b < L1)) pts.push(X(gx + (L1 - a) / (b - a)), Y(gy));
          if ((b < L1) !== (c < L1)) pts.push(X(gx + 1), Y(gy + (L1 - b) / (c - b)));
          if ((d < L1) !== (c < L1)) pts.push(X(gx + (L1 - d) / (c - d)), Y(gy + 1));
          if ((a < L1) !== (d < L1)) pts.push(X(gx), Y(gy + (L1 - a) / (d - a)));
          const path = L1 % 5 === 0 ? major : minor;
          for (let k = 0; k + 3 < pts.length; k += 4) { path.moveTo(pts[k], pts[k + 1]); path.lineTo(pts[k + 2], pts[k + 3]); }
        }
      }
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(4,20,31,.35)'; ctx.lineWidth = 2.2 * dpr; ctx.stroke(minor);       // faint dark casing keeps the lines readable on pale shallows
      ctx.strokeStyle = 'rgba(255,255,255,.62)'; ctx.lineWidth = 0.9 * dpr; ctx.stroke(minor);
      if (!settings.contours) { ctx.strokeStyle = 'rgba(4,20,31,.45)'; ctx.lineWidth = 3 * dpr; ctx.stroke(major); ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.4 * dpr; ctx.stroke(major); }   // the DNR's own 5-ft lines normally cover these
    }
  }
  // Two instances share this class: 'lines' sits under the DNR contours, 'slope' is laid over everything so the color reads on top of the lines
  const FineDepth = L.GridLayer.extend({
    options: { tileSize: 512, minZoom: 12, updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 1, className: 'fn-fine', zIndex: 3, mode: 'lines' },
    createTile(coords, done) {
      const canvas = L.DomUtil.create('canvas', 'leaflet-tile');
      const size = this.getTileSize().x, dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = canvas.height = size * dpr;
      const mode = this.options.mode;
      const N = 256, M = 6, G = N + 2 * M;
      const b = this._tileCoordsToBounds(coords);
      const sw = L.CRS.EPSG3857.project(b.getSouthWest()), ne = L.CRS.EPSG3857.project(b.getNorthEast());
      const mpp = (ne.x - sw.x) / N, pad = mpp * M;
      const q = new URLSearchParams({ bbox: `${sw.x - pad},${sw.y - pad},${ne.x + pad},${ne.y + pad}`, bboxSR: '3857', imageSR: '3857', size: `${G},${G}`, format: 'png32', transparent: 'true', layers: 'show:3', f: 'image' });
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        try { drawFine(canvas, img, { N, M, G, dpr, size, mode, groundM: mpp * Math.cos(b.getCenter().lat * Math.PI / 180), origin: { x: sw.x, y: ne.y, mpp } }); } catch (e) { /* leave the tile empty */ }
        done(null, canvas);
      };
      img.onerror = () => done(null, canvas);
      img.src = `${C.gis.bathy}/export?${q.toString()}`;
      return canvas;
    }
  });

  /* ---------- depth colors: one color per depth, the same on every lake ----------
     The DNR also serves a ready-made shaded picture of its lakes, and the app used to show that. It has two problems: it is
     simply missing for about one mapped lake in seven (Gull, Cass, Otter Tail, Washington in Meeker County...), and its colors
     do not mean the same depth from one lake to the next. So the app paints the picture itself from the depth surface: the
     fill color of the depth band (config.depthBands, the same list the depth key shows) plus soft shading of the bottom's
     shape. With a depth range highlighted, water outside the range is dimmed. */
  const RAMP_LUT = (() => {   // color for every tenth of a foot, with a short blend where two bands meet
    const bands = C.depthBands, n = 1100, lut = new Uint8Array(n * 3), blend = 0.4;
    const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    for (let i = 0; i < n; i++) {
      const ft = i / 10;
      let k = 0; while (k + 1 < bands.length && bands[k].max <= ft) k++;
      const lo = k ? bands[k - 1].max : 0, hi = bands[k].max;
      let c = bands[k].fill;
      if (k + 1 < bands.length && hi - ft < blend) c = mix(c, bands[k + 1].fill, 0.5 - (hi - ft) / (2 * blend));
      else if (k && ft - lo < blend) c = mix(bands[k - 1].fill, c, 0.5 + (ft - lo) / (2 * blend));
      lut[i * 3] = c[0]; lut[i * 3 + 1] = c[1]; lut[i * 3 + 2] = c[2];
    }
    return lut;
  })();
  function drawFill(canvas, img, o) {
    const { N, M, G, groundM } = o;
    const tmp = document.createElement('canvas'); tmp.width = tmp.height = G;
    const tctx = tmp.getContext('2d', { willReadFrequently: true }); tctx.drawImage(img, 0, 0, G, G);
    const px = tctx.getImageData(0, 0, G, G).data;
    const raw = new Float32Array(G * G), ok = new Uint8Array(G * G);
    let any = false, deepest = 255, deepIdx = -1;
    for (let i = 0, p = 0; i < G * G; i++, p += 4) if (px[p + 3] > 200 && px[p] > 1) { ok[i] = 1; raw[i] = (255 - px[p]) * demK; any = true; if (px[p] < deepest) { deepest = px[p]; deepIdx = i; } }
    if (!any) return;
    if (!demChecked && deepIdx >= 0 && deepest < 215) {   // check the gray-to-feet scale once per session against a real depth reading
      demChecked = true;
      const mx = o.origin.x + ((deepIdx % G) + 0.5 - M) * o.origin.mpp, my = o.origin.y - (Math.floor(deepIdx / G) + 0.5 - M) * o.origin.mpp;
      calibrateDem(L.CRS.EPSG3857.unproject(L.point(mx, my)), deepest);
    }
    // Two passes of a 3-cell mean (across, then down) that never reach over the shoreline: removes the 0.4-ft gray steps
    const pass = (src, step) => {
      const out = new Float32Array(G * G);
      for (let i = 0; i < G * G; i++) {
        if (!ok[i]) continue;
        const x = i % G;
        let s = src[i], n = 1;
        if (step === 1 ? x > 0 : i >= G) { const j = i - step; if (ok[j]) { s += src[j]; n++; } }
        if (step === 1 ? x < G - 1 : i < G * G - G) { const j = i + step; if (ok[j]) { s += src[j]; n++; } }
        out[i] = s / n;
      }
      return out;
    };
    const z = pass(pass(pass(pass(raw, 1), G), 1), G);
    const lo = settings.depthMin || 0, hi = settings.depthMax >= 999 ? 1e9 : settings.depthMax;
    const im = tctx.createImageData(N, N), out = im.data;
    const ve = 7 * 0.3048 / groundM;   // feet of depth per cell, as a slope, exaggerated so gentle lake bottoms still show their shape
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y + M) * G + x + M; if (!ok[i]) continue;
      // Light from the northwest: bottom that falls away toward the southeast sits in shade
      const zl = ok[i - 1] ? z[i - 1] : z[i], zr = ok[i + 1] ? z[i + 1] : z[i], zu = ok[i - G] ? z[i - G] : z[i], zd = ok[i + G] ? z[i + G] : z[i];
      const gx = (zl - zr) / 2 * ve, gy = (zd - zu) / 2 * ve;          // slope of the bottom's height toward the east and the north
      const lit = (1 + 0.707 * (gx - gy)) / Math.sqrt(1 + gx * gx + gy * gy);
      const f = Math.max(0.74, Math.min(1.14, 0.5 + 0.5 * lit));
      const k = Math.min(1099, Math.max(0, Math.round(z[i] * 10))) * 3, q = (y * N + x) * 4;
      if (z[i] < lo || z[i] > hi) {   // outside the highlighted range: a dim blue-gray, so the chosen depths stand out
        const g = (RAMP_LUT[k] * 0.3 + RAMP_LUT[k + 1] * 0.59 + RAMP_LUT[k + 2] * 0.11) * f;
        out[q] = 18 + g * 0.16; out[q + 1] = 30 + g * 0.18; out[q + 2] = 46 + g * 0.2; out[q + 3] = 205;
      } else { out[q] = Math.min(255, RAMP_LUT[k] * f); out[q + 1] = Math.min(255, RAMP_LUT[k + 1] * f); out[q + 2] = Math.min(255, RAMP_LUT[k + 2] * f); out[q + 3] = 255; }
    }
    const sh = document.createElement('canvas'); sh.width = sh.height = N; sh.getContext('2d').putImageData(im, 0, 0);
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sh, 0, 0, N, N, 0, 0, canvas.width, canvas.height);
  }
  const DepthFill = L.GridLayer.extend({
    options: { tileSize: 512, minZoom: 9, updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 2, className: 'fn-relief', zIndex: 2, attribution: 'Depth data © MN DNR' },
    createTile(coords, done) {
      const canvas = L.DomUtil.create('canvas', 'leaflet-tile');
      const size = this.getTileSize().x, dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = canvas.height = size * dpr;
      const b = this._tileCoordsToBounds(coords);
      // From zoom 15 this is the very request the 1-ft contours make, so the picture is downloaded once
      const N = coords.z >= 15 ? 256 : 500, M = 6, G = N + 2 * M;
      const sw = L.CRS.EPSG3857.project(b.getSouthWest()), ne = L.CRS.EPSG3857.project(b.getNorthEast());
      const mpp = (ne.x - sw.x) / N, pad = mpp * M;
      const q = new URLSearchParams({ bbox: `${sw.x - pad},${sw.y - pad},${ne.x + pad},${ne.y + pad}`, bboxSR: '3857', imageSR: '3857', size: `${G},${G}`, format: 'png32', transparent: 'true', layers: 'show:3', f: 'image' });
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        try { drawFill(canvas, img, { N, M, G, groundM: mpp * Math.cos(b.getCenter().lat * Math.PI / 180), origin: { x: sw.x, y: ne.y, mpp } }); } catch (e) { /* leave the tile empty */ }
        done(null, canvas);
      };
      img.onerror = () => done(null, canvas);
      img.src = `${C.gis.bathy}/export?${q.toString()}`;
      return canvas;
    }
  });

  const sls = (rgba, width) => ({ type: 'esriSLS', style: 'esriSLSSolid', color: rgba, width });
  /* ---------- the few lakes with no depth surface ----------
     Nineteen lakes (Kitchi, Marion in Otter Tail County, Alice, Rabbit...) have the DNR's shaded picture but no depth surface,
     so DepthFill has nothing to paint from. data/state-shade.json (tools/build_state_shade.py) holds their outlines; inside
     them this layer shows the DNR's picture, as the whole map used to. Its colors are the DNR's, not the depth key's. Tiles
     that touch none of those lakes make no request. */
  let borrowed = null;   // [{ w, s, e, n, rings: [Float64Array of web-mercator x,y pairs] }]
  const R_MERC = 6378137;
  function loadBorrowed() {
    if (borrowed) return;
    fetch(`data/state-shade.json?v=${C.version}`).then(r => r.json()).then(j => {
      borrowed = (j.lakes || []).map(([dow, rings]) => {
        const g = { dow, w: 180, s: 90, e: -180, n: -90, rings: [] };
        for (const ring of rings) {
          const m = new Float64Array(ring.length);
          for (let i = 0; i < ring.length; i += 2) {
            const lon = ring[i], lat = ring[i + 1];
            if (lon < g.w) g.w = lon; if (lon > g.e) g.e = lon; if (lat < g.s) g.s = lat; if (lat > g.n) g.n = lat;
            m[i] = lon * Math.PI / 180 * R_MERC; m[i + 1] = Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R_MERC;
          }
          g.rings.push(m);
        }
        return g;
      });
      if (overlays.state && map.hasLayer(overlays.state)) overlays.state.redraw();
    }).catch(() => { /* those lakes stay uncolored until the next visit */ });
  }
  const StateShade = L.GridLayer.extend({
    options: { tileSize: 512, minZoom: 9, updateWhenIdle: true, updateWhenZooming: false, keepBuffer: 2, className: 'fn-relief', zIndex: 1 },
    createTile(coords, done) {
      const canvas = L.DomUtil.create('canvas', 'leaflet-tile');
      const size = this.getTileSize().x;
      canvas.width = canvas.height = size;
      const b = this._tileCoordsToBounds(coords);
      const lakes = borrowed ? borrowed.filter(g => g.e > b.getWest() && g.w < b.getEast() && g.n > b.getSouth() && g.s < b.getNorth()) : [];
      if (!lakes.length) { setTimeout(() => done(null, canvas), 0); return canvas; }
      const sw = L.CRS.EPSG3857.project(b.getSouthWest()), ne = L.CRS.EPSG3857.project(b.getNorthEast());
      const mpp = (ne.x - sw.x) / size;
      const q = new URLSearchParams({ bbox: `${sw.x},${sw.y},${ne.x},${ne.y}`, bboxSR: '3857', imageSR: '3857', size: `${size},${size}`, format: 'png32', noData: '255', noDataInterpretation: 'esriNoDataMatchAll', f: 'image' });
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, size, size);
          // Keep only what lies inside the listed lakes; the saved outlines are simplified to about 35 m, so pad by 60 m a side
          const path = new Path2D();
          for (const g of lakes) for (const r of g.rings) {
            for (let i = 0; i < r.length; i += 2) { const x = (r[i] - sw.x) / mpp, y = (ne.y - r[i + 1]) / mpp; if (i) path.lineTo(x, y); else path.moveTo(x, y); }
            path.closePath();
          }
          const keep = document.createElement('canvas'); keep.width = keep.height = size;
          const k = keep.getContext('2d'); k.fillStyle = k.strokeStyle = '#000'; k.lineJoin = 'round';
          k.lineWidth = Math.max(4, 120 / (mpp * Math.cos(b.getCenter().lat * Math.PI / 180)));
          k.fill(path); k.stroke(path);
          ctx.globalCompositeOperation = 'destination-in';
          ctx.drawImage(keep, 0, 0);
        } catch (e) { /* leave the tile as drawn */ }
        done(null, canvas);
      };
      img.onerror = () => done(null, canvas);
      img.src = `${C.gis.relief}/exportImage?${q.toString()}`;
      return canvas;
    }
  });

  const mapLayer = id => ({ type: 'mapLayer', mapLayerId: id });

  function depthDef() {
    const { depthMin, depthMax } = settings;
    if (depthMin <= 0 && depthMax >= 999) return null;
    return `abs_depth >= ${depthMin} AND abs_depth <= ${depthMax}`;
  }

  function contourLayers(zoom) {
    const def = depthDef();
    const z = zoom || C.map.contourMinZoom;
    const layers = [];
    layers.push({
      id: 11, source: mapLayer(1),
      drawingInfo: { renderer: { type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSNull', outline: sls([255, 255, 255, 190], z >= 12 ? 1.2 : 0.8) } } }
    });
    if (def) layers.push({ id: 12, source: mapLayer(0), drawingInfo: { renderer: { type: 'simple', symbol: sls([200, 220, 240, 90], 0.8) } } });
    const colored = {
      id: 14, source: mapLayer(0),
      drawingInfo: {
        renderer: {
          type: 'classBreaks', field: 'abs_depth', minValue: 0,
          classBreakInfos: C.depthBands.map(b => ({ classMaxValue: b.max, symbol: sls([...b.rgb, 255], z >= 12 ? 1.5 : 1.1) }))
        }
      }
    };
    if (def) colored.definitionExpression = def;
    // Dark casing under the colored lines only once zoomed in (it doubles the server's drawing work)
    if (z >= 12) {
      const casing = { id: 13, source: mapLayer(0), drawingInfo: { renderer: { type: 'simple', symbol: sls([6, 18, 36, 180], 3.2) } } };
      if (def) casing.definitionExpression = def;
      layers.push(casing);
    }
    layers.push(colored);
    // Depth numbers ride along in the same request from zoom 13 (no separate label layer / request)
    if (settings.labels && z >= C.map.labelMinZoom) layers.push(...labelLayers());
    return layers;
  }

  function labelLayers() {
    const def = depthDef();
    const l = {
      id: 15, source: mapLayer(0),
      drawingInfo: {
        renderer: { type: 'simple', symbol: sls([0, 0, 0, 0], 0) },
        showLabels: true,
        labelingInfo: [{
          labelExpression: '[abs_depth]',
          labelPlacement: 'esriServerLinePlacementCenterAlong',
          symbol: {
            type: 'esriTS', color: [255, 255, 255, 255], haloColor: [6, 18, 36, 255], haloSize: 1.5,
            font: { family: 'Arial', size: 9, weight: 'bold' }
          },
          minScale: 0, maxScale: 0
        }]
      }
    };
    if (def) l.definitionExpression = def;
    return [l];
  }

  // How much of the map the bottom sheet covers on a phone (0 when the sheet is closed or on desktop)
  function sheetCover() {
    if (!window.matchMedia('(max-width: 899px)').matches) return 0;
    const sheetEl = document.getElementById('sheet'), app = document.getElementById('app');
    if (!sheetEl || (app && app.classList.contains('panel-closed'))) return 0;
    // Where the sheet is headed, not where its slide animation happens to be right now
    const off = parseFloat(sheetEl.style.getPropertyValue('--off'));
    const visible = isNaN(off) ? window.innerHeight - sheetEl.getBoundingClientRect().top : sheetEl.getBoundingClientRect().height - off;
    return Math.max(0, Math.min(window.innerHeight * 0.55, visible));
  }
  // Popup auto-pan padding so popups land clear of the search bar, the tool stack and the sheet
  function padOpts() {
    const mobile = window.matchMedia('(max-width: 899px)').matches;
    const mapRect = map.getContainer().getBoundingClientRect();
    const tb = document.querySelector('.topbar'), fabs = document.querySelector('.fabs'), app = document.getElementById('app');
    const top = (mobile || (app && app.classList.contains('panel-closed'))) && tb ? tb.getBoundingClientRect().bottom - mapRect.top + 10 : 14;
    const right = fabs && fabs.offsetParent ? Math.max(14, mapRect.right - fabs.getBoundingClientRect().left + 10) : 14;
    return { tl: L.point(14, top), br: L.point(right, sheetCover() + 14) };
  }
  function init(el) {
    // Open where the map was last left; the very first time, open on Dassel
    const saved = U.store.get(C.storageKeys.view, null);
    const start = saved && isFinite(saved.lat) && isFinite(saved.lon) && isFinite(saved.zoom) ? { center: [saved.lat, saved.lon], zoom: saved.zoom } : { center: C.map.center, zoom: C.map.zoom };
    map = L.map(el, {
      center: start.center, zoom: start.zoom, minZoom: C.map.minZoom, maxZoom: C.map.maxZoom,
      zoomControl: false, attributionControl: true, worldCopyJump: false,
      zoomSnap: 0.5, wheelDebounceTime: 60, inertiaDeceleration: 2500, fadeAnimation: false, markerZoomAnimation: false
    });
    map.attributionControl.setPrefix('');
    // Every popup (pins, landings, depth taps) gets nudged into the part of the map that is actually visible
    map.on('popupopen', e => {
      const p = e.popup; if (!p || !p.options.autoPan) return;
      const o = padOpts();
      p.options.autoPanPaddingTopLeft = o.tl; p.options.autoPanPaddingBottomRight = o.br;
      if (typeof p._adjustPan === 'function') p._adjustPan();
    });

    const fast = { maxZoom: 19, updateWhenZooming: false, keepBuffer: 3 };
    base.sat = L.layerGroup([
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', Object.assign({ attribution: 'Imagery © Esri' }, fast)),
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', Object.assign({ opacity: 0.9 }, fast))
    ]);
    const aerial = new AerialLayer(C.gis.aerial, { layers: 'fsa2025', format: 'image/jpeg', version: '1.1.1', tileSize: 512, maxZoom: 19, updateWhenZooming: false, keepBuffer: 2, attribution: 'Air photos: MnGeo, USDA FSA' });
    if (L.Browser.retina) aerial.wmsParams.width = aerial.wmsParams.height = 1024;   // photos are sharp enough to use the extra pixels
    base.aerial = L.layerGroup([aerial, L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', Object.assign({ opacity: 0.85 }, fast))]);
    base.topo = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Topo © Esri' });
    base.street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' });
    base.dark = L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { maxZoom: 19, subdomains: 'abcd', attribution: '© OpenStreetMap, © CARTO' });

    overlays.relief = new DepthFill({ opacity: settings.opacity });
    overlays.state = new StateShade({ opacity: settings.opacity });
    overlays.contours = new DynamicLayer(C.gis.bathy, { zIndex: 5, minZoom: C.map.contourMinZoom, opacity: 1, renderScale: 1.5, params: z => ({ dynamicLayers: contourLayers(z) }) });
    overlays.fine = new FineDepth({ mode: 'lines', zIndex: 3, minZoom: 15 });
    overlays.slope = new FineDepth({ mode: 'slope', zIndex: 6, minZoom: 12, className: 'fn-slope' });
    overlays.outlines = new DynamicLayer(C.gis.bathy, {
      zIndex: 4, minZoom: 8, maxZoom: C.map.contourMinZoom - 1, renderScale: 1, format: 'png8',
      params: { dynamicLayers: [{ id: 21, source: mapLayer(1), drawingInfo: { renderer: { type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSSolid', color: [111, 179, 236, 70], outline: sls([200, 230, 255, 220], 1) } } } }] }
    });

    accessGroup = L.layerGroup().addTo(map);
    locateGroup = L.layerGroup().addTo(map);
    pinsGroup = L.layerGroup().addTo(map);
    structGroup = L.layerGroup();
    labelGroup.addTo(map);
    landingGroup.addTo(map);
    applySettings();
    map.on('moveend zoomend', scheduleLabels);
    map.on('moveend zoomend', refreshLandings);
    setTimeout(loadBorrowed, 300);   // the short list of lakes that still need the DNR's own picture (one small file)
    setTimeout(loadLandings, 600);   // after the first paint: two small requests, kept on the device for a week
    scheduleLabels();
    let viewTimer = null;
    map.on('moveend', () => { clearTimeout(viewTimer); viewTimer = setTimeout(() => { const c = map.getCenter(); U.store.set(C.storageKeys.view, { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), zoom: map.getZoom() }); }, 400); });

    map.on('click', e => { for (const fn of listeners.tap) fn(e.latlng); });
    // Right-click on desktop, long-press on touch screens
    map.on('contextmenu', e => { for (const fn of listeners.hold) fn(e.latlng); });
    map.on('zoomend moveend', () => { for (const fn of listeners.zoom) fn(map.getZoom()); });
    return map;
  }

  function applySettings() {
    for (const k of Object.keys(base)) if (map.hasLayer(base[k])) map.removeLayer(base[k]);
    (base[settings.basemap] || base.sat).addTo(map);
    map.getContainer().classList.toggle('basemap-light', settings.basemap === 'street' || settings.basemap === 'topo');
    const want = { outlines: true, relief: settings.relief, state: settings.relief, contours: settings.contours, fine: !!settings.fine, slope: !!settings.dropoffs };
    for (const [k, on] of Object.entries(want)) {
      const l = overlays[k];
      if (on && !map.hasLayer(l)) l.addTo(map);
      if (!on && map.hasLayer(l)) map.removeLayer(l);
    }
    overlays.relief.setOpacity(settings.opacity);
    overlays.state.setOpacity(settings.opacity);
    if (accessGroup) accessGroup.bringToFront && accessGroup.bringToFront();
    syncRadar();
    if (structGroup) { if (settings.structure !== false && !map.hasLayer(structGroup)) structGroup.addTo(map); if (settings.structure === false && map.hasLayer(structGroup)) map.removeLayer(structGroup); }
    U.store.set(C.storageKeys.layers, Object.assign({}, settings, { radar: false }));
  }

  /* ---------- weather radar: NWS NEXRAD composite, tiles by Iowa State Mesonet, new frame every 5 minutes ---------- */
  const RADAR_FRAMES = ['-m25m', '-m20m', '-m15m', '-m10m', '-m05m', ''];   // 25 minutes ago ... now
  const radar = { layers: [], frames: 0, timer: 0, refresh: 0, idx: 0 };
  const radarUrl = sfx => `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913${sfx}/{z}/{x}/{y}.png?t={t}`;
  function stopRadar() {
    clearTimeout(radar.timer); clearInterval(radar.refresh); radar.timer = 0; radar.refresh = 0;
    for (const l of radar.layers) if (map.hasLayer(l)) map.removeLayer(l);
    radar.layers = []; radar.frames = 0; radar.idx = 0;
  }
  function radarTick() {
    const n = radar.layers.length; if (!n) return;
    radar.layers.forEach((l, i) => l.setOpacity(i === radar.idx ? 0.72 : 0));
    const last = radar.idx === n - 1;
    radar.idx = (radar.idx + 1) % n;
    radar.timer = setTimeout(radarTick, last ? 1600 : 650);   // hold on the latest frame
  }
  function syncRadar() {
    if (!settings.radar) { stopRadar(); return; }
    const frames = settings.radarLoop !== false ? RADAR_FRAMES : [''];
    if (radar.frames !== frames.length) {
      stopRadar();
      if (!map.getPane('radar')) { map.createPane('radar'); map.getPane('radar').style.zIndex = 430; map.getPane('radar').style.pointerEvents = 'none'; }
      radar.layers = frames.map(sfx => L.tileLayer(radarUrl(sfx), { pane: 'radar', opacity: 0, maxNativeZoom: 12, maxZoom: 19, updateWhenZooming: false, keepBuffer: 2, t: () => Math.floor(Date.now() / 300000), attribution: 'Radar: NWS NEXRAD via IEM' }).addTo(map));
      radar.frames = frames.length; radar.idx = frames.length - 1;
      radar.refresh = setInterval(() => radar.layers.forEach(l => l.redraw()), 5 * 60 * 1000);
    }
    clearTimeout(radar.timer);
    if (frames.length === 1) radar.layers[0].setOpacity(0.72);
    else radarTick();
  }

  function update(patch) {
    const redraw = ('depthMin' in patch) || ('depthMax' in patch) || ('labels' in patch);
    const redrawFine = ('depthMin' in patch) || ('depthMax' in patch) || ('fine' in patch) || ('dropoffs' in patch) || ('contours' in patch);
    Object.assign(settings, patch);
    applySettings();
    if (redraw) overlays.contours.redraw();
    if (redrawFine) for (const k of ['fine', 'slope']) if (map.hasLayer(overlays[k])) overlays[k].redraw();
    if ((('depthMin' in patch) || ('depthMax' in patch)) && map.hasLayer(overlays.relief)) overlays.relief.redraw();
    if ('landings' in patch) renderLandings();
    if ('aerialYear' in patch && map.hasLayer(base.aerial)) base.aerial.eachLayer(l => { if (l.wmsParams) l.redraw(); });
    if ('names' in patch) renderLabels();
  }

  /* ---------- lake name labels (DNR hydrography; big, readable, tappable) ---------- */
  const labelGroup = L.layerGroup();
  const labelCache = new Map();            // lake id -> { dow, name, acres, lat, lon }
  let labelFetched = null, labelTimer = null, labelReq = 0;
  const labelMinAcres = z => (z >= 15 ? 2 : z >= 14 ? 5 : z >= 13 ? 12 : z >= 12 ? 40 : 120);
  let currentDow = null, currentLake = null;
  // UTM zone 15N (the DNR's native projection) -> WGS84, for the per-lake center points the layer carries
  function utmToLatLng(x, y, zone = 15) {
    const a = 6378137, e2 = 0.00669438, k0 = 0.9996, ep2 = e2 / (1 - e2);
    const xm = x - 500000, M = y / k0;
    const mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 * e2 * e2 / 256));
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    const phi1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu);
    const sin1 = Math.sin(phi1), cos1 = Math.cos(phi1), tan1 = Math.tan(phi1);
    const N1 = a / Math.sqrt(1 - e2 * sin1 * sin1), T1 = tan1 * tan1, C1 = ep2 * cos1 * cos1;
    const R1 = a * (1 - e2) / Math.pow(1 - e2 * sin1 * sin1, 1.5), D = xm / (N1 * k0);
    const lat = phi1 - (N1 * tan1 / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
    const lon0 = ((zone - 1) * 6 - 180 + 3) * Math.PI / 180;
    const lon = lon0 + (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / cos1;
    return { lat: lat * 180 / Math.PI, lng: lon * 180 / Math.PI };
  }
  function scheduleLabels() { clearTimeout(labelTimer); labelTimer = setTimeout(updateLabels, 180); }
  async function updateLabels() {
    const z = map.getZoom();
    if (z < C.map.nameMinZoom || !settings.names) { renderLabels(); return; }   // only the selected lake's chip
    const view = map.getBounds(), minAcres = labelMinAcres(z);
    if (labelFetched && labelFetched.bounds.contains(view) && labelFetched.minAcres <= minAcres) { renderLabels(); return; }
    const b = view.pad(0.7);
    const my = ++labelReq;
    const env = { xmin: b.getWest(), ymin: b.getSouth(), xmax: b.getEast(), ymax: b.getNorth(), spatialReference: { wkid: 4326 } };
    const where = `acres >= ${minAcres} AND sub_flag = 'N' AND wb_class = 'Lake or Pond' AND pw_basin_name IS NOT NULL AND pw_basin_name NOT LIKE 'Unnamed%'`;
    const url = `${C.gis.hydro}/1/query?geometry=${encodeURIComponent(JSON.stringify(env))}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&where=${encodeURIComponent(where)}&outFields=dowlknum,pw_basin_name,acres,center_utm_x,center_utm_y&returnGeometry=false&resultRecordCount=600&f=json`;
    try {
      const d = await fetch(url).then(r => r.json());
      if (my !== labelReq) return;
      for (const f of d.features || []) {
        const a = f.attributes;
        if (a.center_utm_x == null || a.center_utm_y == null || !a.pw_basin_name) continue;
        const ll = utmToLatLng(a.center_utm_x, a.center_utm_y);
        const key = a.dowlknum || `${a.pw_basin_name}@${ll.lat.toFixed(3)},${ll.lng.toFixed(3)}`;
        labelCache.set(key, { dow: a.dowlknum, name: a.pw_basin_name, acres: a.acres || 0, lat: ll.lat, lon: ll.lng });
      }
      labelFetched = { bounds: b, minAcres };
    } catch (e) { /* offline or server hiccup: keep whatever names we already have */ }
    renderLabels();
  }
  const FISH = '<svg viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M1.5 6.8l4.9 4.1C8.5 8 11.5 6.3 14.8 6.3c3.3 0 6 2 7.7 5.700-1.700 3.700-4.400 5.700-7.700 5.700-3.300 0-6.300-1.700-8.400-4.600l-4.900 4.100c.9-1.8 1.400-3.500 1.400-5.200S2.400 8.600 1.500 6.800zM17.300 10.100a1.150 1.150 0 1 0 0 2.300 1.150 1.150 0 0 0 0-2.300z"/></svg>';
  function renderLabels() {
    labelGroup.clearLayers();
    const z = map.getZoom();
    const showAll = z >= C.map.nameMinZoom && settings.names;
    if (!showAll && !currentLake) return;
    const view = map.getBounds().pad(0.15), minA = labelMinAcres(z);
    const size = z >= 14 ? 'lg' : z >= 12 ? 'md' : 'sm';
    const pxW = size === 'lg' ? 9 : size === 'md' ? 8 : 7.4, pxH = 38;
    const sameLake = l => currentDow && l.dow && U.dowPrefix(l.dow) === U.dowPrefix(currentDow);
    // The selected lake always gets its chip (even zoomed out or with names switched off) and is placed first so nothing crowds it out
    const cands = [];
    if (currentLake && currentLake.lat != null) {
      const hit = [...labelCache.values()].find(sameLake);
      cands.push({ dow: currentLake.id, name: currentLake.name, lat: hit ? hit.lat : currentLake.lat, lon: hit ? hit.lon : currentLake.lon, current: true });
    }
    if (showAll) cands.push(...[...labelCache.values()].filter(l => l.acres >= minA && view.contains([l.lat, l.lon]) && !/^unnamed/i.test(l.name) && !sameLake(l)).sort((a, b) => b.acres - a.acres));
    // Landings on screen: a chip that would sit on one slides just above or below it, so both stay readable and tappable
    const ramps = [];
    if (z >= 11) {
      const seenR = new Set();
      for (const s of [...lakeAccess, ...(landings && settings.landings !== false ? landings : [])]) { if (seenR.has(s.oid) || !view.contains([s.lat, s.lon])) continue; seenR.add(s.oid); ramps.push(map.latLngToLayerPoint([s.lat, s.lon])); }
    }
    // Biggest lakes first; skip a name whose chip would overlap one already placed
    const placed = [];
    for (const l of cands) {
      const p = map.latLngToLayerPoint([l.lat, l.lon]);
      const w0 = Math.min(215, l.name.length * pxW + (l.dow ? 48 : 16) + 18);
      let hit = null;
      for (const q of ramps) if (Math.abs(q.x - p.x) < w0 / 2 + 14 && Math.abs(q.y - p.y) < 30 && (!hit || Math.abs(q.y - p.y) < Math.abs(hit.y - p.y))) hit = q;
      if (hit) p.y = hit.y >= p.y ? hit.y - 31 : hit.y + 31;
      const w = Math.min(215, l.name.length * pxW + (l.dow ? 48 : 16) + (l.dow && landingDows.has(U.dowPrefix(l.dow)) ? 18 : 0));
      if (!l.current && placed.some(q => Math.abs(q.x - p.x) < (q.w + w) / 2 && Math.abs(q.y - p.y) < pxH)) continue;
      placed.push({ x: p.x, y: p.y, w });
      const badge = l.dow ? `<i class="bd">${FISH}</i>` : '';
      const ramp = l.dow && landingDows.has(U.dowPrefix(l.dow)) ? `<i class="rp" title="Public landing">${BOAT}</i>` : '';
      const m = L.marker(hit ? map.layerPointToLatLng(p) : [l.lat, l.lon], {
        icon: L.divIcon({ className: `lake-label ${size}${l.current ? ' current' : ''}${l.dow ? '' : ' nobadge'}`, html: `<div class="ll">${badge}<span>${U.esc(l.name)}</span>${ramp}</div>`, iconSize: [0, 0], iconAnchor: [0, 0] }),
        interactive: !!l.dow, keyboard: false, zIndexOffset: l.current ? 300 : -200, title: l.dow ? `${l.name} — tap for lake info` : l.name
      });
      if (l.dow) m.on('click', () => { for (const fn of listeners.label) fn(l); });
      labelGroup.addLayer(m);
    }
  }

  let fitCount = 0;
  function showLake(lake, { fit = true } = {}) {
    currentDow = lake ? lake.id : null; currentLake = lake || null;   // the selected lake is marked by its own bright chip
    if (labelGroup) renderLabels();
    if (!lake || lake.lat == null) return;
    if (fit) {
      // On phones the bottom sheet covers part of the map: keep the lake in the visible part
      const bottomPad = sheetCover();
      // The first fit after page load jumps straight there (fastest, and immune to paused animation frames); later ones glide
      const animate = fitCount++ > 0;
      if (lake.bbox) {
        const [w, s, e, n] = lake.bbox;
        map.fitBounds([[s, w], [n, e]], { paddingTopLeft: [30, 80], paddingBottomRight: [30, bottomPad + 30], maxZoom: 14, animate });
      } else map.setView([lake.lat, lake.lon], 12, { animate });
    }
  }

  /* ---------- public landings: every DNR water access in view, plus the open lake's own ---------- */
  const BOAT = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M2.5 14h19l-2.6 4.6a1.6 1.6 0 0 1-1.4.8H6.300a1.600 1.600 0 0 1-1.400-.8zM8 12.500V8.400c0-.5.400-.9.900-.9h3.900c.300 0 .600.150.750.400l2.850 4.600z"/></svg>';
  const CANOE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M2.5 12.500c3 3.400 16 3.400 19 0"/><path d="M8 6l8 12"/></svg>';
  const landingGroup = L.layerGroup();
  let landings = null, landingDows = new Set(), lakeAccessIds = new Set();
  const landingIcon = (s, size, cur) => L.divIcon({ className: `ramp-pin ${size}${cur ? ' current' : ''}${/carry/i.test(s.launch || '') ? ' carry' : ''}`, html: `<div class="ramp">${/carry/i.test(s.launch || '') ? CANOE : BOAT}</div>`, iconSize: [0, 0], iconAnchor: [0, 0] });
  function landingPopup(s) {
    const facts = [s.launch, s.surface, s.ramps ? `${s.ramps} ramp${s.ramps === 1 ? '' : 's'}` : null, s.docks ? `${s.docks} dock${s.docks === 1 ? '' : 's'}` : null, s.trailerSpaces ? `${s.trailerSpaces} trailer spots` : null].filter(Boolean).join(' · ');
    const dow = s.dow && /^\d{8}$/.test(s.dow) ? U.dowParent(s.dow) : null;
    return `<div class="pin-popup"><div class="pp-name">${U.esc(s.name || 'Public water access')}</div>
      <div class="pp-meta">${s.lakeName ? U.esc(s.lakeName) + ' · ' : ''}public landing${s.admin ? ' · ' + U.esc(s.admin) : ''}</div>
      ${facts ? `<div class="pp-notes">${U.esc(facts)}</div>` : ''}
      <div class="pp-actions">${dow ? `<button class="btn small" data-action="open-lake" data-id="${dow}">Lake info</button>` : ''}<a class="btn small ghost" href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}" target="_blank" rel="noopener">Directions ↗</a></div></div>`;
  }
  const landingMarker = (s, size, cur) => { const m = L.marker([s.lat, s.lon], { icon: landingIcon(s, size, cur), zIndexOffset: cur ? 120 : 60, title: s.name || 'Public landing' }); m.bindPopup(landingPopup(s), { maxWidth: 270 }); return m; };
  const landingSize = z => (z >= 13 ? 'lg' : z >= 11 ? 'md' : 'sm');
  let lakeAccess = [];
  function showAccess(sites) {                                       // the open lake's landings: always drawn, a little bolder
    lakeAccess = sites || []; lakeAccessIds = new Set(lakeAccess.map(s => s.oid));
    accessGroup.clearLayers();
    const size = landingSize(map.getZoom());
    for (const s of lakeAccess) accessGroup.addLayer(landingMarker(s, size === 'sm' ? 'md' : size, true));
    renderLandings();
  }
  function renderLandings() {
    landingGroup.clearLayers();
    const z = map.getZoom();
    if (!landings || settings.landings === false || z < 9) return;
    const view = map.getBounds().pad(0.12), size = landingSize(z);
    for (const s of landings) { if (lakeAccessIds.has(s.oid) || !view.contains([s.lat, s.lon])) continue; landingGroup.addLayer(landingMarker(s, size, false)); }
  }
  let landingZoom = -1;
  function refreshLandings() {
    const size = landingSize(map.getZoom());
    if (size !== landingZoom && lakeAccess.length) { landingZoom = size; accessGroup.clearLayers(); for (const s of lakeAccess) accessGroup.addLayer(landingMarker(s, size === 'sm' ? 'md' : size, true)); }
    renderLandings();
  }
  function loadLandings() {
    FN.dnr.allAccess().then(list => { landings = list; landingDows = new Set(list.filter(s => s.dow).map(s => U.dowPrefix(s.dow))); renderLandings(); renderLabels(); }).catch(() => { /* offline: the open lake's own landings still show */ });
  }

  function flyTo(lat, lon, zoom) {
    const z = zoom || Math.max(map.getZoom(), 14);
    try { map.flyTo([lat, lon], z, { duration: 0.8 }); } catch (e) { map.setView([lat, lon], z, { animate: false }); }
  }

  /* ---------- waypoints (pins) ---------- */
  function pinIcon(color) {
    return L.divIcon({
      className: 'wp-pin',
      html: `<div class="wp" style="--c:${color || '#ffb454'}"><svg viewBox="0 0 24 24"><path d="M12 1.5a7.5 7.5 0 0 0-7.5 7.5c0 5.6 7.5 13.5 7.5 13.5S19.5 14.6 19.5 9A7.5 7.5 0 0 0 12 1.5z"/><circle cx="12" cy="9" r="2.8"/></svg></div>`,
      iconSize: [30, 38], iconAnchor: [15, 37], popupAnchor: [0, -34]
    });
  }
  // Keeps existing markers (and any open popup) when only properties change
  function renderPins(pins, popupHtml) {
    const ids = new Set(pins.map(p => p.id));
    for (const [id, m] of pinMarkers) if (!ids.has(id)) { pinsGroup.removeLayer(m); pinMarkers.delete(id); }
    for (const p of pins) {
      let m = pinMarkers.get(p.id);
      if (!m) {
        m = L.marker([p.lat, p.lon], { icon: pinIcon(p.color), zIndexOffset: 600, title: p.name });
        m.bindPopup('', { maxWidth: 280, autoPanPaddingTopLeft: [12, 72], autoPanPaddingBottomRight: [80, 12] });   // keep clear of the search bar and tool stack
        m.on('popupopen', () => m.setPopupContent(m._fnPopup(m._fnPin)));   // fresh catch tally every time it opens
        pinsGroup.addLayer(m); pinMarkers.set(p.id, m);
      } else {
        m.setLatLng([p.lat, p.lon]);
        if (m._fnColor !== p.color) m.setIcon(pinIcon(p.color));
      }
      m._fnColor = p.color; m._fnPin = p; m._fnPopup = popupHtml;
      m.setPopupContent(popupHtml(p));
    }
  }
  function openPin(id, zoom) {
    const m = pinMarkers.get(id);
    if (!m) return;
    const ll = m.getLatLng(), z = Math.max(map.getZoom(), zoom || 13);
    const open = () => m.openPopup();
    if (map.getCenter().distanceTo(ll) > 5 || map.getZoom() !== z) {
      map.once('moveend', open);
      try { map.flyTo(ll, z, { duration: 0.6 }); }
      catch (e) { map.off('moveend', open); map.setView(ll, z, { animate: false }); open(); }   // a map that has no size yet (app opened in the background) cannot animate
    }
    else open();
  }
  function setPlaceMode(on) { map.getContainer().classList.toggle('placing', !!on); }

  /* ---------- structure spots found on the open lake (numbered, colored by kind) ---------- */
  const structMarkers = new Map();
  function showStructure(items, popupHtml) {
    structGroup.clearLayers(); structMarkers.clear();
    for (const it of items || []) {
      const m = L.marker([it.lat, it.lon], { icon: L.divIcon({ className: 'st-pin', html: `<div class="st" style="--c:${it.color}"><b>${it.n}</b></div>`, iconSize: [26, 26], iconAnchor: [13, 13] }), zIndexOffset: 450, title: `${it.name} · ${it.depth} ft` });
      m.bindPopup(popupHtml(it), { maxWidth: 270 });
      structGroup.addLayer(m); structMarkers.set(it.n, m);
    }
  }
  function openStructure(n) {
    const m = structMarkers.get(n); if (!m) return;
    if (settings.structure === false) update({ structure: true });
    const ll = m.getLatLng(), z = Math.max(map.getZoom(), 15);
    const open = () => m.openPopup();
    if (map.getCenter().distanceTo(ll) > 5 || map.getZoom() !== z) { map.once('moveend', open); try { map.flyTo(ll, z, { duration: 0.6 }); } catch (e) { map.off('moveend', open); map.setView(ll, z, { animate: false }); open(); } }
    else open();
  }
  function closePopups() { map.closePopup(); }

  function locate() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Geolocation is not supported on this device.'));
      navigator.geolocation.getCurrentPosition(pos => {
        const { latitude: lat, longitude: lon, accuracy } = pos.coords;
        locateGroup.clearLayers();
        L.circle([lat, lon], { radius: Math.min(accuracy, 500), color: '#58d1ff', weight: 1, fillOpacity: 0.12 }).addTo(locateGroup);
        L.circleMarker([lat, lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#1e90ff', fillOpacity: 1 }).addTo(locateGroup);
        resolve({ lat, lon, accuracy });
      }, err => reject(err), { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
    });
  }

  function popup(latlng, html) {
    L.popup({ closeButton: true, autoPan: true, maxWidth: 260 }).setLatLng(latlng).setContent(html).openOn(map);
  }

  const onTap = fn => listeners.tap.push(fn);
  const onZoom = fn => listeners.zoom.push(fn);
  const onHold = fn => listeners.hold.push(fn);
  const onLabel = fn => listeners.label.push(fn);
  // Closest named lake we know about (from the name labels fetched for the current area)
  function nearestLakeName(lat, lon, maxMeters = 4000) {
    let best = null, bestD = Infinity;
    for (const l of labelCache.values()) {
      const d = map.distance([lat, lon], [l.lat, l.lon]);
      if (d < bestD) { bestD = d; best = l; }
    }
    return best && bestD <= maxMeters ? best : null;
  }
  const getMap = () => map;
  const getSettings = () => settings;

  return { init, update, showLake, showAccess, showStructure, openStructure, demScale: () => demK, flyTo, locate, popup, onTap, onZoom, onHold, onLabel, getMap, getSettings, DEFAULTS, renderPins, openPin, setPlaceMode, closePopups, utmToLatLng, nearestLakeName };
})();
