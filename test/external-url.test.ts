import { expect, it } from 'vitest'
import { isSafeExternalUrl } from '../src/main/external-url'

it('allows http and https URLs', () => {
  expect(isSafeExternalUrl('https://agentshot.si/')).toBe(true)
  expect(isSafeExternalUrl('http://localhost:3000/docs')).toBe(true)
  expect(isSafeExternalUrl('HTTPS://github.com/hormuz-labs/agentshot')).toBe(true)
})

it('rejects non-web protocols and invalid URLs', () => {
  for (const bad of [
    'file:///C:/Windows/System32/cmd.exe',
    'ms-msdt:/id PCWDiagnostic',
    'search-ms:query=test',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'smb://server/share',
    'manul://project/media/a.mp4',
    '',
    'not a url',
  ]) {
    expect(isSafeExternalUrl(bad), bad).toBe(false)
  }
})
