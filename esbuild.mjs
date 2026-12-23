import * as esbuild from 'esbuild'
import { copyFile, mkdir, rm } from 'node:fs/promises'

const watch = process.argv.includes('--watch')

/** Node bundles, written to dist/<name>.cjs. */
const node = {}

if (!watch) await rm('dist', { recursive: true, force: true })
await mkdir('dist', { recursive: true })
// The grammar and its runtime are loaded from dist/ at run time; both versions are pinned together.
await copyFile('node_modules/web-tree-sitter/web-tree-sitter.wasm', 'dist/web-tree-sitter.wasm')
await copyFile('node_modules/tree-sitter-java/tree-sitter-java.wasm', 'dist/tree-sitter-java.wasm')

const contexts = await Promise.all([
  esbuild.context({
    entryPoints: node,
    bundle: true,
    external: ['vscode'],
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    outdir: 'dist',
    outExtension: { '.js': '.cjs' },
    logLevel: 'info',
    // web-tree-sitter reads import.meta.url for its default wasm location, which we never use.
    logOverride: { 'empty-import-meta': 'silent' },
    sourcemap: watch,
  }),
])
for (const context of contexts) {
  if (watch) await context.watch()
  else {
    await context.rebuild()
    await context.dispose()
  }
}
