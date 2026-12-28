import * as esbuild from 'esbuild'
import { rm } from 'node:fs/promises'
import { copyGrammar, nodeBundle } from './scripts/bundle-options.mjs'

const watch = process.argv.includes('--watch')

/** Node bundles, written to dist/<name>.cjs. */
const node = { extension: 'src/extension/extension.ts', worker: 'src/extension/worker.ts', reader: 'src/core/reader-thread.ts', mcp: 'src/mcp/main.ts', cli: 'src/cli/main.ts' }

if (!watch) await rm('dist', { recursive: true, force: true })
await copyGrammar('dist')

const contexts = await Promise.all([
  esbuild.context({ ...nodeBundle, entryPoints: node, outdir: 'dist', outExtension: { '.js': '.cjs' }, logLevel: 'info', sourcemap: watch }),
  // Not minified: what is shipped can be read.
  esbuild.context({ entryPoints: ['src/webview/main.ts', 'src/webview/sidebar.ts'], bundle: true, format: 'iife', platform: 'browser', target: 'es2023', outdir: 'dist/webview', logLevel: 'info', sourcemap: watch }),
])
for (const context of contexts) {
  if (watch) await context.watch()
  else {
    await context.rebuild()
    await context.dispose()
  }
}
