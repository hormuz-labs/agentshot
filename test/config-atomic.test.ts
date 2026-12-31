import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

let dir: string

async function freshConfig() {
  vi.resetModules()
  vi.doMock('electron', () => ({
    app: {
      getPath: (name: string) => (name === 'userData' ? dir : join(dir, name)),
      getVersion: () => '0.0.0-test',
    },
  }))
  const C = await import('../src/main/config')
  const configPath = join(dir, 'config.json')
  const backupPath = join(dir, 'config.json.bak')
  return {
    C,
    configPath,
    backupPath,
    scratchFiles: () => readdirSync(dir).filter((n) => n.startsWith('config.json.') && n.endsWith('.tmp')),
  }
}

beforeEach(() => {
  vi.doUnmock('node:fs')
  vi.doUnmock('electron')
  vi.resetModules()
  dir = mkdtempSync(join(tmpdir(), 'agentshot-cfg-'))
})

describe('config.json atomic writes and recovery', () => {
  it('writes valid JSON with a backup and leaves no temp files', async () => {
    const { C, configPath, backupPath, scratchFiles } = await freshConfig()
    const first = C.setConfig({ theme: 'dark' })
    expect(first.theme).toBe('dark')
    expect(JSON.parse(readFileSync(configPath, 'utf8')).theme).toBe('dark')
    expect(existsSync(backupPath)).toBe(false) // no prior config to back up

    const second = C.setConfig({ accountPhones: false })
    expect(second).toMatchObject({ theme: 'dark', accountPhones: false })
    expect(JSON.parse(readFileSync(backupPath, 'utf8'))).toMatchObject({ theme: 'dark' })
    expect(readFileSync(configPath, 'utf8')).toContain('accountPhones')
    expect(scratchFiles()).toEqual([])
  })

  it('recovers from the backup when config.json is truncated mid-write', async () => {
    const first = await freshConfig()
    first.C.setConfig({ theme: 'light' })
    first.C.setConfig({ accountPhones: true }) // writes previous snapshot to .bak
    writeFileSync(first.configPath, '{"theme":"li') // simulated crash mid-write

    const second = await freshConfig()
    expect(second.C.getConfig()).toEqual({ theme: 'light' }) // last known-good snapshot before truncation
  })

  it('falls back to an empty config when both primary and backup are corrupt', async () => {
    const { C, configPath, backupPath } = await freshConfig()
    writeFileSync(configPath, '{bad')
    writeFileSync(backupPath, '[1,2,3]')
    expect(C.getConfig()).toEqual({})
  })

  it('preserves the previous config and removes scratch files when a write fails', async () => {
    let failTemp = false
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:fs')>()
      return {
        ...actual,
        writeFileSync: (p: unknown, data: unknown, ...rest: unknown[]) => {
          if (failTemp && String(p).endsWith('.tmp')) throw new Error('ENOSPC: no space left on device')
          return (actual.writeFileSync as (...a: unknown[]) => void)(p, data, ...rest)
        },
      }
    })
    const first = await freshConfig()
    first.C.setConfig({ theme: 'dark' })
    first.C.setConfig({ accountPhones: true }) // establishes config.json.bak
    const before = readFileSync(first.configPath, 'utf8')
    failTemp = true
    expect(() => first.C.setConfig({ theme: 'system' })).toThrow(/ENOSPC/)
    expect(readFileSync(first.configPath, 'utf8')).toBe(before)
    expect(first.scratchFiles()).toEqual([])
    vi.doUnmock('node:fs')

    const second = await freshConfig()
    expect(second.C.getConfig()).toMatchObject({ theme: 'dark', accountPhones: true })
    expect(existsSync(second.backupPath)).toBe(true)
  })
})
