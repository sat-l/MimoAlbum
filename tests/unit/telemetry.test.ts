import { describe, expect, it } from 'vitest'
import { createTelemetry, scrubProps, type TelemetryEvent } from '@shared/telemetry'

function setup(enabled: boolean) {
  const sent: TelemetryEvent[] = []
  const t = createTelemetry({
    isEnabled: () => enabled,
    sink: { send: (e) => sent.push(e) },
    appVersion: '1.2.3',
    sessionId: 'sess',
    now: () => new Date('2026-01-01T00:00:00Z')
  })
  return { t, sent }
}

describe('telemetry', () => {
  it('sends nothing when the user has not opted in', () => {
    const { t, sent } = setup(false)
    expect(t.track('app.started')).toBe(false)
    expect(sent).toHaveLength(0)
  })

  it('sends events with metadata when opted in', () => {
    const { t, sent } = setup(true)
    expect(t.track('library.import', { count: 3 })).toBe(true)
    expect(sent[0]).toEqual({
      name: 'library.import',
      props: { count: 3 },
      time: '2026-01-01T00:00:00.000Z',
      appVersion: '1.2.3',
      sessionId: 'sess'
    })
  })

  it('rejects malformed event names', () => {
    const { t, sent } = setup(true)
    expect(t.track('Bad Name!')).toBe(false)
    expect(sent).toHaveLength(0)
  })
})

describe('scrubProps', () => {
  it('drops paths, file names, URLs, e-mails and long strings', () => {
    expect(
      scrubProps({
        view: 'grid',
        windows: 'C:\\Users\\me\\Pictures',
        unix: '/home/me/a.jpg',
        file: 'IMG_0001.jpg',
        url: 'https://example.com',
        email: 'me@example.com',
        long: 'x'.repeat(65),
        n: 5,
        nan: Number.NaN,
        ok: true,
        obj: { a: 1 }
      })
    ).toEqual({ view: 'grid', n: 5, ok: true })
  })
})
