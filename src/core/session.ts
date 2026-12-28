import { statSync } from 'node:fs'
import { join } from 'node:path'
import { analyze, fingerprint, type Analysis, type AnalyzeOptions, type FileCache } from './analyze'
import { STORE_FILE } from './records'
import { LANGUAGES } from './languages'
import { listSources } from './source-files'

/** Keeps one project's map up to date for a process that answers questions about it. */
export class Session {
  private analysis?: Analysis
  private readonly cache: FileCache = new Map()
  private seen = ''
  private running?: Promise<Analysis>

  constructor(
    readonly root: string,
    private readonly options: AnalyzeOptions,
  ) {}

  /** The map for the code as it is now; analyses again when a file changed since the last call. */
  current(): Promise<Analysis> {
    this.running ??= this.refresh().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  private async refresh(): Promise<Analysis> {
    const now = await this.state()
    if (this.analysis && now === this.seen) return this.analysis
    this.analysis = await analyze(this.root, { ...this.options, cache: this.cache })
    // Taken before the analysis: a change made while it ran shows up at the next call.
    this.seen = now
    return this.analysis
  }

  private async state(): Promise<string> {
    let store = ''
    try {
      const s = statSync(join(this.root, STORE_FILE))
      store = `${s.mtimeMs}:${s.size}`
    } catch {
      // no records yet
    }
    return `${store}\n${fingerprint(await listSources(this.root, (this.options.languages ?? LANGUAGES).map((l) => l.files)))}`
  }
}
