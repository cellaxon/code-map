import { copyFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

/**
 * Options shared by every Node bundle; the bundle test uses the same ones as the build.
 * @satisfies {import("esbuild").BuildOptions}
 */
export const nodeBundle = {
  bundle: true,
  external: ['vscode'],
  format: /** @type {const} */ ('cjs'),
  platform: /** @type {const} */ ('node'),
  target: 'node22',
  // The ES module build calls createRequire(import.meta.url), which is empty in a CommonJS bundle.
  alias: { 'web-tree-sitter': join(root, 'node_modules/web-tree-sitter/web-tree-sitter.cjs') },
}

/** The grammars and their runtime are loaded from the bundle's folder; the versions are pinned together. */
export async function copyGrammar(outdir) {
  await mkdir(outdir, { recursive: true })
  await copyFile(join(root, 'node_modules/web-tree-sitter/web-tree-sitter.wasm'), join(outdir, 'web-tree-sitter.wasm'))
  for (const name of ['tree-sitter-java', 'tree-sitter-rust']) await copyFile(join(root, 'node_modules', name, `${name}.wasm`), join(outdir, `${name}.wasm`))
}
