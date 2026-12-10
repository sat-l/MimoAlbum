import { describe, expect, it } from 'vitest'
import { sessionOptions } from '../../src/main/ai/engine-core'

describe('AI session options', () => {
  it('uses only basic graph optimizations on the graphics card (#52: the default crashes DirectML)', () => {
    expect(sessionOptions('gpu')).toEqual({ executionProviders: ['dml', 'cpu'], graphOptimizationLevel: 'basic' })
  })

  it('keeps the full optimizations on the processor', () => {
    expect(sessionOptions('cpu')).toEqual({ executionProviders: ['cpu'] })
  })
})
