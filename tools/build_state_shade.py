#!/usr/bin/env python3
"""Find the lakes the app cannot color itself and must borrow the DNR's shaded picture for.

The DNR publishes two things for a mapped lake: a depth surface (bathymetry MapServer, layer 3) and a
colored, shaded picture of it (the shaded relief ImageServer). The app paints its own depth colors from
the surface, so a color means the same depth on every lake (js/map.js, DepthFill). A handful of lakes
have the picture but no surface. This script checks every lake outline against both services and writes
the outlines of those lakes to data/state-shade.json; the app shows the DNR's picture inside them
(js/map.js, StateShade). It also reports how many lakes have a surface but no picture, which is the
reason the app stopped relying on the picture.

Run:  python3 tools/build_state_shade.py        (about 10 minutes, ~4,000 small requests)
"""
import concurrent.futures as cf
import datetime
import json
import math
import os
import struct
import sys
import urllib.parse
import urllib.request
import zlib

BATHY = "https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_dnr/water_lake_bathymetry/MapServer"
RELIEF = "https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_dnr/water_lake_bathy_shaded_relief/ImageServer"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "state-shade.json")
N = 72            # longest side of the check image, in cells
MIN_CELLS = 6     # a lake needs this many cells inside its outline to be judged
HAS = 0.3         # share of a lake's cells a service must cover to count as "has it"
OUTLINE_TOL = 0.0004   # degrees (about 35 m): how far the saved outline may stray from the real shore; js/map.js pads by more


def get(url, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "FishNastyApp/1.0"})
            return urllib.request.urlopen(req, timeout=90).read()
        except Exception:
            if i == tries - 1:
                raise


def png(data):
    """Decode a PNG into (width, height, [(r, g, b, a), ...]) using only the standard library."""
    pos, idat, plte, trns = 8, b"", None, None
    while pos < len(data):
        ln, = struct.unpack(">I", data[pos:pos + 4])
        typ, chunk = data[pos + 4:pos + 8], data[pos + 8:pos + 8 + ln]
        if typ == b"IHDR":
            w, h, _, ct = struct.unpack(">IIBB", chunk[:10])
        elif typ == b"PLTE":
            plte = chunk
        elif typ == b"tRNS":
            trns = chunk
        elif typ == b"IDAT":
            idat += chunk
        pos += 12 + ln
    raw = zlib.decompress(idat)
    bpp = {6: 4, 2: 3, 3: 1, 0: 1}[ct]
    stride, rows, prev, p = w * bpp, [], bytearray(w * bpp), 0
    for _ in range(h):
        f, line = raw[p], bytearray(raw[p + 1:p + 1 + stride])
        p += 1 + stride
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = prev[i]
            c = prev[i - bpp] if i >= bpp else 0
            if f == 1:
                line[i] = (line[i] + a) & 255
            elif f == 2:
                line[i] = (line[i] + b) & 255
            elif f == 3:
                line[i] = (line[i] + ((a + b) >> 1)) & 255
            elif f == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else (b if pb <= pc else c))) & 255
        rows.append(line)
        prev = line
    out = []
    for line in rows:
        for x in range(w):
            if ct == 6:
                out.append(tuple(line[x * 4:x * 4 + 4]))
            elif ct == 2:
                out.append(tuple(line[x * 3:x * 3 + 3]) + (255,))
            elif ct == 3:
                i = line[x]
                out.append((plte[i * 3], plte[i * 3 + 1], plte[i * 3 + 2], trns[i] if trns and i < len(trns) else 255))
            else:
                out.append((line[x], line[x], line[x], 255))
    return w, h, out


def merc(lon, lat):
    return lon * 20037508.34 / 180, math.log(math.tan((90 + lat) * math.pi / 360)) * 20037508.34 / math.pi


def outlines():
    feats, off = [], 0
    while True:
        q = ("where=1%3D1&outFields=dowlknum,lake_name,acres,island&returnGeometry=true&maxAllowableOffset=0.0001"
             f"&geometryPrecision=4&outSR=4326&orderByFields=objectid&resultOffset={off}&resultRecordCount=500&f=json")
        d = json.loads(get(f"{BATHY}/1/query?{q}"))
        fs = d.get("features", [])
        off += len(fs)
        for f in fs:
            rings = [r for r in (f.get("geometry") or {}).get("rings") or [] if len(r) >= 4]
            if rings and f["attributes"].get("island") != "Y":
                feats.append({"dow": f["attributes"]["dowlknum"], "name": f["attributes"]["lake_name"], "acres": f["attributes"].get("acres") or 0, "rings": rings})
        if not fs or not d.get("exceededTransferLimit"):
            return feats


def area(ring):
    """Signed area of a ring given as [[lon, lat], ...] (negative for the clockwise outer rings Esri sends)."""
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:] + ring[:1])) / 2


def simplify(ring, tol):
    """Douglas-Peucker: drop points that sit within tol degrees of the line through their neighbors."""
    keep = [False] * len(ring)
    keep[0] = keep[-1] = True
    stack = [(0, len(ring) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay, bx, by = ring[a][0], ring[a][1], ring[b][0], ring[b][1]
        dx, dy = bx - ax, by - ay
        ln = math.hypot(dx, dy)
        worst, at = 0.0, -1
        for i in range(a + 1, b):
            px, py = ring[i][0] - ax, ring[i][1] - ay
            d = abs(px * dy - py * dx) / ln if ln else math.hypot(px, py)
            if d > worst:
                worst, at = d, i
        if worst > tol:
            keep[at] = True
            stack += [(a, at), (at, b)]
    return [p for p, k in zip(ring, keep) if k]


def outline_for_app(rings):
    """Outer rings only (islands hold no depth cells anyway), simplified. The app pads the shape to cover the difference."""
    big = max(rings, key=lambda r: abs(area(r)))
    sign = area(big) < 0
    out = []
    for r in rings:
        if (area(r) < 0) != sign:
            continue
        r2 = simplify(r, OUTLINE_TOL)
        if len(r2) >= 4:
            out.append([round(v, 4) for p in r2 for v in p[:2]])
    return out


def inside_mask(rings, x0, y1, mpp, w, h):
    """Even-odd scanline fill of the lake's rings (given in lon/lat) onto the check grid."""
    edges = []
    for ring in rings:
        pts = [merc(p[0], p[1]) for p in ring]
        for (ax, ay), (bx, by) in zip(pts, pts[1:] + pts[:1]):
            if ay != by:
                edges.append((ax, ay, bx, by))
    mask = bytearray(w * h)
    for row in range(h):
        y = y1 - (row + 0.5) * mpp
        xs = sorted(ax + (y - ay) * (bx - ax) / (by - ay) for ax, ay, bx, by in edges if (ay <= y < by) or (by <= y < ay))
        for k in range(0, len(xs) - 1, 2):
            a = max(0, int(math.ceil((xs[k] - x0) / mpp - 0.5)))
            b = min(w - 1, int(math.floor((xs[k + 1] - x0) / mpp - 0.5)))
            for col in range(a, b + 1):
                mask[row * w + col] = 1
    return mask


def check(f):
    lons = [p[0] for r in f["rings"] for p in r]
    lats = [p[1] for r in f["rings"] for p in r]
    x0, y0 = merc(min(lons), min(lats))
    x1, y1 = merc(max(lons), max(lats))
    span = max(x1 - x0, y1 - y0, 60)
    mpp = span / N
    w, h = max(4, int(math.ceil((x1 - x0) / mpp))), max(4, int(math.ceil((y1 - y0) / mpp)))
    x1, y0 = x0 + w * mpp, y1 - h * mpp
    bb = f"{x0},{y0},{x1},{y1}"
    try:
        _, _, dem = png(get(f"{BATHY}/export?bbox={bb}&bboxSR=3857&imageSR=3857&size={w},{h}&format=png32&transparent=true&layers=show:3&f=image"))
        _, _, rel = png(get(f"{RELIEF}/exportImage?bbox={bb}&bboxSR=3857&imageSR=3857&size={w},{h}&format=png32&noData=255&noDataInterpretation=esriNoDataMatchAll&f=image"))
    except Exception as e:
        return dict(f, error=str(e))
    mask = inside_mask(f["rings"], x0, y1, mpp, w, h)
    inside = surface = picture = 0
    for i, (d, r) in enumerate(zip(dem, rel)):
        if not mask[i]:
            continue
        inside += 1
        surface += d[3] >= 200 and d[0] > 1
        picture += r[3] > 200 and r[:3] != (255, 255, 255)
    return dict(f, inside=inside, surface=surface, picture=picture)


def main():
    lakes = outlines()
    print(f"{len(lakes)} lake outlines", flush=True)
    done = []
    with cf.ThreadPoolExecutor(6) as ex:
        for i, r in enumerate(ex.map(check, lakes), 1):
            done.append(r)
            if i % 200 == 0:
                print(f"  checked {i}", flush=True)
    errors = [r for r in done if "error" in r]
    judged = [r for r in done if r.get("inside", 0) >= MIN_CELLS]
    has = lambda r, k: r[k] / r["inside"] > HAS
    borrow = sorted((r for r in judged if has(r, "picture") and r["surface"] < 0.5 * r["picture"]), key=lambda r: r["dow"])
    no_picture = [r for r in judged if has(r, "surface") and r["picture"] < 0.5 * r["surface"]]
    neither = [r for r in judged if not has(r, "surface") and not has(r, "picture")]
    out = {
        "built": datetime.date.today().isoformat(),
        "checked": len(judged),
        "lakes": [[r["dow"], outline_for_app(r["rings"])] for r in borrow],
    }
    with open(OUT, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print(f"judged {len(judged)}, errors {len(errors)}")
    print(f"picture but no depth surface (borrowed from the DNR): {len(borrow)}")
    for r in borrow:
        print(f"    {r['dow']} {r['name']} ({round(r['acres'])} acres)")
    print(f"depth surface but no picture (the app colors these itself): {len(no_picture)}")
    print(f"neither (outline only, stays uncolored): {len(neither)}")
    print(f"wrote {os.path.normpath(OUT)} ({os.path.getsize(OUT) // 1024} KB)")
    for r in errors[:10]:
        print("  error", r["dow"], r["name"], r["error"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
