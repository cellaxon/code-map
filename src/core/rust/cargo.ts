import type { CrateData } from './model'

const crateName = (name: string): string => name.replaceAll('-', '_')
const folderOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')))
const valueOf = (text: string, key: string): string | undefined => new RegExp(String.raw`(?:^|[\s,{])${key}\s*=\s*["']([^"']*)["']`).exec(text)?.[1]

/** Reads what a Cargo.toml says about names and places. Null for one that only holds a workspace together. */
export function readCargo(file: string, text: string): CrateData | null {
  const crate: CrateData = { dir: folderOf(file), name: '', bins: [] }
  const rename = (name: string, value: string): void => {
    const real = valueOf(value, 'package')
    if (real) (crate.renamed ??= new Map()).set(crateName(name), crateName(real))
  }
  let section = ''
  for (const row of text.split(/\r\n|\r|\n/)) {
    const line = row.replace(/^((?:[^"'#]|"[^"]*"|'[^']*')*)#.*$/, '$1').trim()
    const header = /^\[+\s*([^\]]+?)\s*\]+$/.exec(line)
    if (header) {
      section = header[1] ?? ''
      if (section === 'bin') crate.bins.push({ name: '' })
      continue
    }
    const [name, path] = [valueOf(line, 'name'), valueOf(line, 'path')]
    if (section === 'package' && name && /^name\b/.test(line)) crate.name = crateName(name)
    else if (section === 'lib') crate.lib = { ...crate.lib, ...(name ? { name: crateName(name) } : {}), ...(path ? { path } : {}) }
    else if (/^(?:test|bench|example)$/.test(section) && path) (crate.others ??= []).push(path)
    else if (section === 'bin') Object.assign(crate.bins.at(-1) ?? {}, name ? { name: crateName(name) } : {}, path ? { path } : {})
    else if (/(?:^|\.)dependencies$/.test(section)) rename(/^["']?([\w-]+)/.exec(line)?.[1] ?? '', line)
    else {
      const one = /(?:^|\.)dependencies\.["']?([\w-]+)/.exec(section)?.[1]
      if (one) rename(one, line)
    }
  }
  return crate.name ? crate : null
}
