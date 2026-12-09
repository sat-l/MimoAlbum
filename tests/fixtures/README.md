# Test fixtures

All files here are **generated**, tiny, and license-free (synthetic pixels, no third-party photos).
Regenerate with:

```
pip install Pillow pillow-heif   # plus ffmpeg with libx264 on PATH
python3 scripts/generate_media_fixtures.py
```

The generator is deterministic: running it again produces identical bytes, so `git status` stays clean.
To add a case, add it to the generator (never commit a hand-made or downloaded file).

## `media/`: one file per format and metadata case
Expected values are in `media/expected.json` (read by `tests/unit/metadata.test.ts`).
Many tests count on exactly 12 media files here. Put new edge cases in `edge/` instead.

| File | Covers |
| --- | --- |
| `photo-full.jpg` | Full EXIF: camera, GPS (Paris), time zone +02:00, orientation 6 |
| `photo-no-exif.jpg` | No metadata: date falls back to the file time |
| `photo-bad-date.jpg` | Invalid DateTimeOriginal: falls back to IFD0 DateTime, no time zone |
| `photo-exif.png` / `photo-exif.webp` | EXIF in PNG (eXIf chunk) and WebP; southern/western GPS, UTC-03:00 |
| `photo-phone.heic` | HEIC like a phone: Apple camera, GPS (Sydney), UTC+11:00 |
| `broken-exif.jpg` | Valid image with a garbage EXIF block |
| `corrupt.jpg` / `empty.jpg` | Not an image / zero bytes: import must not crash |
| `video-rotated.mp4` | Rotated 90°, creation time, GPS |
| `video-phone.mov` | QuickTime with creation time and GPS |
| `video-no-meta.mp4` | No metadata |

## `edge/`: file-system and orientation edge cases
Expected values are in `edge/expected.json`, keyed by path relative to `edge/`
(read by `tests/unit/edge-fixtures.test.ts` and `tests/e2e/edge.spec.ts`).

| Path | Covers |
| --- | --- |
| `orientation/orient-1.jpg` … `orient-8.jpg` | Every EXIF orientation. Each must display as 64×48 with a yellow block top-left and a red block top-right (so rotation and mirroring errors both show) |
| `nested/2019/summer/beach/deep.jpg` | Deeply nested folders |
| `dup-a.jpg` + `nested/copies/dup-b.jpg` | Identical files in two places: two library items |
| `Café – été 日本 🎉.jpg`, `Ünïcödé földer/…` | Accents, CJK, emoji, spaces, dots and brackets in file and folder names |
| `notes.txt` | Not media: the scanner skips it |

## Not included
- RAW files: MimoAlbum does not read RAW yet. Add CC0 samples from raw.pixls.us when RAW support is planned.

## ai/
Tiny stand-in CLIP models (`vision.onnx`, `text.onnx`; 8-number embeddings, 3 KB in total) with the same
inputs and outputs as the real ones, so tests run the whole AI path without the 154 MB download.
Also stand-in face models (`detector.onnx` for YuNet, `recognizer.onnx` for SFace, same inputs and outputs):
the detector sees a face in any red 32 x 32 square on the 32 px grid of a 640 x 640 photo; the recognizer
tells "people" apart by which quarter of the face has a magenta patch.
And stand-in text models (`textdet.onnx`, `textrec.onnx`, same inputs and outputs as PP-OCRv5): the detector
marks strongly coloured pixels as text (white and pale colours are not); the recognizer reads a row of
coloured blocks, one letter per colour (see `scripts/generate_ai_fixtures.mjs`).
Regenerate with `node scripts/generate_ai_fixtures.mjs`.

## faces/
Photos of made-up "people" for the stand-in face models (never real faces): 6 photos, 7 faces of 3 people.
Who is where is in `faces/expected.json`. Regenerate with `node scripts/generate_face_fixtures.mjs`.

## text/
Photos with made-up "text" for the stand-in text models: words written as rows of coloured blocks, one
colour per letter. The text in each photo is in `text/expected.json`. Regenerate with
`node scripts/generate_text_fixtures.mjs`.
