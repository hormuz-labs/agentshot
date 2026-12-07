// The editor page's projects and uploads: where a file goes, finding a project, when one was opened
// (src/mcp-app/upload.ts, ProjectsPanel.tsx).
import { describe, expect, it } from 'vitest'
import { uploadTarget } from '../src/mcp-app/upload'
import { ago, findProjects } from '../src/mcp-app/ProjectsPanel'

describe('which project a file goes into', () => {
  it('the one on screen when nothing is said (Add files in the editor)', () => expect(uploadTarget(undefined, 'launch')).toBe('launch'))
  it('a new project when one is asked for, even with a project on screen (New project)', () => {
    expect(uploadTarget(null, 'launch')).toBeUndefined()
    expect(uploadTarget(null, undefined)).toBeUndefined()
  })
  it('the one named (the files after the first of a new project)', () => expect(uploadTarget('reel-2', 'launch')).toBe('reel-2'))
  it('a new project when there is none on screen (the start screen with no projects yet)', () => expect(uploadTarget(undefined, undefined)).toBeUndefined())
})

describe('finding a project', () => {
  const projects = [{ folder: 'launch-film', title: 'Launch film' }, { folder: 'reel-2', title: 'Backyard tsunami' }, { folder: 'talk', title: 'Conference talk' }]
  it('by title or folder, whatever the case, ignoring spaces around', () => {
    expect(findProjects(projects, 'TSUNAMI').map(p => p.folder)).toEqual(['reel-2'])
    expect(findProjects(projects, 'launch-').map(p => p.folder)).toEqual(['launch-film'])
    expect(findProjects(projects, '  talk ').map(p => p.folder)).toEqual(['talk'])
  })
  it('all of them for nothing typed, none for no match', () => {
    expect(findProjects(projects, '')).toHaveLength(3)
    expect(findProjects(projects, '   ')).toHaveLength(3)
    expect(findProjects(projects, 'nope')).toEqual([])
  })
})

describe('when a project was last opened', () => {
  const now = 1_000_000_000_000
  it('in words', () => {
    expect(ago(now - 30_000, now)).toBe('just now')
    expect(ago(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(ago(now - 3 * 3600_000, now)).toBe('3 h ago')
    expect(ago(now - 2 * 86400_000, now)).toBe('2 d ago')
  })
  it('nothing when unknown, and never in the future', () => {
    expect(ago(undefined, now)).toBe('')
    expect(ago(now + 60_000, now)).toBe('just now')
  })
})
