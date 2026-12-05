#!/usr/bin/env python3
"""Build the daily puzzle schedule from approved photos.

Reads the manifest written by ingest_commons.py and the list of approved photo
ids (approved.json from the contact sheet), then writes:

  public/puzzles/schedule.json   one puzzle per day from the launch date
  public/puzzles/pool.json       every approved photo, for Practice mode

The dev server serves photos straight from the SSD, and a build copies in only
the photos these two files use (see vite.config.ts).

Scrambles get stronger through the week: Monday is gentlest, Sunday hardest.
The ranges mirror PARAMS in src/params.ts. Keep the two in sync.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_PHOTOS = "/Volumes/external_ssd/editle/photos"

# key: (range low, range high, step, near)  -- from src/params.ts
PARAMS = {
    "exposure": (0.35, 0.9, 0.05, 0.3),
    "contrast": (18, 40, 1, 16),
    "temp": (30, 70, 1, 26),
    "sat": (40, 75, 1, 32),
}
PUBLIC_FIELDS = ("id", "title", "author", "license", "licenseUrl", "sourceUrl")


def scramble(r: random.Random, weekday: int) -> dict[str, float]:
    mult = 0.7 + 0.05 * weekday  # Mon 0.70 ... Sun 1.00
    out = {}
    for key, (lo, hi, step, near) in PARAMS.items():
        mag = max((lo + r.random() * (hi - lo)) * mult, near + step)
        v = round(round(mag / step) * step, 2)
        out[key] = -v if r.random() < 0.5 else v
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--photos", default=DEFAULT_PHOTOS, help="folder with manifest.json and raw/")
    ap.add_argument("--approved", help="approved.json from the contact sheet (default: <photos>/approved.json)")
    ap.add_argument("--all", action="store_true", help="use every photo in the manifest, approved or not")
    ap.add_argument("--launch", default=dt.date.today().isoformat(), help="date of puzzle #1 (YYYY-MM-DD)")
    ap.add_argument("--days", type=int, default=60, help="how many days to schedule (default 60)")
    ap.add_argument("--seed", type=int, default=1, help="change to reshuffle the order and scrambles")
    args = ap.parse_args()

    manifest_path = os.path.join(args.photos, "manifest.json")
    if not os.path.exists(manifest_path):
        print(f"No manifest at {manifest_path}. Run scripts/ingest_commons.py first.", file=sys.stderr)
        return 1
    with open(manifest_path) as f:
        manifest = json.load(f)

    if args.all:
        approved = {m["id"] for m in manifest}
    else:
        path = args.approved or os.path.join(args.photos, "approved.json")
        if os.path.exists(path):
            with open(path) as f:
                approved = set(map(str, json.load(f)))
        else:
            approved = {m["id"] for m in manifest if m.get("status") == "approved"}
        if not approved:
            print("No approved photos. Review them in contact.html and save approved.json, "
                  "or pass --all to use everything.", file=sys.stderr)
            return 1

    raw = os.path.join(args.photos, "raw")
    photos = [m for m in manifest if m["id"] in approved and os.path.exists(os.path.join(raw, m["id"] + ".jpg"))]
    if not photos:
        print("None of the approved photos are on disk.", file=sys.stderr)
        return 1

    r = random.Random(args.seed)
    r.shuffle(photos)
    public = []
    for m in photos:
        entry = {**{k: m.get(k, "") for k in PUBLIC_FIELDS}, "src": f"/photos/{m['id']}.jpg"}
        if m.get("exif"):
            entry["exif"] = m["exif"]  # camera, lens and settings, where the file has them
        if (m.get("hires") or {}).get("url"):
            entry["hires"] = m["hires"]["url"]  # larger version on Commons, loaded when the player zooms
        public.append(entry)

    launch = dt.date.fromisoformat(args.launch)
    puzzles = []
    for i in range(args.days):
        day = launch + dt.timedelta(days=i)
        puzzles.append({
            "no": i + 1,
            "date": day.isoformat(),
            "photo": public[i % len(public)],
            "scramble": scramble(r, day.weekday()),
        })

    out_dir = os.path.join(ROOT, "public", "puzzles")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "schedule.json"), "w") as f:
        json.dump({"launch": launch.isoformat(), "puzzles": puzzles}, f, indent=1, ensure_ascii=False)
    with open(os.path.join(out_dir, "pool.json"), "w") as f:
        json.dump(public, f, indent=1, ensure_ascii=False)

    repeats = " (photos repeat; approve more to avoid that)" if len(public) < args.days else ""
    print(f"Scheduled {args.days} days from {launch} using {len(public)} photos{repeats}.")
    print(f"Wrote {out_dir}/schedule.json and pool.json. Photos are served from {raw}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
