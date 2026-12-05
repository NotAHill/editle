# edit.le

A daily photo-editing puzzle. Each day everyone gets the same photo with a scrambled
edit. Players fix it with four sliders (exposure, contrast, temperature, saturation)
in five tries. A 90% match to the original solves it. Each try shows the match score and
a green, amber or grey tile per slider (spot on, close, far off).

Hints are off by default. With the Hints switch on, each tile also gets an arrow for which
way to move, each slider says how it is off ("too dark"), and the shared result is marked
with a 💡. A result is marked once those hints have been on screen while the puzzle was
still open, and turning hints off again does not remove the mark. When the round ends the
arrows are shown either way.

## Run it

```bash
npm install
npm run dev
```

## Photos

Photos come from Wikimedia Commons: Featured pictures and Quality images under public
domain, CC0, CC BY or CC BY-SA. They are stored on the external SSD, not in the repo.

1. **Ingest** candidates (downloads 1280px versions and records credit, license and, where the
   file has it, the camera, lens and settings):
   ```bash
   EDITLE_UA="editle-ingest/0.1 (your site or email)" python3 scripts/ingest_commons.py --per-category 40
   ```
   Add `--category "Featured pictures of ..."` to pull from other categories. Add
   `--hires 1920` to also keep a 1920px copy of every photo in `photos/hires` and record
   its Commons address for zooming (Commons renders 1920 and 3840 above 1280, nothing between).
2. **Review** them: open `/Volumes/external_ssd/editle/photos/contact.html`. Photos that
   are likely unfair are flagged (dark, very saturated, little colour, no neutral,
   clipped) and sorted last; the flags are hints from rough colour statistics. Approve
   photos with an obvious neutral (white, grey, skin, snow) and a natural edit, then
   click *Save approved list* and put `approved.json` next to `manifest.json`.
3. **Schedule** the daily puzzles:
   ```bash
   python3 scripts/build_schedule.py --launch 2026-12-01 --days 90
   ```
   This writes `public/puzzles/schedule.json` and `pool.json`. Use `--all` to skip
   review while testing.

## Licensing

Every photo keeps its author, license and Commons link, and the game shows that credit
under the photo. The Commons page shows the original, so the daily photo's title only
becomes a link once the puzzle is over; the author and license are always shown. CC BY-SA photos require that the scrambled versions shown in the game
are offered under the same license. Say so on the site's about page.

## How it fits together

| File | What it does |
| --- | --- |
| `src/params.ts` | The sliders, their tolerances, and how a guess is judged |
| `src/renderer.ts` | WebGL shader that applies the edit to the photo |
| `src/pipeline.ts` | The same colour maths in JS, used for the match score |
| `src/zoom.ts` | Click, drag, pinch and wheel zoom on the photo |
| `src/styles.css` | The look: film-strip header, step-wedge logo, engraved slider scales |
| `src/storage.ts` | Daily progress and stats in the browser |
| `src/main.ts` | The game UI |
| `scripts/ingest_commons.py` | Pulls photos and credits from Wikimedia Commons |
| `scripts/build_schedule.py` | Picks the daily photos and scrambles |
| `prototype.html` | The original single-file prototype |

`scripts/build_schedule.py` copies the slider ranges from `src/params.ts`. Change both
together.

## Tuning

- **Win line:** `WIN_MATCH` in `src/params.ts` (90). The score curve is `scoreFromDeltaE`
  in `src/pipeline.ts`; a 90% match is a mean colour difference (ΔE) of about 5.5.
- **Slider balance:** the scramble ranges and hint thresholds in `PARAMS` were set by
  measuring ΔE on 25 photos so each slider is about equally visible. They have not been
  play-tested with people yet.

## Deploying (Vercel)

The repo is linked to the Vercel project `editle`. Vercel can't reach the SSD, so builds
run locally and the built folder is uploaded:

```bash
npm run deploy        # preview (behind Vercel login)
npm run deploy:prod   # production, https://edit-le.vercel.app
```

The dev server serves photos straight from the SSD. A build copies in only the photos
listed in `schedule.json` and `pool.json` and writes to `/Volumes/external_ssd/editle/dist`
(set `EDITLE_PHOTOS` / `EDITLE_OUT` to override). Photos are cached for a year, so never
reuse a photo id for a different image. Puzzle files are revalidated on every load.

**High-res for zoom.** The game plays on the 1280px photos. The first time a player zooms,
it fetches the 1920px version straight from Wikimedia Commons (the address is in the
schedule) and swaps it in; if that fails the 1280px one stays. The 1920px copies on the SSD
are not deployed: with them the upload would pass Vercel's 100 MB limit for CLI deploys on
the free plan.

**Fonts** (Barlow, Barlow Condensed, IBM Plex Mono; all SIL Open Font License) are bundled
from npm, so the site makes no requests to a font service.

Later, moving photos to object storage (Vercel Blob or Cloudflare R2) would let Vercel
build straight from GitHub on every push.
