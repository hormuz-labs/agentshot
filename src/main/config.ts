// Per-user settings in <userData>/config.json (paths the user chose or AgentShot discovered, preferences).
import { app } from 'electron'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserMode, SpeechPerformance, WhisperConfig } from '../shared/types'

export type Config = {
  whisper?: WhisperConfig
  /** Measured speech settings; auto GPU, Base beam 5, and conservative CPU use by default. */
  speechPerformance?: SpeechPerformance
  /** open project tabs, restored on launch */
  tabs?: { open: string[]; active: string | null }
  /** which browser the agent's bsk drives (default: AgentShot's own) */
  browser?: { mode: BrowserMode }
  /** the first-run answers: both opt-in, both off unless ticked (see src/shared/telemetry.ts) */
  telemetry?: { usage: boolean; crashes: boolean; asked: boolean }
  /** the look: light (the default), dark, or the system's */
  theme?: 'light' | 'dark' | 'system'
  /** where the AgentShot key's models are reached (gateway.ts): unset means AgentShot's own gateway */
  gateway?: string
  /** who is signed in to AgentShot (account.ts); their key is in the keychain */
  account?: { email?: string; keyId?: string }
  /** while signed in, keep this computer reachable for the person's phones signed in to the same account (unset: yes) */
  accountPhones?: boolean
  /** share this computer as a cloud worker: a separate headless AgentShot worker runs alongside (its key is in the keychain) */
  cloudWorker?: { share: boolean }
}

const file = () => join(app.getPath('userData'), 'config.json')
const backup = () => join(app.getPath('userData'), 'config.json.bak')
const temp = () => join(app.getPath('userData'), `config.json.${process.pid}.${Date.now()}.tmp`)

/** Parse a config file and reject anything that is not a plain JSON object. */
function readValid(path: string): Config | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Config : null
  } catch {
    return null
  }
}

let cache: Config | null = null

export function getConfig(): Config {
  if (!cache) {
    // A truncated write or full disk can leave invalid JSON in config.json.
    // Recover the last known-good snapshot instead of silently dropping all settings.
    cache = readValid(file()) ?? readValid(backup()) ?? {}
  }
  return cache
}

export function setConfig(patch: Partial<Config>): Config {
  const next: Config = { ...getConfig(), ...patch }
  const target = file()
  const bak = backup()
  const previousValid = readValid(target) !== null ? readFileSync(target, 'utf8') : null
  const scratch = temp()
  try {
    writeFileSync(scratch, JSON.stringify(next, null, 1))
    if (previousValid !== null) writeFileSync(bak, previousValid)
    renameSync(scratch, target)
  } catch (error) {
    // Never leave a partial temp file behind; the previous config.json and its
    // backup stay intact on disk so the next launch still has valid settings.
    try { unlinkSync(scratch) } catch { /* already gone */ }
    throw error
  }
  cache = next
  return next
}
