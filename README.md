# MimoAlbum

A local-first Windows desktop app for organizing photos and videos, searching them with on-device AI,
and turning them into memories and auto-edited videos. Your media never leaves your computer.

See [ROADMAP.md](ROADMAP.md) for what's coming.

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
Push a tag: `v0.1.0-beta.1` publishes a beta pre-release; `v0.1.0` publishes a stable release
after approval. GitHub Actions builds, tests, publishes the installer, and smoke-tests it.

## Credits
- Place names (offline, from photo GPS): [GeoNames](https://www.geonames.org), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Built by `scripts/build-places.mjs`.
