/* Fish Nasty — structure finder: reads the bottom shape of one lake from the DNR depth surface and picks out
   humps, holes, points, inside turns, saddles, sharp breaks and flats.

   It works from the same depth raster the 1-ft contours use (a gray picture decoded back into feet), pulled once for the
   whole lake and masked to that lake's outline. Everything here is a reading of the DNR's survey, mostly 5-ft contours, so
   a feature too small to bend a contour will not show up. Treat the results as places to check, not guarantees. */
window.FN = window.FN || {};

FN.structure = (() => {
  const C = FN.config;
  const cache = new Map();
  const FT = 0.3048, ACRE = 4046.86;

  const TYPES = {
    hump:  { name: 'Hump',        color: '#ffb454', order: 1 },
    point: { name: 'Point',       color: '#6cf0bd', order: 2 },
    turn:  { name: 'Inside turn', color: '#58d1ff', order: 3 },
    saddle:{ name: 'Saddle',      color: '#c58bff', order: 4 },
    brk:   { name: 'Sharp break', color: '#ff6b6b', order: 5 },
    flat:  { name: 'Flat',        color: '#9fe3a0', order: 6 },
    hole:  { name: 'Hole',        color: '#7aa2ff', order: 7 }
  };

  function loadPixels(url, w, h) {
    return new Promise((resolve, reject) => {
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0, w, h);
          resolve(ctx.getImageData(0, 0, w, h).data);
        } catch (e) { reject(e); }
      };
      img.onerror = () => reject(new Error('The depth data did not load'));
      img.src = url;
    });
  }

  // A tiny binary heap of cell indexes ordered by key[]: sign +1 pops the smallest first, -1 the largest
  function heapOf(key, sign) {
    const a = [];
    return {
      get size() { return a.length; },
      push(i) { a.push(i); let c = a.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (sign * (key[a[c]] - key[a[p]]) >= 0) break; const t = a[c]; a[c] = a[p]; a[p] = t; c = p; } },
      pop() {
        const top = a[0], last = a.pop();
        if (a.length) { a[0] = last; let p = 0; for (;;) { const l = 2 * p + 1, r = l + 1; let m = p; if (l < a.length && sign * (key[a[l]] - key[a[m]]) < 0) m = l; if (r < a.length && sign * (key[a[r]] - key[a[m]]) < 0) m = r; if (m === p) break; const t = a[p]; a[p] = a[m]; a[m] = t; p = m; } }
        return top;
      }
    };
  }

  async function analyze(lake) {
    if (!lake || !lake.bbox) throw new Error('This lake has no outline to work from.');
    if (cache.has(lake.id)) return cache.get(lake.id);

    // ---- the lake's depth grid ----
    const [w0, s0, e0, n0] = lake.bbox;
    const sw = L.CRS.EPSG3857.project(L.latLng(s0, w0)), ne = L.CRS.EPSG3857.project(L.latLng(n0, e0));
    const padX = (ne.x - sw.x) * 0.04 + 30, padY = (ne.y - sw.y) * 0.04 + 30;
    const x0 = sw.x - padX, x1 = ne.x + padX, y0 = sw.y - padY, y1 = ne.y + padY;
    const cosLat = Math.cos(((s0 + n0) / 2) * Math.PI / 180);
    const longGround = Math.max(x1 - x0, y1 - y0) * cosLat;
    const longCells = Math.max(160, Math.min(640, Math.ceil(longGround / 8)));     // about 8 m cells on small lakes, coarser on big water
    const cm = Math.max(x1 - x0, y1 - y0) / longCells;                              // mercator metres per cell
    const W = Math.max(8, Math.round((x1 - x0) / cm)), H = Math.max(8, Math.round((y1 - y0) / cm));
    const g = cm * cosLat;                                                          // ground metres per cell
    const common = { bbox: `${x0},${y0},${x0 + W * cm},${y0 + H * cm}`, bboxSR: '3857', imageSR: '3857', size: `${W},${H}`, format: 'png32', transparent: 'true', f: 'image' };
    const prefix = String(lake.id).slice(0, 6);
    const maskLayers = [{ id: 31, source: { type: 'mapLayer', mapLayerId: 1 }, definitionExpression: `dowlknum LIKE '${prefix}%'`, drawingInfo: { renderer: { type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSSolid', color: [255, 0, 0, 255], outline: { type: 'esriSLS', style: 'esriSLSNull', color: [0, 0, 0, 0], width: 0 } } } } }];
    const [dem, mask] = await Promise.all([
      loadPixels(`${C.gis.bathy}/export?${new URLSearchParams(Object.assign({ layers: 'show:3' }, common))}`, W, H),
      loadPixels(`${C.gis.bathy}/export?${new URLSearchParams(Object.assign({ dynamicLayers: JSON.stringify(maskLayers) }, common))}`, W, H)
    ]);
    const k = FN.map.demScale ? FN.map.demScale() : 0.412;
    const N = W * H, ok = new Uint8Array(N), raw = new Float32Array(N);
    let count = 0, maxDepth = 0;
    for (let i = 0, p = 0; i < N; i++, p += 4) {
      if (mask[p + 3] > 128 && dem[p + 3] > 200) { ok[i] = 1; raw[i] = dem[p] <= 1 ? 105 : (255 - dem[p]) * k; count++; if (raw[i] > maxDepth) maxDepth = raw[i]; }
    }
    if (count < 60) throw new Error('The DNR has no depth map for this lake, so there is no bottom shape to read.');

    const blur = (src, passes) => {
      let a = src;
      for (let n = 0; n < passes; n++) {
        const out = new Float32Array(N);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = y * W + x; if (!ok[i]) continue;
          let s = 0, c = 0;
          for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= H) continue; for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; if (xx < 0 || xx >= W) continue; const j = yy * W + xx; if (ok[j]) { s += a[j]; c++; } } }
          out[i] = s / c;
        }
        a = out;
      }
      return a;
    };
    const z = blur(raw, 2);                                                         // depths to report
    const zc = blur(raw, Math.max(3, Math.min(9, Math.round((22 / g) * (22 / g) / 0.67))));   // a calmer surface (about 22 m of smoothing) for shape tests

    // distance to shore in cells (two-pass chamfer)
    const dS = new Float32Array(N);
    for (let i = 0; i < N; i++) dS[i] = ok[i] ? 1e6 : 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (!ok[i]) continue; let d = dS[i]; if (x === 0 || y === 0) d = 1; else d = Math.min(d, dS[i - 1] + 1, dS[i - W] + 1, dS[i - W - 1] + 1.4, x < W - 1 ? dS[i - W + 1] + 1.4 : 1); dS[i] = d; }
    for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) { const i = y * W + x; if (!ok[i]) continue; let d = dS[i]; if (x === W - 1 || y === H - 1) d = Math.min(d, 1); else d = Math.min(d, dS[i + 1] + 1, dS[i + W] + 1, dS[i + W + 1] + 1.4, x > 0 ? dS[i + W - 1] + 1.4 : 1); dS[i] = d; }

    const ll = i => { const x = i % W, y = (i - x) / W; const p = L.CRS.EPSG3857.unproject(L.point(x0 + (x + 0.5) * cm, y0 + (H - y - 0.5) * cm)); return { lat: p.lat, lon: p.lng }; };
    const distM = (a, b) => { const ax = a % W, ay = (a - ax) / W, bx = b % W, by = (b - bx) / W; return Math.hypot(ax - bx, ay - by) * g; };
    const ft = v => Math.round(v);
    const feetOf = m => Math.round(m / FT / 10) * 10;
    const items = [];
    const SPACE = 125;                                                              // metres between any two markers: kinds are added most useful first, so the better one keeps the spot
    const clear = i => !items.some(it => distM(it.i, i) < SPACE);
    const add = (type, i, depth, text, score, extra) => { if (type !== 'hole' && !clear(i)) return false; /* the deepest water is always worth marking */ items.push(Object.assign({ type, i, depth: ft(depth), text, score }, ll(i), extra || {})); return true; };

    // ---- humps and holes: how far a high (or low) spot stands clear of everything around it ----
    const seen = new Int32Array(N); let stamp = 0;
    const CAP = 60000;
    function stand(start, sign) {
      stamp++;
      const heap = heapOf(zc, sign); heap.push(start); seen[start] = stamp;
      const top = zc[start]; let worst = top, worstIdx = start, pops = 0; const cells = [];
      while (heap.size && pops < CAP) {
        const i = heap.pop(); pops++;
        if (sign * (zc[i] - top) < -0.05) return { prom: sign * (worst - top), saddle: worstIdx, cells };
        if (sign * (zc[i] - worst) > 0) { worst = zc[i]; worstIdx = i; }
        cells.push(i);
        const x = i % W, y = (i - x) / W;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx, yy = y + dy, j = yy * W + xx;
          const inside = xx >= 0 && xx < W && yy >= 0 && yy < H && ok[j];
          if (!inside) { if (sign > 0) return { prom: sign * (worst - top), saddle: worstIdx, cells, shore: true }; continue; }   // the shore counts as higher ground
          if (seen[j] !== stamp) { seen[j] = stamp; heap.push(j); }
        }
      }
      return { prom: sign * (worst - top), saddle: worstIdx, cells, open: true };
    }
    const R = 3;
    const extreme = (i, sign) => { const x = i % W, y = (i - x) / W; if (x < R || y < R || x >= W - R || y >= H - R) return false; for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { if (!dx && !dy) continue; const j = i + dy * W + dx; if (!ok[j] || sign * (zc[j] - zc[i]) < 0) return false; } return true; };
    const minShore = Math.max(3, 25 / g);
    const humps = [], holes = [];
    for (let i = 0; i < N; i++) {
      if (!ok[i]) continue;
      if (zc[i] >= 2.5 && zc[i] <= 36 && dS[i] >= minShore && extreme(i, 1)) {                     // shallower than everything around it
        const r = stand(i, 1);
        if (r.prom >= 2 && !r.open) humps.push({ i, top: z[i], prom: r.prom, saddle: r.saddle, acres: r.cells.filter(c => zc[c] <= zc[i] + Math.max(1, r.prom * 0.5)).length * g * g / ACRE });
      } else if (zc[i] >= 6 && extreme(i, -1)) {                                    // deeper than everything around it
        const r = stand(i, -1);
        if (r.open || r.prom >= 3) holes.push({ i, bottom: z[i], prom: r.open ? z[i] : r.prom, main: !!r.open });
      }
    }
    humps.sort((a, b) => b.prom - a.prom);
    const apart = (list, min) => { const kept = []; for (const h of list) if (!kept.some(q => distM(q.i, h.i) < min)) kept.push(h); return kept; };   // a flat top or bottom yields several ties: keep one
    const humpList = apart(humps, 90).slice(0, 5);
    for (const h of humpList) {
      const around = ft(h.top + h.prom);
      add('hump', h.i, h.top, `Tops out at ${ft(h.top)} ft with ${around} ft around it${h.acres >= 0.3 ? `, about ${h.acres < 10 ? h.acres.toFixed(1) : Math.round(h.acres)} acres on top` : ''}.`, 100 + h.prom * 4);
    }
    // saddles: the shallowest way off a hump (a ridge the fish can follow)
    for (const h of humpList) {
      const d = distM(h.i, h.saddle);
      if (d < 45 || h.prom < 2.5 || h.prom > 14) continue;
      if (items.filter(it => it.type === 'saddle').length >= 2) break;
      add('saddle', h.saddle, z[h.saddle], `A ${ft(z[h.saddle])} ft ridge leading off the ${ft(h.top)} ft hump, about ${feetOf(d)} ft away.`, 60 + h.prom);
    }

    // ---- points and inside turns: how hard the depth contours bend ----
    // Along a contour, depth rising to both sides means a point reaching out; falling to both sides means a cup cutting in.
    const slope = new Float32Array(N), bend = new Float32Array(N);
    for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
      const i = y * W + x;
      if (!ok[i] || !ok[i - 1] || !ok[i + 1] || !ok[i - W] || !ok[i + W] || !ok[i - W - 1] || !ok[i - W + 1] || !ok[i + W - 1] || !ok[i + W + 1]) continue;
      const dx = (zc[i + 1] - zc[i - 1]) / (2 * g), dy = (zc[i + W] - zc[i - W]) / (2 * g);
      const dxx = (zc[i + 1] - 2 * zc[i] + zc[i - 1]) / (g * g), dyy = (zc[i + W] - 2 * zc[i] + zc[i - W]) / (g * g);
      const dxy = (zc[i + W + 1] - zc[i + W - 1] - zc[i - W + 1] + zc[i - W - 1]) / (4 * g * g);
      const g2 = dx * dx + dy * dy, gm = Math.sqrt(g2);
      slope[i] = gm * FT;                                                           // rise over run
      if (gm * FT >= 0.012) bend[i] = (dxx * dy * dy - 2 * dxy * dx * dy + dyy * dx * dx) / (g2 * gm);   // 1 / radius of the contour's curve, in 1/m; + is a point
    }
    const pick = (sign, type, limit) => {
      const cands = [];
      for (let i = 0; i < N; i++) {
        const b = sign * bend[i];
        if (b < 1 / 110 || Math.min(z[i], zc[i]) < (sign > 0 ? 6 : 8) || zc[i] > (sign > 0 ? 28 : 34) || dS[i] < Math.max(2, 14 / g)) continue;
        cands.push({ i, s: Math.min(b, 1 / 12) * Math.min(1, slope[i] / 0.04) });
      }
      cands.sort((a, b) => b.s - a.s);
      const kept = [];
      for (const c of cands) { if (kept.length >= limit + 3) break; if (kept.some(q => distM(q.i, c.i) < 130) || !clear(c.i)) continue; kept.push(c); }
      let made = 0;
      for (const c of kept) {
        // walk straight downhill about 60 m to say what it runs into
        const i = c.i, x = i % W, y = (i - x) / W;
        const dx = zc[i + 1] - zc[i - 1], dy = zc[i + W] - zc[i - W], m = Math.hypot(dx, dy) || 1;
        let deep = z[i], shal = z[i];
        for (let t = 1; t * g <= 65; t++) {
          const a = Math.round(y + (dy / m) * t) * W + Math.round(x + (dx / m) * t), b2 = Math.round(y - (dy / m) * t) * W + Math.round(x - (dx / m) * t);
          if (a >= 0 && a < N && ok[a]) deep = Math.max(deep, z[a]);
          if (b2 >= 0 && b2 < N && ok[b2]) shal = Math.min(shal, z[b2]);
        }
        if (type === 'turn' && z[i] - shal < 6) continue;                             // a cup only matters when there is a real shelf beside it
        if (type === 'point' && deep - z[i] < 4) continue;                            // and a point when it actually falls away
        const text = type === 'point' ? `The bottom runs out from ${ft(shal)} ft to ${ft(deep)} ft here. The marker sits at ${ft(z[i])} ft.` : `Deep water (${ft(z[i])} ft) cuts in toward shore, right beside the ${ft(shal)} ft shelf.`;
        if (made < limit && add(type, i, z[i], text, 80 + c.s * 2000)) made++;
      }
    };
    pick(1, 'point', 4);
    pick(-1, 'turn', 3);

    // ---- sharp breaks and flats: connected patches of steep or level bottom ----
    const fall = new Float32Array(N);                                               // slope of the lightly smoothed surface: the calm one flattens real drop-offs
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!ok[i] || !ok[i - 1] || !ok[i + 1] || !ok[i - W] || !ok[i + W]) continue;
      fall[i] = Math.hypot(z[i + 1] - z[i - 1], z[i + W] - z[i - W]) / (2 * g) * FT || 1e-6;
    }
    const label = new Int32Array(N);
    const patches = (test, minCells) => {
      label.fill(0); const out = []; let id = 0; const stack = [];
      for (let s = 0; s < N; s++) {
        if (label[s] || !test(s)) continue;
        id++; label[s] = id; stack.push(s); const cells = [];
        while (stack.length) { const i = stack.pop(); cells.push(i); const x = i % W; for (const j of [i - 1, i + 1, i - W, i + W]) { if (j < 0 || j >= N || label[j] || (j === i - 1 && x === 0) || (j === i + 1 && x === W - 1) || !test(j)) continue; label[j] = id; stack.push(j); } }
        if (cells.length >= minCells) out.push(cells);
      }
      return out;
    };
    const range = cells => { const d = cells.map(c => z[c]).sort((a, b) => a - b); return [d[Math.floor(d.length * 0.1)], d[Math.floor(d.length * 0.9)]]; };
    const steep = patches(i => ok[i] && fall[i] >= 0.085, Math.max(6, Math.round(400 / (g * g))))
      .map(cells => { const [a, b] = range(cells); let best = -1; for (const c of cells) if (clear(c) && (best < 0 || fall[c] > fall[best])) best = c; return { cells, a, b, best, s: (b - a) * Math.sqrt(cells.length) }; })
      .filter(p => p.b - p.a >= 6 && p.best >= 0).sort((p, q) => q.s - p.s);
    for (const p of steep) { if (items.filter(it => it.type === 'brk').length >= 2) break; add('brk', p.best, (p.a + p.b) / 2, `A fast drop from ${ft(p.a)} to ${ft(p.b)} ft along roughly ${feetOf(Math.sqrt(p.cells.length) * g * 1.6)} ft of bank.`, 50 + (p.b - p.a)); }
    const lakeAcres = count * g * g / ACRE;
    const flats = patches(i => ok[i] && fall[i] > 0 && fall[i] < 0.008 && z[i] >= 4 && z[i] <= 18, Math.round(Math.max(1.5, lakeAcres * 0.02) * ACRE / (g * g)))
      .sort((p, q) => q.length - p.length).slice(0, 2);
    for (const cells of flats) {
      const [a, b] = range(cells); let cx = 0, cy = 0;
      for (const c of cells) { cx += c % W; cy += Math.floor(c / W); } cx /= cells.length; cy /= cells.length;
      let best = cells[0], bd = 1e9; for (const c of cells) { const d = Math.hypot((c % W) - cx, Math.floor(c / W) - cy); if (d < bd) { bd = d; best = c; } }
      const ac = cells.length * g * g / ACRE;
      add('flat', best, (a + b) / 2, `About ${ac < 10 ? ac.toFixed(1) : Math.round(ac)} acres of level bottom at ${ft(a)}${ft(b) > ft(a) ? `–${ft(b)}` : ''} ft.`, 30 + Math.min(20, ac));
    }

    holes.sort((a, b) => b.bottom - a.bottom);
    const holeList = apart(holes.filter((h, n) => n === 0 || (!h.main && h.prom >= 5)), 260).slice(0, 2);
    holeList.forEach((h, n) => add('hole', h.i, h.bottom, n === 0 ? `The deepest water in the lake, ${ft(h.bottom)} ft${h.bottom >= 104 ? ' or more' : ''}.` : `A separate basin ${ft(h.bottom)} ft deep, ${ft(h.prom)} ft below the sill around it.`, 20 + h.prom));

    items.sort((a, b) => (TYPES[a.type].order - TYPES[b.type].order) || (b.score - a.score));
    items.forEach((it, n) => { it.n = n + 1; it.name = TYPES[it.type].name; it.color = TYPES[it.type].color; delete it.i; });
    const result = { lakeId: lake.id, items, cell: Math.round(g), maxDepth: ft(maxDepth), acres: Math.round(lakeAcres) };
    cache.set(lake.id, result);
    return result;
  }

  return { analyze, TYPES };
})();
