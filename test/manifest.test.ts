import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
const manifest = readFileSync('package.json', 'utf8')

it('has every manifest text in both languages', () => {
  const used = [...new Set([...manifest.matchAll(/"%([\w.]+)%"/g)].map((m) => m[1]))].sort()
  expect(Object.keys(read('package.nls.json')).sort()).toEqual(used)
  expect(Object.keys(read('package.nls.ko.json')).sort()).toEqual(used)
})

it('does not let a repository choose the program that opens files', () => {
  const { contributes } = read('package.json') as { contributes: { configuration: { properties: Record<string, { scope: string }> } } }
  expect(Object.entries(contributes.configuration.properties).map(([k, v]) => [k, v.scope])).toEqual([
    ['codemap.openWith', 'machine'],
    ['codemap.codeLens', 'resource'],
    ['codemap.ideaPath', 'machine'],
  ])
})

it('keeps every command out of the command palette', () => {
  const { contributes } = read('package.json') as { contributes: { commands: { command: string }[]; menus: Record<string, { command: string; when: string }[]> } }
  expect(contributes.menus.commandPalette).toEqual(contributes.commands.map(({ command }) => ({ command, when: 'false' })))
})
