import { isAnalysedPath } from '../core/source-files'

export type ChangeKind = 'create' | 'change' | 'delete'

/**
 * Whether a change on disk can alter the map. When a folder is moved or deleted, the only event may be
 * the one for the folder itself, so names without an extension count too.
 */
export function affectsMap(file: string, kind: ChangeKind): boolean {
  if (file === '.codemap/links.json') return true
  if (isAnalysedPath(file)) return true
  return kind !== 'change' && !/\.[^/]*$/.test(file) && isAnalysedPath(`${file}/x.java`)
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
