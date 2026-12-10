# MimoAlbum: working agreement for Claude

MimoAlbum is a local-first **Windows** desktop app (Electron + TypeScript + React) for organizing
photos and videos, searching them with on-device AI, making memories/slideshows, and auto-creating
edited videos. There is **no backend in v0.x**: user media never leaves the machine.

## Layout
- `src/main/`: Electron main process (filesystem, FFmpeg, AI inference, settings, updates).
- `src/preload/`: the only bridge to the UI. Exposes `window.mimo` (typed by `src/shared/ipc.ts`).
- `src/renderer/`: React UI. No Node access; everything goes through `window.mimo`.
- `src/shared/`: pure TypeScript logic shared by both sides. **Put testable logic here.**
- `src/main/library/`: media metadata (exifr for EXIF, bundled ffprobe for video), SQLite library, folder scanning/watching.
- `src/main/thumbs/`: thumbnails (sharp; HEIC via heic-decode in a worker thread; video frames via bundled ffmpeg), served to the UI as `mimo-thumb://item/<id>`. Full-size media (with Range support for video seeking) is served as `mimo-media://item/<id>`; both only serve library items by id.
- `src/main/ai/`: on-device AI. `models.ts` downloads the model (fixed URLs + SHA-256 in `manifest.ts`)
  the first time AI is on; `engine.ts` runs it in an Electron utility process (`ai-worker.ts`,
  onnxruntime-node, DirectML on the graphics card or the processor). AI reads thumbnails, not originals;
  faces (`face-*.ts`, `shared/faces.ts`; YuNet + SFace) and text in photos (`text-*.ts`, `shared/ocr.ts`;
  PaddleOCR PP-OCRv5) are add-ons with their own download; they read a 1280 px rendering
  from the thumbnailer that is kept in memory only. Images are prepared in main: the AI process never loads sharp.
  Tests use tiny stand-in models in `tests/fixtures/ai/` (`node scripts/generate_ai_fixtures.mjs`);
  never download the real model in tests or CI.
- Native/binary deps must be listed under `asarUnpack` in `electron-builder.yml`, and so must every package
  a worker that runs from `app.asar.unpacked` (AI, HEIC) needs at runtime, including their dependencies.
  `tests/packaged/` checks this on the packaged app (CI Windows job and the release, before publishing):
  `MIMO_PACKAGED_APP=<exe> npx playwright test -c playwright.packaged.config.ts`.
- `tests/unit/`: Vitest, for pure logic. `tests/e2e/`: Playwright driving the real Electron app.
- `tests/fixtures/`: tiny generated test media (`media/`: formats and metadata; `edge/`: orientations
  1-8, nested folders, duplicates, Unicode names), each with an `expected.json`. See its README.
  Regenerate with `python3 scripts/generate_media_fixtures.py` (needs Pillow, pillow-heif, ffmpeg).
  Never commit third-party photos; add new cases to the generator instead.

## Commands
- `npm run check`: typecheck + lint + unit tests. Run before every commit.
- `npm run build && xvfb-run -a npx playwright test --trace off`: e2e on Linux (in this container).
- `npm run dev`: run the app with hot reload.
- Windows installer and Windows e2e run in GitHub Actions (`.github/workflows/ci.yml`). Only pushes to
  main keep the installer as an artifact, for 3 days (#49): Actions storage is 0.5 GB.
- Nightly scale test (`.github/workflows/nightly-scale.yml`, Windows): 50,000 items from cached Unsplash
  Lite photos (never commit them); limits in `scripts/scale/thresholds.json`; a regression opens a
  `source:telemetry` issue. Local dry run: `node scripts/scale/build-library.mjs <jpgDir> <out> 3000`,
  then `SCALE_LIBRARY=<out> npx playwright test -c playwright.scale.config.ts`. The AI part (#31: indexing,
  memory, description search, find similar; processor only) also needs the real models:
  `node scripts/scale/fetch-models.mjs <models>`, then add `SCALE_AI_LIBRARY=<a few hundred photos> SCALE_MODELS=<models>`.
  Model URLs and SHA-256 live in `src/main/ai/manifests.json` (CI caches the models by its checksum).

## Rules
- Security: keep `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Validate every
  IPC input in the main process. Never load remote content into the app window.
- Privacy: telemetry is opt-in (default off) and must go through `src/shared/telemetry.ts`, which
  scrubs paths/file names. Never send media, thumbnails, file names, paths, faces or embeddings anywhere.
- Every feature ships with tests: unit tests for logic, an e2e test for each user-visible flow
  (use `data-testid` attributes). Bugs get a failing test first.
- Heavy work (thumbnails, AI, video rendering) runs off the UI thread (worker/utility process) and
  must be cancellable with progress reporting.
- Keep it cross-platform-clean (`path.join`, no hard-coded `\\`) even though Windows is the only target.
- Product spec: `docs/SPEC.md` (the three goals, status and gaps). A PR that ships or changes a feature
  updates its Status lines.
- Small PRs, one issue each. Branch `claude/<issue-number>-<slug>`. PR body links `Closes #N`.

## Factory workflow (GitHub labels drive it)
1. New issues arrive with `status:needs-triage`.
2. Triage adds `type:*`, `area:*`, `priority:*`, acceptance criteria, a milestone, and sets
   `status:needs-approval`.
3. The owner approves by setting `status:ready`. **Only build issues labeled `status:ready`.**
4. Development: `status:in-progress` -> PR -> CI green -> `status:in-review`.
5. The owner merges. Releases: the owner runs Actions → Release → Run workflow with `X.Y.Z-beta.N`
   (beta) or `X.Y.Z` (stable, needs approval). Claude sessions can't create tags. The tag appears only
   when the release publishes, so a failed run can be re-run with the same version. Release tests =
   CI's Windows job (`.github/actions/test-as-released`, run as a beta); keep it that way.
6. After a release: smoke test runs in CI; feedback and telemetry become new issues
   (`source:telemetry` / `source:feedback`).

Never merge PRs, push to `main`, or create release tags unless the owner explicitly asks.
