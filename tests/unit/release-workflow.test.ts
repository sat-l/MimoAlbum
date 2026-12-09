import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(__dirname, '../..', p), 'utf8')
const ci = read('.github/workflows/ci.yml')
const release = read('.github/workflows/release.yml')
const shared = read('.github/actions/test-as-released/action.yml')
const SHARED = 'uses: ./.github/actions/test-as-released'

// Guards for #45: a release must never meet a test CI hasn't run, and a failed run must be retryable.
describe('release workflow', () => {
  it('runs the same tests as CI, which runs them as a beta like a release', () => {
    expect(release).toContain(SHARED)
    const windows = ci.slice(ci.indexOf('\n  windows:'))
    expect(windows).toContain(SHARED)
    expect(windows).toMatch(/version: \d+\.\d+\.\d+-beta\.\d+/)
    // Tests live only in the shared action, so the two can't drift apart.
    for (const wf of [release, windows]) expect(wf).not.toMatch(/playwright test --trace|npm test/)
    expect(shared).toMatch(/npm test/)
    expect(shared).toMatch(/playwright test/)
  })

  it('tests the packaged app before shipping it, in CI and in the release (#47)', () => {
    const packaged = 'playwright test -c playwright.packaged.config.ts'
    const windows = ci.slice(ci.indexOf('\n  windows:'))
    expect(windows.indexOf(packaged)).toBeGreaterThan(windows.indexOf('electron-builder --win'))
    const at = release.indexOf(packaged)
    expect(at).toBeGreaterThan(release.indexOf('electron-builder --win'))
    expect(at).toBeLessThan(release.indexOf('--draft=false'))
  })

  it('creates no tag before publishing, so a failed run can be retried with the same version', () => {
    expect(release).not.toMatch(/git tag|git push/)
    expect(release).not.toContain('--verify-tag')
    const draft = release.indexOf('gh release create')
    const tests = release.indexOf(SHARED)
    expect(tests).toBeGreaterThan(0)
    expect(draft).toBeGreaterThan(tests)
    expect(release).toMatch(/select\(\.draft\)[\s\S]*DELETE/) // clears an earlier try's draft
    expect(release).toContain('--draft=false')
  })

  it('stores the CI installer only for main, for 3 days (#49: Actions storage)', () => {
    const upload = ci.slice(ci.indexOf('\n      - uses: actions/upload-artifact', ci.indexOf('electron-builder --win')))
    const installer = upload.slice(0, upload.indexOf('MimoAlbum-windows-installer') + 200)
    expect(installer).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'")
    expect(installer).toContain('retention-days: 3')
  })
})
