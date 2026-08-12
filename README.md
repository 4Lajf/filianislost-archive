# The Wall — Archive

A minute-by-minute, lossless archive of the [filianislost.com](https://filianislost.com) wall, and
an interactive viewer for it.

Two containers:

- **`archiver`** — captures the whole 6000×4200 canvas every minute and stores it on Pixeldrain.
- **`web`** — a SvelteKit app for browsing any archived hour at full zoom and diffing one against
  another.

They share nothing but the credentials and the storage path. The archive lives on Pixeldrain, so
either service can be restarted, moved or rebuilt without touching the other.

## How the capture works

The wall serves a tile pyramid from `ws.filianislost.com`. Level 0 of that pyramid is 1:1 with the
canvas — every coarser level is derived from it — so fetching the full level-0 grid (24×17 = 408
tiles of 256px) and stitching it produces a bit-exact copy of what the site can display at maximum
zoom. Nothing is downscaled and nothing is resampled.

The site's own `snapshot.png` is *not* used: it is 1500×1050, a quarter-resolution overview.

Three things make this cheap and trustworthy:

- **The wall has a fixed 35-colour palette.** An indexed PNG is exact and about 25% smaller than
  truecolour — 2.47 MB for the whole canvas.
- **Every encode is verified.** The PNG is decoded again and compared to the pixels it came from. A
  mismatch falls back to truecolour, and if *that* is not exact the run fails rather than archive an
  approximation. This is not theoretical: `sharp`'s palette encoder dithers by default and had to be
  turned off before it produced exact output.
- **Unchanged minutes cost almost nothing.** Tiles are served with ETags, so every capture asks
  `If-None-Match` rather than re-downloading. An unchanged tile answers 304 in ~200 bytes instead of
  11 KB, and when *all* 408 come back unchanged the archiver knows the wall did not move without
  decoding a single pixel — no compositing, no hashing, no encode. A quiet minute transfers **zero
  bytes of image data** and does no pixel work at all. The minute is still recorded; it just points
  at bytes already stored. The timeline stays honest and per-minute; cost tracks actual change.

### Transparent pixels

The palette includes one fully transparent entry (unpainted wall). RGB underneath alpha 0 is
invisible, and nobody agrees on what to put there — the origin sends `0,0,0,0`, quantisers write
whatever palette slot they picked. Left alone this breaks two things: the lossless check fails on
pixels no one can see, and an unchanged wall diffs as 3.6 million changed pixels.

So every transparent pixel is canonicalised to `0,0,0,0` on the way in and on the way back out,
which makes RGBA a faithful stand-in for the palette index — the thing actually being archived.
Partially transparent pixels are left alone; if the wall ever grows them, the encode check catches
it rather than quietly approximating.

## History recovered from web archives

The live archiver can only capture forward. `npm run backfill` recovers what came before from the
Wayback Machine — **43 captures spanning 1 June to 1 August 2026**.

What is recoverable, and what is not:

- **The site's overview render (`ws.filianislost.com/snapshot.png`) was crawled regularly.** It is
  1500×1050 and covers the whole wall every time. This is the backfill source.
- **Full detail is not recoverable.** The level-0 tiles were crawled too, and those *are* 1:1, but
  never more than **18% of the grid** on the best day — typically ~14 tiles clustered around the
  crawler's default top-left viewport, about 3.5% of the wall. Stitching those in would buy a
  fraction of a frame in exchange for a snapshot whose provenance varies pixel by pixel. The
  importer deliberately does not.

So backfilled snapshots are upscaled 4× to canvas geometry and labelled `detail: "reduced"`. The
upscale invents no colour that was not in the archived file — it only puts each archived sample back
over the 4×4 block of wall it stands for. The viewer badges them, tints them differently on the
timeline, and links to the original capture.

Because the upscale is pure block replication, **the original archived file is still recoverable
byte for byte** from what is stored: take every 4th pixel. `scripts/verify-backfill.js` checks that
against a fresh download from Wayback, and it is the reason storing the expanded form is acceptable
rather than lossy.

That guarantee was not free. The overview render contains **partial alpha** (values like 247, 230,
156), and libvips premultiplies by alpha before resampling and unpremultiplies afterwards. On fully
opaque or fully transparent pixels that round trip is exact — which is exactly why it looks correct
until you check — but on partial alpha it loses a unit per channel, turning `22,26,26` into
`21,25,25` across a quarter of the image. The upscale is now done with plain memory copies, which
have no arithmetic to drift.

### What "broken capture" turned out to mean

A page capture like `web.archive.org/web/20260801022454/https://filianislost.com/` renders blank
because replaying the SPA is fragile — its JavaScript has to re-fetch tiles through the archive, and
that path breaks easily. **The underlying image was captured perfectly.** The importer never touches
page captures; it pulls the asset directly, which sidesteps the problem entirely rather than
repairing it.

Three other classes showed up, and only one was real damage:

| Symptom | Reality |
|---|---|
| Status `-`, ~950 bytes | **Fine.** Revisit records — content deduplicated against an earlier capture. Resolves normally on fetch. |
| Wayback serving a *different* capture than requested | **Real hazard.** Guarded: every download's `x-archive-orig-date` is checked against the requested time, and a drift beyond 120 s is refused rather than filed under the wrong date. |
| One capture a tenth the size of its neighbours | **Not damage.** The wall was wiped around 19 June 2026 and repainted over the following fortnight. |

That last one is why validation here is strictly structural — dimensions, and a complete decode.
A size or ink-coverage heuristic would have discarded the single most interesting frame in the
archive as "corrupt".

### Other providers

- **archive.today** holds 5 captures of the page and **none** of `ws.filianislost.com`. Its captures
  cannot yield wall pixels, and it rate-limits hard (429). Not used.
- **Memento TimeTravel** aggregator was unreachable.

If either starts carrying the asset host, `wayback.js` is the place to add it.

### Comparing across detail levels

Diffing two reduced snapshots is meaningful, and counts are reported in archived samples rather than
pixels — one changed wall pixel moves a whole 4×4 block, so raw pixel counts overstate activity
sixteenfold.

Diffing a reduced snapshot against a live one is **not** meaningful: the two were recorded at
different resolutions and differ almost everywhere for reasons that have nothing to do with anyone
painting. The viewer detects this pairing and says so rather than presenting the numbers as fact.

## The phase 1 timelapse

[the-wall.vai-rice.space](https://the-wall.vai-rice.space/phase1-timelapse.html) rendered the whole
of **phase 1** as a video, and `npm run timelapse` mirrors it so it survives independently of that
host.

| | |
|---|---|
| Covers | 3 June 18:34 → **19 June 17:24** UTC 2026 |
| Frames | 5,507 at 8 fps — roughly one every 4 minutes |
| Frame | 6000×4260 (the 6000×4200 canvas plus a 60px generated caption bar) |
| Size | 819 MB |

That end date is not a coincidence: it stops hours before the wall was wiped, which is the same
event the Wayback captures show from the other side. For this period the render is far richer than
anything else that survives — Wayback managed a couple of captures a day.

The whole 819 MB file is stored on Pixeldrain and served from there — the viewer never hotlinks the
source, which is the point of mirroring it.

### Why it is not split into frames

Tempting: 5,507 frames at full canvas width is far better coverage of 3–19 June than the handful of
reduced Wayback captures this archive otherwise has. It was measured rather than assumed, and the
numbers say no.

**The wall's real pixels are not recoverable from the video.** The wall uses 35 fixed colours, so
the obvious move is to snap each frame's pixels back onto that palette. Sampling 400,000 pixels per
frame against the known palette:

| | |
|---|---|
| Land exactly on a palette colour | **9.4%** |
| Within a distance of 5 | ~60% |
| 90th percentile distance | **~33** |
| Genuinely ambiguous — nearest and second-nearest within 2 of each other | **3.5–5.6%** |

That last row is the fatal one. It is ~1.4 million coin-flip pixels per frame, concentrated exactly
along the edges of every drawing, which is where all the detail is — and the coin lands differently
from frame to frame, because the compression noise does. Diffs between "restored" frames would
report millions of changes to a wall that never moved.

**And they cost more than the video by two orders of magnitude.** One extracted frame, encoded:

| | per frame | × 5,507 |
|---|---|---|
| Truecolour PNG | 27.4 MB | **151 GB** |
| WebP q90 (lossy) | 8.9 MB | 49 GB |
| Palette-256 PNG (lossy) | 8.6 MB | 47 GB |
| *the video itself* | | **0.82 GB** |

Compression noise is what makes a frame ten times larger than a real capture: the archiver's own
snapshots are 2.47 MB because 35 flat colours compress beautifully, and H.264 destroys exactly that.
Extraction would also take ~12 hours of CPU.

So: 47–151 GB and half a day of work, to obtain frames that are still lossy, still cannot be diffed,
and are ~60× bigger than the file they came from. The video stays a video.

**What you actually wanted from frames, you get anyway.** Any snapshot inside 3–19 June links
straight into the timelapse, seeked to that exact moment, and back again — so the fine-grained view
of that period is one click from the timeline without storing a byte of it. See
`$lib/timelapse.js`.

The caption bar carries each frame's UTC time, which is useful, so it is shown by default — with a
toggle to crop it away using the exact `bannerHeight` recorded in the manifest. The player supports
speed control and zoom/pan, and the proxy forwards HTTP byte ranges so seeking works; without that
an 819 MB video is one you can only watch from the beginning, and `?t=<iso>` deep links would not
work either.

## The Signal Archive

The site publishes a second thing worth keeping: the **sightings people submit** — photos, locations,
names. `npm run signals` archives them, media included, because a list of filenames pointing at
someone else's server is not an archive of anything.

Two endpoints have to be read, and neither is sufficient alone:

| | |
|---|---|
| `/fetch` | Paginated feed, offset-based, **capped at 10 per page**. Runs out after **31** entries. |
| `/highlights` | A curated list of **12**. |
| `/stats` | Reports **43** approved. |

31 + 12 = 43. **The twelve highlighted signals cannot be reached by paging the feed at all** — no
offset returns them. Anything that only walks `/fetch` silently archives 72% of the collection and
reports success. The importer reads both and merges on `num_id`.

Re-runs are incremental: media already stored is not downloaded again, `firstSeen` survives, and a
signal the site stops listing is marked `missing` rather than deleted — an archive that drops things
when the source does is not much of an archive.

**Signals are a one-time capture, not a schedule.** They are a small, moderated, slow-moving
collection and the host drops connections when polled, so `SIGNALS_ENABLED` defaults to `false` and
you run `npm run signals` by hand when you want to refresh. Because re-runs are incremental, doing
so later costs almost nothing — only genuinely new media is downloaded.

## Storage layout

Under `PIXELDRAIN_ROOT` (default `/wall_archive`, separate from amq-plus's `/song_lists`):

```
/wall_archive
  index.json                                   wall geometry, palette, coverage, latest entry
  summary/2026-08.json                         one row per hour: count and change total
  hours/2026-08/2026-08-11T23.json             the entries for that hour (<= 60)
  snapshots/2026-08-11/2026-08-11T23-41-00Z.png  the canvas, 6000x4200, lossless
  signals/index.json                           every archived signal, with provenance
  signals/media/<uuid>.png                     the submitted photos themselves
  timelapse/index.json                         mirrored renders, with attribution
  timelapse/phase1.mp4                         the phase 1 timelapse, 819 MB
```

The sharding is shaped by the write pattern, and at minute cadence the two requirements pull in
opposite directions:

- **Detail shards must be small**, because every capture rewrites one. An hour holds at most 60
  entries (~20 KB). A day shard would be 430 KB rewritten every minute — 600 MB of manifest churn a
  day just to record that nothing happened.
- **The overview must be small**, because the viewer loads all of it. So each month also carries a
  per-hour rollup: counts and change totals only, no entries. That is ~570 KB a year, against
  ~157 MB if the entries themselves were shipped — a 275× difference, and the difference between a
  timeline that opens and one that downloads for a minute first.

Snapshots are foldered by day because a month of minute captures is up to 44,000 files, and
directory listings stop being usable long before that.

Each entry records the sha256 of the canvas pixels, how many pixels changed since the previous
snapshot, and the bounding box of that change — so the timeline can show activity without
downloading every snapshot to discover there was none.

## The viewer

- **Full detail.** One `drawImage` of a 6000×4200 bitmap under a transform, nearest-neighbour above
  1:1 so zooming shows archived pixels rather than a smoothed guess at them. Zoom goes to **200×**,
  which is exactly the limit the live wall enforces.
- **Deep links.** `#x,y,scale` in the URL, and a bare `#x,y` from the live site pastes in and lands
  in the right place.
- **Nothing loads the whole archive.** At a snapshot a minute that is ~525,000 entries a year. The
  page receives only the per-hour rollup and fetches entries an hour at a time as you move
  (`$lib/cursor.js`). Navigation is by timestamp rather than by index into a list nobody holds.
- **Timeline that survives its own success.** The overview is drawn from the rollup alone, bucketed
  into ~90 bars *whatever the span* — hours, then days, weeks, months as the archive grows. Below it
  a detail strip covers only the loaded hour, where per-snapshot controls are affordable again (at
  most 60). Bar height is activity on a log scale, so a handful of changed pixels stays visible next
  to a whole new mural. Gaps cost nothing: the rollup only lists hours that exist, so a week of
  downtime is one step rather than 168.
- **Comparison baselines as offsets, not a list.** "A minute ago", "an hour", "a week" — resolved to
  the nearest archived snapshot, and disabled when the archive does not reach back that far rather
  than silently clamping to the oldest entry and calling it a month.
- **Provenance.** Every recovered snapshot says where it came from, what resolution it was recovered
  at, and links to the original Wayback capture.
- **Diff.** Pick any two moments. Changes are classified, not just counted:

  | | |
  |---|---|
  | **Painted** | was unpainted, now painted |
  | **Recoloured** | painted in both, different colour |
  | **Erased** | was painted, now unpainted |

  Five view modes — highlight, swipe, cross-fade, before, after — plus a list of changed areas,
  clustered and sorted by size, each one a click away from being framed on screen.

The comparison runs in a Web Worker; 25.2 million pixels is too much to do between animation frames.

Pixeldrain does not serve these files to anonymous requests (a direct `GET` is a 401 even at mode
644), so the viewer proxies every snapshot. The API key never reaches the browser.

## Running it

```bash
cp .env.example .env
```

Fill in `PIXELDRAIN_API_KEY` — the same credential amq-plus uses, in the same Basic-auth shape
(empty username, key as password). Then:

```bash
docker compose up -d --build
```

The viewer is on `http://localhost:3000`. The archiver captures on boot and then every minute; no
host crontab is involved, the schedule lives inside the container.

Set `PUBLIC_ORIGIN` to the real public URL when running behind a reverse proxy.

### Without Docker

```bash
cd archiver && npm install && node --env-file=../.env src/index.js
```

```bash
cd web && npm install && npm run dev
```

## Archiver commands

| Command | What it does |
|---|---|
| `npm start` | Schedule per minute and stay up (the container default) |
| `npm run capture` | One capture, then exit |
| `npm run verify` | Check credentials and upstream, write nothing |
| `npm run audit` | Re-download every snapshot, decode it, re-hash it |
| `npm run backfill` | Import history from the Wayback Machine |
| `npm run signals` | Archive the site's Signal Archive, media included (run by hand) |
| `npm run timelapse` | Mirror the community timelapse renders |
| `npm test` | Unit tests for the pixel logic |

Backfill accepts `--dry-run`, `--limit N`, `--from <iso>`, `--to <iso>` and `--force`. It is
idempotent: captures already present are skipped by timestamp, and identical content is stored once
and referenced. Rerunning it later picks up anything Wayback has crawled since.

`scripts/verify-backfill.js` re-downloads each original capture from Wayback and checks that
decimating the stored image reproduces it exactly. Worth running after any change to the import
path — it is what caught the alpha-premultiplication bug described above.

`--once --at <iso>` files a capture under a given hour, to recover a slot a failed run missed. It
captures the wall as it is *now* regardless — it does not travel back in time.

`npm run audit` is the one worth running on a schedule. It catches the failure an archive actually
dies of: a file that uploaded fine, still exists, still has the right byte count, and no longer
decodes to the picture it claims to be.

## Development

The wall can sit unchanged for hours, which makes compare mode impossible to work on against the
real archive — there is nothing to diff. To seed a throwaway archive with two deliberately different
snapshots:

```bash
cd archiver && node --env-file=../.env scripts/seed-demo.js
```

It applies one edit of each kind and prints the exact counts, so it doubles as a test oracle: the
viewer's numbers must match it. Point `PIXELDRAIN_ROOT` at `/wall_archive_demo` to view it. The
script refuses to write to the live archive root.

## Costs and scale

| | |
|---|---|
| Capture, wall changed | 408 requests, ~3.3 MB, ~13 s |
| Capture, nothing changed | 408 conditional requests, **0 bytes**, ~11 s, no pixel work |
| Live snapshot | 2.47 MB (lossless, indexed PNG — 35 colours) |
| Recovered snapshot | ~3 MB (truecolour; the overview render is anti-aliased into tens of thousands of shades, so a palette cannot hold it) |
| Recovered history | ~120 MB one-off for all 43 captures |
| Signal archive | ~93 MB for 43 signals, media included |
| Phase 1 timelapse | 819 MB, mirrored once |
| Manifest churn | ~20 KB per capture (hour shard + rollup + head) |
| Worst case | ~3.5 GB/day if the wall changes every single minute |
| Realistic | far less — unchanged minutes store nothing new |

**On load.** A minute cadence means 408 conditional requests a minute, ~588,000 a day. They are
cheap (304s, no body) and they are answered by Cloudflare rather than the origin — the tiles come
back `cf-cache-status: HIT` — so this is edge traffic, not load on someone's server. Requests go 12
at a time with retry backoff under a `User-Agent` that identifies the archiver, and a capture takes
~11 s of each 60 s tick. `ARCHIVE_CRON` dials the cadence back if you would rather be gentler;
`TILE_CONCURRENCY` and `TILE_BATCH_DELAY_MS` slow each sweep down.

## Notes

- Upstream geometry is configurable (`WALL_*`) but the defaults are read from the site's own bundle.
  If the wall is ever resized, set them; the archiver does not auto-detect.
- Only the map and the signals are archived. The site's websocket carries live placements with user
  attribution, which would make a far richer record — and a much larger project.
- The viewer proxies everything and ships no public write path. The signals are photographs real
  people submitted publicly; keep the deployment private if that matters to you.
