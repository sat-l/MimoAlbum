# MimoAlbum roadmap

Each release is one full turn of the loop: build, beta, feedback, fix, stable.

## v0.1: Organizer
- Import folders (watch for changes); photos (JPEG, PNG, HEIC, RAW previews) and videos (MP4, MOV).
- Local library database (SQLite) with EXIF/metadata extraction (date, camera, GPS).
- Fast virtualized thumbnail grid with a thumbnail cache; full-screen viewer with video playback.
- Albums, tags, favorites; filter and search by date, place and type.

## v0.2: On-device AI search
- Image/text embeddings (CLIP-style ONNX model) for natural-language search ("beach at sunset").
- "Find similar" photos; duplicate and near-duplicate detection.
- Face detection and grouping into people (stored only locally).
- Models download on first use; GPU via DirectML when available.

## v0.3: Memories
- Slideshows with transitions and music.
- "On this day" and auto-generated memories (trips, events, people).

## v0.4: Auto video
- Pick photos and videos, and MimoAlbum builds an edited video:
  - Key-moment detection (scene changes, faces, motion, aesthetic scores, reusing v0.2 models).
  - Smart reframing (subject/face-aware crops for 16:9, 9:16, 1:1).
  - Color grading (LUT presets, exposure/white-balance normalization).
  - Music: user tracks or bundled CC0 tracks, cuts aligned to the beat.
  - Export to MP4 on disk (FFmpeg, hardware encoding when available).

## Open decisions
- **Auto-update while the repo is private:** GitHub Releases in a private repo can't serve updates
  to users. Options: make the repo public, or host the update feed on Azure Blob Storage.
- **Code signing:** Azure Trusted Signing before the first public release (avoids SmartScreen warnings).
- **Telemetry backend:** Azure Application Insights once we accept a backend; local log file until then.
- **License:** not chosen yet.
