import { describe, expect, it } from 'vitest'
import { inject } from '../src/index'

describe('host plugin dependencies', () => {
  it('declares the Cordis 4.3 connection:authentication service because connection.admit() reads it from the caller context', () => {
    expect(inject).toContain('connection')
    expect(inject).toContain('connection:authentication')
    expect(inject).not.toContain('connection.authentication')
    expect(inject).toContain('llm')
    expect(inject).toContain('webServer')
  })
})
