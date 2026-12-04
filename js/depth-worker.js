/* Fish Nasty — depth worker. Runs on a background thread so the map never waits on it: downloads a tile's depth picture,
   turns it into feet, and sends back finished pixels (depth colors, drop-off shading) or line segments (1-ft contours).
   The math lives in depth-core.js, which the page also loads as a fallback for browsers that cannot run this. */
'use strict';
importScripts('depth-core.js' + self.location.search);

let lut = null;
const grids = new Map();   // "url|scale" -> Promise of the decoded grid; the colors and the lines of one tile share it
const KEEP = 28;

function loadGrid(url, G, k) {
  const key = url + '|' + k;
  let p = grids.get(key);
  if (p) return p;
  p = fetch(url, { mode: 'cors', priority: 'high' })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
    .then(b => createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
    .then(bmp => {
      const c = new OffscreenCanvas(G, G), ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, G, G);
      if (bmp.close) bmp.close();
      return self.FNDepth.grid(ctx.getImageData(0, 0, G, G).data, G, k);
    });
  grids.set(key, p);
  p.catch(() => grids.delete(key));   // a failed download may be asked for again
  if (grids.size > KEEP) grids.delete(grids.keys().next().value);
  return p;
}

self.onmessage = e => {
  const m = e.data;
  if (m.lut) { lut = m.lut; return; }
  loadGrid(m.url, m.G, m.k).then(g => {
    const out = { id: m.id, any: g.any, deepest: g.deepest, deepIdx: g.deepIdx }, move = [];
    if (g.any) {
      const o = { N: m.N, M: m.M, G: m.G, groundM: m.groundM, lo: m.lo, hi: m.hi, lut };
      if (m.want === 'fill') { out.rgba = self.FNDepth.fill(g, o); move.push(out.rgba.buffer); }
      else if (m.want === 'slope') { out.rgba = self.FNDepth.slope(g, o); move.push(out.rgba.buffer); }
      else if (m.want === 'lines') { const l = self.FNDepth.lines(g, o); out.minor = l.minor; out.major = l.major; move.push(l.minor.buffer, l.major.buffer); }
    }
    self.postMessage(out, move);
  }).catch(err => self.postMessage({ id: m.id, error: String(err && err.message || err) }));
};
