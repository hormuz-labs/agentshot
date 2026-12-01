// The editor page keeps one address for a project's files: the hosted server signs a new link each time it is asked,
// and a new address makes the player load the video again (it goes black for a moment). src/mcp-app/media.ts
import { describe, expect, it } from 'vitest'
import { steadyAddress } from '../src/mcp-app/media'

describe('the address the editor plays a project’s files from', () => {
  const first = { dir: '/space/a', url: 'https://mcp.test/media/one.sig/', at: 1_000 }
  it('stays the same while the project does, however often the server signs a new link', () => {
    expect(steadyAddress(first, '/space/a', 'https://mcp.test/media/two.sig/', 1_000 + 30 * 60_000)).toBe(first)
  })
  it('changes for another project', () => {
    expect(steadyAddress(first, '/space/b', 'https://mcp.test/media/b.sig/', 2_000)).toEqual({ dir: '/space/b', url: 'https://mcp.test/media/b.sig/', at: 2_000 })
  })
  it('takes the new link after an hour, long before the old one runs out (six hours)', () => {
    const later = 1_000 + 61 * 60_000
    expect(steadyAddress(first, '/space/a', 'https://mcp.test/media/two.sig/', later)).toEqual({ dir: '/space/a', url: 'https://mcp.test/media/two.sig/', at: later })
  })
  it('starts with the first it is given', () => {
    expect(steadyAddress(undefined, '/space/a', 'u/', 5)).toEqual({ dir: '/space/a', url: 'u/', at: 5 })
  })
})

import { sendThroughMcp } from '../src/mcp-app/media'
describe('when the editor gives up on its video address and has the files sent through MCP instead', () => {
  it('when the chat’s frame refused it', () => {
    expect(sendThroughMcp('refused', 'https://mcp.agentshot.si/media/x/')).toBe(true)
    expect(sendThroughMcp('refused', 'http://127.0.0.1:48620/media/k/')).toBe(true)
  })
  it('not when a public address is only slow to answer (a far-away worker): through MCP is slower still', () => {
    expect(sendThroughMcp('slow', 'https://mcp.agentshot.si/media/x/')).toBe(false)
  })
  it('when this computer’s address doesn’t answer: a frame can block it without a word', () => {
    expect(sendThroughMcp('slow', 'http://127.0.0.1:48620/media/k/')).toBe(true)
    expect(sendThroughMcp('slow', 'http://localhost:48620/media/k/')).toBe(true)
  })
  it('never when it played', () => {
    expect(sendThroughMcp('ok', 'http://127.0.0.1:48620/media/k/')).toBe(false)
  })
})
