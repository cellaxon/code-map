const YIELD_EVERY_MS = 30
const nextTurn = (): Promise<void> => new Promise((done) => setImmediate(done))

/** Returns what to call between the steps of long work: now and then it lets the thread answer messages. */
export function pacer(): () => Promise<void> {
  let rested = performance.now()
  return async () => {
    if (performance.now() - rested <= YIELD_EVERY_MS) return
    await nextTurn()
    rested = performance.now()
  }
}
