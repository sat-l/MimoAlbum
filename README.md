# MimoAlbum

A local-first Windows desktop app for organizing photos and videos, searching them with on-device AI,
and turning them into memories and auto-edited videos. Your media never leaves your computer.

See [docs/SPEC.md](docs/SPEC.md) for the goals and where each stands, and [ROADMAP.md](ROADMAP.md) for what's coming.

## Development
Requires Node 22.

```bash
npm install
npm run dev        # run the app with hot reload
npm run check      # typecheck + lint + unit tests
npm run build && npx playwright test   # end-to-end tests (use xvfb-run -a on headless Linux)
npm run dist:win   # build the Windows installer (best run on Windows or in CI)
```

## Releases
GitHub → **Actions → Release → Run workflow** (on `main`), then type a version:
- `0.1.0-beta.1` publishes a beta pre-release.
- `0.1.0` publishes a stable release after approval on the `production` environment.

The workflow creates the tag, builds, tests, publishes the installer to GitHub Releases, then
installs and launches it as a smoke test. Pushing a tag such as `v0.1.0-beta.1` works too.

## Credits
- Place names (offline, from photo GPS): [GeoNames](https://www.geonames.org), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Built by `scripts/build-places.mjs`.
- Photo search: [CLIP ViT-B/32](https://github.com/openai/CLIP) by OpenAI (MIT licence), ONNX conversion by
  [Xenova](https://huggingface.co/Xenova/clip-vit-base-patch32). Downloaded the first time AI is on and run on
  this computer with [ONNX Runtime](https://onnxruntime.ai) (MIT licence). The tokenizer merges
  (`src/main/ai/clip-merges.txt`) come from the same model.
- Faces: [YuNet](https://huggingface.co/opencv/face_detection_yunet) (MIT licence) and
  [SFace](https://huggingface.co/opencv/face_recognition_sface) (Apache 2.0 licence) from the
  [OpenCV Zoo](https://github.com/opencv/opencv_zoo). Downloaded the first time faces are on; faces never leave this computer.
- Text in photos: [PP-OCRv5](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx) text detection and
  [Latin recognition](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx) models from
  [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) (Apache 2.0 licence). Downloaded the first time AI is on.
  The recognizer's character list (`src/main/ai/ocr-latin-chars.json`) comes from the same model.
