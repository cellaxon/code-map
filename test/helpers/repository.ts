import { execFileSync } from 'node:child_process'
import { expect } from 'vitest'
import type { Impact } from '../../src/core/types'
import { analyzeAt, tempProject } from './project'

/** A project under version control, to change after its first commit. */
export function repository(content: Record<string, string>) {
  const { root, write } = tempProject(content)
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  const commit = (): string => (git('add', '-A'), git('commit', '-q', '-m', 'x'))
  commit()
  const change = (file: string, ...pairs: [string, string][]): void => write(file, pairs.reduce((text, [from, to]) => (expect(text).toContain(from), text.replace(from, to)), content[file] ?? ''))
  return { root, write, git, commit, change, impact: async (base = '') => (await analyzeAt(root)).impact(base) }
}

export const apis = (i: Impact): string[] => i.apis.map((e) => [e.http, e.path, e.state, e.was && `was ${e.was}`, e.uncertain && 'uncertain', ...e.by.map((n) => i.code[n]?.label)].filter(Boolean).join(' '))
export const code = (i: Impact): string[] => i.code.map((c) => [c.change, c.kind, c.label, c.detail && `(${c.detail})`, c.apis].filter((x) => x !== undefined).join(' '))
