# MimoAlbum product spec

Living document. Update the **Status** lines in the same PR that changes them. Last updated: 2026-12-29
(after #55, app at 0.2.0-beta.x). Items marked _(guess)_ are not confirmed by code, tests or the owner.

## What MimoAlbum is
A local-first Windows desktop app (Electron) for a personal photo and video library. All AI runs on
this computer; media, thumbnails, faces, embeddings and file names never leave it.

## The three goals
Everything else in the app (import, grid, viewer, albums, settings, updates) exists to serve these.

### Goal 1: Remove near-duplicate photos to save space and cut clutter
**Outcome:** the app finds groups of extremely similar photos (exact copies, re-saves, burst shots,
edits of the same shot), suggests which one to keep, and lets the user remove the rest safely.

**Status: not started as a feature. Building blocks exist.**
- Exists: a CLIP image embedding for every photo and video (`ai/indexer.ts`). "Find similar" (#27) ranks
  photos by cosine similarity from one photo at a time (`shared/semantic.ts`: copies and bursts score
  about 0.95+, threshold 0.75).
- Exists: metadata for keep/remove choices: size, resolution, date, camera (`library/metadata.ts`).
- Gap: no library-wide grouping. Nothing scans all pairs and builds duplicate groups.
- Gap: no exact-duplicate detection (no file hash). The `edge/` fixtures include duplicates, but nothing uses them.
- Gap: no "best shot" pick (resolution, sharpness, faces with eyes open, favorites, edits).
- Gap: the app cannot delete or move files at all today. Removing needs a new, careful IPC path
  (Recycle Bin, never permanent delete; undo; never touches files outside imported folders).
- Gap: no report of space saved.

**Proposed approach** _(guess, needs triage)_:
1. Exact copies: content hash (size first, then a fast hash) during scan.
2. Near duplicates: CLIP cosine above a high threshold (about 0.95, tuned on fixtures), plus taken within a
   short time window or same camera to avoid grouping "two different beach photos". A perceptual hash
   (dHash/pHash on the thumbnail) is a cheap second signal that doesn't need AI on.
3. Grouping at 50k items: CLIP vectors are 512-d, so all-pairs is ~1.25 billion dot products. Sort by date
   and compare within windows, or use a simple approximate index. Must meet the nightly scale limits.
4. Review UI: groups with a suggested keeper, one click to send the rest to the Recycle Bin, total space freed.

### Goal 2: Search and categorize photos with natural language, on-device
**Outcome:** type "dog on the beach at sunset" or "receipt from Costco" or "Mom in 2019" and get the right
photos fast; the library is also browsable by people, places and things.

**Status: mostly shipped for search (v0.2 betas). Categorization is thin.**
- Shipped: search by description with CLIP ViT-B/32 q8 (#26). Text and image embeddings, cosine rank,
  blended with classic word matches on place, camera, tag, album (`shared/semantic.ts`).
- Shipped: background indexing of every item; videos use 3 frames (#25). Pause, progress, cancel.
- Shipped: Find similar (#27).
- Shipped: faces: detect (YuNet), fingerprint (SFace), group into people, name, merge, split, search by
  name (#28). Photos only, not videos.
- Shipped: text in photos (PP-OCRv5 Latin), searchable and copyable (#29). Photos only. Latin scripts only.
- Shipped: filters by date, place (offline GeoNames), type, camera; albums, tags, favorites (v0.1).
- Shipped: AI settings: on/off, faces switch, disk used, clear AI data (#30).
- Gap: no automatic categories (e.g. "Food", "Documents", "Screenshots", "Pets") or smart albums. CLIP
  zero-shot labels could provide these cheaply.
- Gap: queries that combine meaning with structure ("beach photos with Mom in 2019") work only partly:
  filters and person names must be set separately _(guess: not checked end to end)_.
- Gap: CLIP ViT-B/32 is small; quality on fine-grained queries is limited. A bigger or multilingual model
  is a later option, traded against download size and speed.
- Reading text on the graphics card uses fixed input sizes (#55). On a GTX 1070, generated 4:3 and 16:9
  photos take about 160 ms instead of 330 ms (processor: 200 ms). Not yet measured on the T400 that
  reported it (target: 400 ms or less).

### Goal 3: Stitch selected videos into vlogs automatically
**Outcome:** select clips (and photos), press one button, and get an edited MP4: the best moments cut
together, music under it with cuts on the beat, consistent color, right aspect ratio.

**Status: not started (planned for v0.4 in ROADMAP.md).**
- Exists: bundled ffmpeg/ffprobe (thumbnails, video frames, metadata); multi-select in the grid;
  per-video CLIP embeddings from 3 frames.
- Gap: key-segment detection (scene changes, motion, faces, CLIP "interesting" score, audio loudness/speech).
- Gap: timeline assembly, transitions, music (user tracks or bundled CC0) with beat detection.
- Gap: color correction (exposure/white-balance normalization across clips, LUT presets).
- Gap: smart reframing for 16:9, 9:16, 1:1.
- Gap: rendering in a worker with progress and cancel, hardware encoding when available, export preview.
- Note: ROADMAP v0.3 (slideshows, memories) shares most of this pipeline; building the render pipeline
  once for both is cheaper _(guess)_.

## AI pipeline
- **Runtime:** ONNX Runtime (onnxruntime-node) in an Electron utility process (`ai-worker.ts`). Main prepares
  images with sharp; the worker never loads sharp. AI reads thumbnails (and a 1280 px in-memory render for
  faces and text), never originals.
- **Models** (pinned URLs + SHA-256 in `src/main/ai/manifests.json`, downloaded on first use):
  CLIP ViT-B/32 q8 (~154 MB), YuNet + SFace int8 (~10 MB), PP-OCRv5 det + Latin rec (~13 MB).
- **Graphics card vs processor:** on first launch AI turns on by default only if a usable graphics card
  is found. DirectML sessions use `graphOptimizationLevel: 'basic'` because the default crashed the q8
  vision model on an NVIDIA T400 (#52). If the AI process crashes natively while loading on the GPU, it
  restarts on the processor for the rest of the run and Settings says so (`ai.gpu_crashed` telemetry).
- **Text on the graphics card** (#55): DirectML is only fast at the first input shape a session sees, so
  each size has its own session (`ai/text-models.ts`), opened when first needed. 16:9, 3:2 and 4:3 photos
  fit a detector size exactly; others are padded by repeating their edges, as padding can change which
  boxes are found. The last 3 detector sizes stay open to limit graphics memory (up to about 1 GB in all).
  If the card fails while reading, text moves to the processor until the AI restarts.
- **Indexers:** search embeddings, faces and text each run in the background, newest first, pausable,
  with progress. Faces and text are add-ons with their own download.
- **Limits** (nightly scale test, `scripts/scale/thresholds.json`): search by description and find similar
  under 300 ms; AI indexing of the AI test library under 60 min on the processor; peak memory under 2 GB.

## Release and auto-update
- Owner runs Actions → Release with `X.Y.Z-beta.N` (pre-release) or `X.Y.Z` (stable, needs approval).
  The workflow builds, runs CI's Windows tests on the packaged app, publishes to GitHub Releases, then
  smoke-tests the installer. The tag is created only on publish, so a failed run can be re-run.
- electron-updater checks GitHub Releases at startup, downloads in the background, shows a Windows
  notification, and installs when the app quits (no prompt to restart). Beta builds and Beta-channel users get pre-releases; stable users don't.
- Open: #23, confirming a beta-to-beta update end to end. While the repo is private, GitHub Releases
  can't serve updates to other users (ROADMAP open decision). No code signing yet.

## CI and constraints
- CI: Linux (typecheck, lint, unit, e2e under xvfb) and Windows (build, e2e, package). Nightly scale test
  on Windows with 50k items, opens a `source:telemetry` issue on regression.
- **Actions storage is 0.5 GB.** The ~190 MB installer artifact is kept only for pushes to main, 3 days
  (#49/#50); e2e reports 3 days, scale results 14 days (#51). Caches (npm, photos, models) use the separate
  10 GB cache limit. New artifacts need a short retention and a reason.
- Tests never download real models; they use stand-ins in `tests/fixtures/ai/`.
- Privacy: telemetry is opt-in and scrubbed (`shared/telemetry.ts`).

## Suggested order _(guess, for the owner to confirm)_
1. Goal 1 (dedup): highest value per effort, reuses CLIP vectors, needs a safe Recycle Bin path first.
2. Goal 2 polish: auto categories, combined queries, faster GPU OCR.
3. Goal 3 (vlogs): largest piece; start with a render pipeline shared with slideshows.
