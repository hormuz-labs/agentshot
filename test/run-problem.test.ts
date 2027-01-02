import { describe, expect, it } from 'vitest'
import { runProblem } from '../src/shared/run-problem'

describe('runProblem', () => {
  it('suggests the model picker when the model is overloaded', () => {
    expect(runProblem('503 UNAVAILABLE: This model is currently experiencing high demand')).toBe(
      'The AI service is overloaded right now. Wait a moment and ask again, or pick another model in the model picker under the message box.',
    )
  })
})
