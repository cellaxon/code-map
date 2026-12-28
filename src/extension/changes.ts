import { FILE_RULES } from '../core/file-rules'
import { mayHoldSources, rulesFor } from '../core/source-files'

export type ChangeKind = 'create' | 'change' | 'delete'

/** Endings of files, as opposed to folders with a dot in their name such as "order-1.0" or "com.acme.orders". */
const FILE = /(?:~|\.(?:bak|bat|class|cmd|cs|css|csv|gif|gradle|groovy|html?|ico|iml|jar|jpe?g|jsx?|json|jsp|kts?|less|lock|log|mdx?|mjs|pdf|png|properties|py|scss|sh|sql|sum|svg|swp|te?mp|toml|tsx?|txt|vue|war|woff2?|xlsx?|ya?ml|zip))$/i

/**
 * Whether a change on disk can alter the map. When a folder is moved or deleted, the only event may be
 * the one for the folder itself, so whatever could be a folder counts too.
 */
export function affectsMap(file: string, kind: ChangeKind): boolean {
  if (file === '.codemap/links.json' || rulesFor(file, FILE_RULES)) return true
  if (kind === 'change') return false
  return file === '.codemap' || (!FILE.test(file) && mayHoldSources(file, FILE_RULES))
}

/** Runs one job at a time. A request that arrives meanwhile is served by one more run after it. */
export class Coalescer<A> {
  private running?: Promise<void>
  private next?: { arg: A; done: Promise<void> }

  /** `merge` combines the arguments of requests that end up in the same run. */
  constructor(
    private readonly job: (arg: A) => Promise<void>,
    private readonly merge: (a: A, b: A) => A,
  ) {}

  run(arg: A): Promise<void> {
    if (!this.running && !this.next) return this.start(arg)
    if (this.next) this.next.arg = this.merge(this.next.arg, arg)
    else {
      const next = { arg, done: Promise.resolve() }
      next.done = (this.running ?? Promise.resolve()).then(
        () => this.follow(next),
        () => this.follow(next),
      )
      this.next = next
    }
    return this.next.done
  }

  private follow(next: { arg: A }): Promise<void> {
    this.next = undefined
    return this.start(next.arg)
  }

  private start(arg: A): Promise<void> {
    const run = this.job(arg).finally(() => {
      if (this.running === run) this.running = undefined
    })
    return (this.running = run)
  }
}

/** Calls back once things have been quiet for a while: switching branches changes hundreds of files. */
export class Debounce {
  private timer?: NodeJS.Timeout

  constructor(
    private readonly ms: number,
    private readonly callback: () => void,
  ) {}

  hit(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(this.callback, this.ms)
  }

  dispose(): void {
    clearTimeout(this.timer)
  }
}
