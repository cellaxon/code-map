import { appendFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

/** Things people do with the map because they want to decide something, not mere viewing. */
export type UsageAction = 'open' | 'confirm' | 'check' | 'method-path' | 'method-apis'

/**
 * Notes on this computer which actions were used, to judge later whether the map earns its place.
 * Nothing is sent anywhere, and no path, class name or project name is written.
 */
export class UsageLog {
  readonly file: string

  constructor(
    private readonly dir: string,
    private readonly failed: (e: unknown) => void,
  ) {
    this.file = join(dir, 'usage.jsonl')
  }

  async add(action: UsageAction, projectRoot: string): Promise<void> {
    const project = createHash('sha256').update(projectRoot).digest('hex').slice(0, 8)
    try {
      await mkdir(this.dir, { recursive: true })
      await appendFile(this.file, `${JSON.stringify({ at: new Date().toISOString(), project, action })}\n`)
    } catch (e) {
      this.failed(e)
    }
  }
}
