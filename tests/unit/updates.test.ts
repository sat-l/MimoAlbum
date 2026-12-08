import { describe, expect, it } from 'vitest'
import { allowPrerelease, isPrerelease } from '../../src/shared/updates'

describe('update channel (#23)', () => {
  it('spots pre-release versions', () => {
    expect(isPrerelease('0.1.0-beta.2')).toBe(true)
    expect(isPrerelease('1.2.0-rc.1')).toBe(true)
    expect(isPrerelease('0.1.0')).toBe(false)
    expect(isPrerelease('0.1.0+build-7')).toBe(false)
  })

  it('lets beta builds find the next beta, whatever the setting', () => {
    expect(allowPrerelease('0.1.0-beta.2', 'stable')).toBe(true) // the default setting: beta.2 must still find beta.3
    expect(allowPrerelease('0.1.0-beta.2', 'beta')).toBe(true)
  })

  it('never offers a beta to a stable build unless the user picks Beta', () => {
    expect(allowPrerelease('0.1.0', 'stable')).toBe(false)
    expect(allowPrerelease('0.1.0', 'beta')).toBe(true)
  })
})
