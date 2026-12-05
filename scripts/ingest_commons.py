#!/usr/bin/env python3
"""Pull candidate photos for edit.le from Wikimedia Commons.

Reads hand-reviewed categories (Featured pictures, Quality images), keeps only
landscape-shaped JPEG photos under licenses a game can use (public domain, CC0,
CC BY, CC BY-SA), downloads a 1280px version of each, and records who made it
and under what license. Then writes a contact sheet for you to approve or
reject each photo.

Output (default on the external SSD):
  <out>/raw/<pageid>.jpg   the downloaded photos
  <out>/manifest.json      credit and license for every photo
  <out>/contact.html       open in a browser to review

Wikimedia asks automated clients to identify themselves. Set EDITLE_UA to a
string with a way to contact you, for example:
  EDITLE_UA="editle-ingest/0.1 (https://your-site.example; you@example.com)"

Only the Python standard library is needed.
"""
from __future__ import annotations

import argparse
import html
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://commons.wikimedia.org/w/api.php"
DEFAULT_OUT = "/Volumes/external_ssd/editle/photos"
DEFAULT_CATEGORIES = [
    "Featured pictures of landscapes",
    "Featured pictures of mountains",
    "Quality images of landscapes",
    "Featured pictures of food",
    "Featured pictures of architecture",
]
UA = os.environ.get("EDITLE_UA", "editle-ingest/0.1 (photo puzzle game prototype; python-urllib)")
# Wikimedia serves thumbnails at a set of standard widths; 1280 is one of them.
THUMB_WIDTH = 1280


def fetch(url: str, binary: bool = False, tries: int = 6):
    for attempt in range(tries):
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            if binary:
                return data
            obj = json.loads(data)
            if obj.get("error", {}).get("code") == "maxlag":
                wait = 5 * (attempt + 1)
                print(f"  servers busy (maxlag), waiting {wait}s")
                time.sleep(wait)
                continue
            return obj
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504):
                wait = int(e.headers.get("Retry-After") or 0) or 2 ** attempt * 2
                print(f"  HTTP {e.code}, waiting {wait}s")
                time.sleep(wait)
                continue
            raise
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"  network error ({e}), retrying")
            time.sleep(2 ** attempt)
    raise RuntimeError(f"Gave up after {tries} tries: {url}")


def plain(s: str, limit: int = 120) -> str:
    """Strip the HTML Commons puts in metadata fields."""
    s = re.sub(r"<[^>]+>", " ", s or "")
    s = html.unescape(s)
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def license_kind(short: str) -> str | None:
    s = (short or "").strip()
    if re.search(r"\bCC0\b", s, re.I):
        return "cc0"
    if re.match(r"(public domain|PD\b|PD-)", s, re.I):
        return "public-domain"
    if re.search(r"CC BY-SA \d", s, re.I):
        return "cc-by-sa"
    if re.search(r"CC BY \d", s, re.I):
        return "cc-by"
    return None


def photo_stats(path: str) -> dict | None:
    """Rough colour statistics from a 64px copy of the photo (uses macOS `sips`)."""
    with tempfile.TemporaryDirectory() as tmp:
        bmp = os.path.join(tmp, "s.bmp")
        try:
            subprocess.run(["sips", "-s", "format", "bmp", "-Z", "64", path, "--out", bmp],
                           check=True, capture_output=True)
            with open(bmp, "rb") as f:
                data = f.read()
        except (OSError, subprocess.CalledProcessError):
            return None
    offset, = struct.unpack_from("<I", data, 10)
    w, h = struct.unpack_from("<ii", data, 18)
    bpp, = struct.unpack_from("<H", data, 28)
    if bpp not in (24, 32):
        return None
    h, step = abs(h), bpp // 8
    row = (w * step + 3) & ~3
    n = luma_sum = sat_sum = neutral = clipped = 0
    for y in range(h):
        base = offset + y * row
        for x in range(w):
            b, g, r = data[base + x * step: base + x * step + 3]
            hi, lo = max(r, g, b), min(r, g, b)
            luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
            luma_sum += luma
            sat_sum += (hi - lo) / hi if hi else 0
            neutral += (hi - lo) < 16 and 0.2 < luma < 0.92
            clipped += luma > 0.98 or luma < 0.02
            n += 1
    return {"luma": round(luma_sum / n, 3), "sat": round(sat_sum / n, 3),
            "neutral": round(neutral / n, 3), "clipped": round(clipped / n, 3)}


def flags_for(st: dict) -> list[str]:
    """Reasons a photo may be an unfair puzzle. Hints for the reviewer, not verdicts."""
    out = []
    if st["luma"] < 0.25:
        out.append("dark")
    if st["sat"] > 0.6:
        out.append("very saturated")
    if st["sat"] < 0.15:
        out.append("little colour")
    if st["neutral"] < 0.02:
        out.append("no neutral")
    if st["clipped"] > 0.15:
        out.append("clipped")
    return out


def _num(v) -> float | None:
    """EXIF numbers arrive as 8, 7.1 or a fraction such as "71/10"."""
    try:
        if isinstance(v, str) and "/" in v:
            a, b = v.split("/", 1)
            return float(a) / float(b) if float(b) else None
        return float(v)
    except (TypeError, ValueError):
        return None


def camera_info(md: dict) -> dict[str, str]:
    """Tidy camera, lens and settings from a file's EXIF. Missing fields are left out."""
    out: dict[str, str] = {}
    text = lambda k: re.sub(r"\s+", " ", str(md.get(k) or "")).strip()

    make, model = text("Make"), re.sub(r"\s*\([^)]*\)", "", text("Model")).strip()
    if model:
        brand = make.split(" ")[0] if make else ""
        if brand.isupper():
            brand = brand.capitalize()          # NIKON -> Nikon, SONY -> Sony
        if brand and model.lower().startswith(brand.lower()):
            model = model[len(brand):].strip()  # "NIKON D300" -> "D300"
        out["camera"] = f"{brand} {model}".strip()[:60]

    lens = text("Lens") or text("LensModel")
    if lens and not lens.startswith("0.0") and lens.lower() != "unknown":
        lens = re.sub(r"(\d)\.0\b", r"\1", lens)              # 18.0-105.0 -> 18-105
        lens = re.sub(r"\s*-\s*(?=\d)", "-", lens)
        out["lens"] = re.sub(r"(\d)\s+mm\b", r"\1mm", lens)[:60]

    focal, fnum, shutter, iso = _num(md.get("FocalLength")), _num(md.get("FNumber")), _num(md.get("ExposureTime")), _num(md.get("ISOSpeedRatings"))
    if focal and focal > 0:
        out["focal"] = f"{focal:.0f}mm" if focal >= 10 else f"{focal:.1f}".rstrip("0").rstrip(".") + "mm"
    if fnum and fnum > 0:
        out["aperture"] = f"f/{fnum:.1f}".rstrip("0").rstrip(".")
    if shutter and shutter > 0:
        out["shutter"] = f"{shutter:g}s" if shutter >= 1 else f"1/{round(1 / shutter)}s"
    if iso and iso > 0:
        out["iso"] = f"ISO {iso:.0f}"
    return out


def fetch_camera_info(ids: list[str]) -> dict[str, dict[str, str]]:
    """Camera info for Commons page ids, 50 per request."""
    out: dict[str, dict[str, str]] = {}
    for i in range(0, len(ids), 50):
        params = {
            "action": "query", "format": "json", "formatversion": "2", "maxlag": "5",
            "pageids": "|".join(ids[i:i + 50]), "prop": "imageinfo", "iiprop": "metadata",
        }
        data = fetch(API + "?" + urllib.parse.urlencode(params))
        for page in data.get("query", {}).get("pages", []):
            entries = (page.get("imageinfo") or [{}])[0].get("metadata") or []
            md = {e["name"]: e["value"] for e in entries if not isinstance(e.get("value"), (list, dict))}
            out[str(page.get("pageid"))] = camera_info(md)
        time.sleep(1)
    return out


def fetch_hires(items: list[dict], out_dir: str, width: int, delay: float) -> int:
    """Downloads a larger version of each photo for zooming. Returns how many were added.

    Commons only renders a fixed set of widths (1920 and 3840 above 1280); other widths come
    back as the next size up. A photo whose original is barely larger than the base is skipped.
    """
    os.makedirs(out_dir, exist_ok=True)
    added = 0
    for i in range(0, len(items), 50):
        batch = {m["id"]: m for m in items[i:i + 50]}
        params = {
            "action": "query", "format": "json", "formatversion": "2", "maxlag": "5",
            "pageids": "|".join(batch), "prop": "imageinfo", "iiprop": "url|size", "iiurlwidth": str(width),
        }
        data = fetch(API + "?" + urllib.parse.urlencode(params))
        for page in data.get("query", {}).get("pages", []):
            m = batch.get(str(page.get("pageid")))
            ii = (page.get("imageinfo") or [{}])[0]
            if not m or not ii.get("thumburl"):
                continue
            w, h = ii.get("thumbwidth", 0), ii.get("thumbheight", 0)
            if w < (m.get("width") or THUMB_WIDTH) * 1.3 or w > width:
                m["hires"] = None  # nothing usefully larger at this width
                continue
            dest = os.path.join(out_dir, m["id"] + ".jpg")
            if not os.path.exists(dest):
                blob = fetch(ii["thumburl"], binary=True)
                with open(dest + ".part", "wb") as f:
                    f.write(blob)
                os.replace(dest + ".part", dest)
                time.sleep(delay)
            m["hires"] = {"width": w, "height": h, "url": ii["thumburl"]}
            added += 1
            print(f"  + {w}x{h}  {m['title'][:60]}")
    return added


def load_manifest(path: str) -> dict[str, dict]:
    if not os.path.exists(path):
        return {}
    with open(path) as f:
        return {m["id"]: m for m in json.load(f)}


def save_manifest(path: str, items: dict[str, dict]) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(sorted(items.values(), key=lambda m: (m["category"], m["id"])), f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)


def candidates(category: str):
    """Yields (page, imageinfo) for every file in a category, 50 at a time."""
    cont: dict[str, str] = {}
    while True:
        params = {
            "action": "query", "format": "json", "formatversion": "2", "maxlag": "5",
            "generator": "categorymembers", "gcmtitle": f"Category:{category}",
            "gcmtype": "file", "gcmlimit": "50",
            "prop": "imageinfo", "iiprop": "url|size|mime|extmetadata",
            "iiurlwidth": str(THUMB_WIDTH),
            "iiextmetadatafilter": "LicenseShortName|LicenseUrl|Artist|ObjectName|Restrictions",
            **cont,
        }
        data = fetch(API + "?" + urllib.parse.urlencode(params))
        for page in data.get("query", {}).get("pages", []):
            if page.get("imageinfo"):
                yield page, page["imageinfo"][0]
        if "continue" not in data:
            return
        cont = data["continue"]


def reject_reason(ii: dict, allowed: set[str]) -> str | None:
    md = ii.get("extmetadata", {})
    val = lambda k: md.get(k, {}).get("value", "")
    if ii.get("mime") != "image/jpeg":
        return "not a JPEG"
    w, h = ii.get("width", 0), ii.get("height", 0)
    if w < 1600:
        return "too small"
    if not (1.25 <= w / max(h, 1) <= 1.9):
        return "not landscape-shaped"
    kind = license_kind(val("LicenseShortName"))
    if kind not in allowed:
        return f"license {val('LicenseShortName') or 'unknown'}"
    if plain(val("Restrictions")):
        return f"restrictions: {plain(val('Restrictions'), 40)}"
    if not ii.get("thumburl"):
        return "no thumbnail"
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=DEFAULT_OUT, help=f"where photos go (default {DEFAULT_OUT})")
    ap.add_argument("--category", action="append", help="Commons category without 'Category:' (repeatable)")
    ap.add_argument("--per-category", type=int, default=20, help="photos to keep per category (default 20)")
    ap.add_argument("--licenses", default="public-domain,cc0,cc-by,cc-by-sa",
                    help="allowed license kinds, comma-separated")
    ap.add_argument("--delay", type=float, default=1.0, help="seconds between downloads (default 1)")
    ap.add_argument("--hires", type=int, default=0, metavar="WIDTH",
                    help="also download a larger version of every photo for zooming, e.g. 1920 (default off)")
    args = ap.parse_args()

    volume = "/".join(args.out.split("/")[:3])  # e.g. /Volumes/external_ssd
    if args.out.startswith("/Volumes/") and not os.path.ismount(volume):
        print(f"{args.out} is on a drive that isn't mounted. Plug it in or pass --out.", file=sys.stderr)
        return 1

    raw = os.path.join(args.out, "raw")
    os.makedirs(raw, exist_ok=True)
    manifest_path = os.path.join(args.out, "manifest.json")
    items = load_manifest(manifest_path)
    allowed = {s.strip() for s in args.licenses.split(",") if s.strip()}
    cats = args.category or DEFAULT_CATEGORIES

    for cat in cats:
        print(f"\n{cat}")
        kept = sum(1 for m in items.values() if m["category"] == cat)
        skipped: dict[str, int] = {}
        for page, ii in candidates(cat):
            if kept >= args.per_category:
                break
            pid = str(page["pageid"])
            if pid in items:
                continue
            reason = reject_reason(ii, allowed)
            if reason:
                key = reason.split(":")[0] if reason.startswith("restrictions") else reason
                skipped[key] = skipped.get(key, 0) + 1
                continue
            md = ii["extmetadata"]
            val = lambda k: md.get(k, {}).get("value", "")
            dest = os.path.join(raw, pid + ".jpg")
            if not os.path.exists(dest):
                data = fetch(ii["thumburl"], binary=True)
                with open(dest, "wb") as f:
                    f.write(data)
                time.sleep(args.delay)
            file_title = page["title"].removeprefix("File:")
            items[pid] = {
                "id": pid,
                "title": plain(val("ObjectName"), 80) or file_title.rsplit(".", 1)[0],
                "author": plain(val("Artist"), 80) or "Unknown",
                "license": val("LicenseShortName"),
                "licenseKind": license_kind(val("LicenseShortName")),
                "licenseUrl": val("LicenseUrl"),
                "sourceUrl": ii["descriptionurl"],
                "file": file_title,
                "category": cat,
                "width": ii.get("thumbwidth"),
                "height": ii.get("thumbheight"),
                "status": "pending",
            }
            kept += 1
            print(f"  + {items[pid]['title'][:60]}  ({items[pid]['license']})")
        save_manifest(manifest_path, items)
        if skipped:
            print("  skipped: " + ", ".join(f"{n} {r}" for r, n in sorted(skipped.items(), key=lambda x: -x[1])))

    todo = [m for m in items.values() if "stats" not in m]
    if todo:
        print(f"\nAnalysing {len(todo)} photos")
        for m in todo:
            st = photo_stats(os.path.join(raw, m["id"] + ".jpg"))
            if st:
                m["stats"], m["flags"] = st, flags_for(st)
        save_manifest(manifest_path, items)

    todo = [m for m in items.values() if "exif" not in m]
    if todo:
        print(f"\nLooking up camera info for {len(todo)} photos")
        found = fetch_camera_info([m["id"] for m in todo])
        for m in todo:
            m["exif"] = found.get(m["id"], {})
        save_manifest(manifest_path, items)

    if args.hires:
        todo = [m for m in items.values() if m.get("status") != "rejected"
                and ("hires" not in m or (m["hires"] and "url" not in m["hires"]))]
        if todo:
            print(f"\nDownloading {args.hires}px versions of {len(todo)} photos")
            n = fetch_hires(todo, os.path.join(args.out, "hires"), args.hires, args.delay)
            save_manifest(manifest_path, items)
            print(f"  {n} added, {len(todo) - n} have no larger version")

    write_contact_sheet(args.out, items)
    flagged = sum(1 for m in items.values() if m.get("flags"))
    print(f"\n{len(items)} photos in {manifest_path} ({flagged} flagged as possibly unfair)")
    print(f"Review them: open {os.path.join(args.out, 'contact.html')}")
    return 0


CONTACT_TEMPLATE = """<!doctype html>
<meta charset="utf-8"><title>edit.le contact sheet</title>
<style>
 body{margin:0;font:14px system-ui,sans-serif;background:#262626;color:#eee}
 header{position:sticky;top:0;background:#1d1d1d;padding:12px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;z-index:2}
 h1{font-size:16px;margin:0 12px 0 0}
 button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #555;background:#333;color:#eee;cursor:pointer}
 .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px;padding:16px}
 .card{background:#2f2f2f;border:2px solid transparent;border-radius:8px;overflow:hidden}
 .card.approved{border-color:#4aa565}.card.rejected{opacity:.35}
 .card img{display:block;width:100%;aspect-ratio:3/2;object-fit:cover;cursor:zoom-in}
 .info{padding:8px 10px;display:grid;gap:2px;font-size:12px;color:#aaa}.info b{color:#eee;font-size:13px}
 .row{display:flex;gap:6px;padding:0 10px 10px}
 .flags{display:flex;gap:4px;flex-wrap:wrap;padding:0 10px 8px;min-height:22px}
 .flag{font-size:11px;padding:1px 7px;border-radius:999px;background:#6b5417;color:#ffe9ad}
 .ok{font-size:11px;color:#7fbf8f}
 body.hideflagged .card.flagged{display:none}
 label{display:flex;gap:6px;align-items:center;cursor:pointer}
 textarea{width:100%;height:80px;background:#1d1d1d;color:#eee;border:1px solid #444;font:12px monospace}
 #out{padding:0 16px 16px}
</style>
<header><h1>edit.le contact sheet</h1><span id="tally"></span>
<button id="exp">Save approved list</button><label><input type="checkbox" id="hf"> Hide flagged</label><span style="color:#aaa">Approve photos with an obvious neutral (white, grey, skin, snow) and a natural edit. Flags mark photos that are likely unfair; unflagged ones come first.</span></header>
<div class="grid" id="grid"></div>
<div id="out" hidden><p>Save this as <code>approved.json</code> next to manifest.json, or pass its path to build_schedule.py:</p><textarea id="ta" readonly></textarea></div>
<script>
const M = __MANIFEST__;
const KEY = 'editle-contact';
let st = {}; try { st = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
for (const m of M) if (!(m.id in st) && m.status !== 'pending') st[m.id] = m.status;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} tally(); };
const tally = () => { const v = Object.values(st); document.getElementById('tally').textContent = `${v.filter(x=>x==='approved').length} approved · ${v.filter(x=>x==='rejected').length} rejected · ${M.length} total`; };
const grid = document.getElementById('grid');
M.sort((a, b) => (a.flags || []).length - (b.flags || []).length);
document.getElementById('hf').onchange = e => document.body.classList.toggle('hideflagged', e.target.checked);
for (const m of M) {
  const flagged = (m.flags || []).length ? ' flagged' : '';
  const c = document.createElement('div'); c.className = 'card ' + (st[m.id] || '') + flagged;
  c.innerHTML = `<a href="raw/${m.id}.jpg" target="_blank"><img loading="lazy" src="raw/${m.id}.jpg" alt=""></a>
   <div class="info"><b></b><span></span><span></span></div>
   <div class="flags"></div>
   <div class="row"><button data-s="approved">Approve</button><button data-s="rejected">Reject</button><a style="margin-left:auto;color:#8ab4f8;font-size:12px;align-self:center" target="_blank">Commons</a></div>`;
  const [t, a, l] = c.querySelectorAll('.info > *');
  t.textContent = m.title; a.textContent = 'by ' + m.author; l.textContent = m.license + ' · ' + m.category;
  c.querySelector('.row a').href = m.sourceUrl;
  const fl = c.querySelector('.flags');
  if (!(m.flags || []).length) { const o = document.createElement('span'); o.className = 'ok'; o.textContent = m.stats ? 'No flags' : ''; fl.append(o); }
  for (const f of m.flags || []) { const b = document.createElement('span'); b.className = 'flag'; b.textContent = f; fl.append(b); }
  c.querySelectorAll('button').forEach(b => b.onclick = () => { st[m.id] = st[m.id] === b.dataset.s ? undefined : b.dataset.s; c.className = 'card ' + (st[m.id] || '') + flagged; save(); });
  grid.append(c);
}
document.getElementById('exp').onclick = () => {
  const ids = Object.keys(st).filter(k => st[k] === 'approved');
  const json = JSON.stringify(ids);
  document.getElementById('out').hidden = false;
  const ta = document.getElementById('ta'); ta.value = json; ta.select();
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], {type: 'application/json'})); a.download = 'approved.json'; a.click();
};
tally();
</script>
"""


def write_contact_sheet(out: str, items: dict[str, dict]) -> None:
    data = json.dumps(sorted(items.values(), key=lambda m: (m["category"], m["id"])), ensure_ascii=False)
    with open(os.path.join(out, "contact.html"), "w") as f:
        f.write(CONTACT_TEMPLATE.replace("__MANIFEST__", data.replace("</", "<\\/")))


if __name__ == "__main__":
    sys.exit(main())
