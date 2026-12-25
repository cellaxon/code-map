// A small MCP server over stdio (JSON-RPC 2.0, one message per line). It answers the handshake at
// once; the project is analysed when the first tool is called.
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { Session } from '../core/session'
import { errorText, translator, type Locale } from '../shared/messages'
import { mcpText } from './text'
import { createTools } from './tools'

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

interface Request {
  id?: string | number | null
  method?: string
  params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> }
}

export interface ServerOptions {
  session: Session
  locale: Locale
  version: string
  input: Readable
  output: Writable
}

/** Resolves when the client closes the input. */
export function serveMcp({ session, locale, version, input, output }: ServerOptions): Promise<void> {
  const t = translator(locale)
  const tools = createTools(locale)
  const reply = (body: Record<string, unknown>): void => {
    output.write(`${JSON.stringify({ jsonrpc: '2.0', ...body })}\n`)
  }
  const fail = (id: Request['id'], code: number, message: string): void => reply({ id: id ?? null, error: { code, message } })
  let queue: Promise<void> = Promise.resolve()

  const call = async (id: Request['id'], params: Request['params']): Promise<void> => {
    const tool = tools.find((x) => x.name === params?.name)
    if (!tool) return fail(id, -32602, `unknown tool: ${String(params?.name)}`)
    try {
      const text = await tool.run(await session.current(), params?.arguments ?? {})
      reply({ id, result: { content: [{ type: 'text', text }] } })
    } catch (e) {
      reply({ id, result: { isError: true, content: [{ type: 'text', text: errorText(t, e) }] } })
    }
  }

  const handle = (line: string): void => {
    if (!line.trim()) return
    let msg: Request
    try {
      msg = JSON.parse(line) as Request
    } catch {
      return fail(null, -32700, 'parse error')
    }
    if (typeof msg !== 'object' || msg === null || typeof msg.method !== 'string') {
      // Responses to requests we never send are ignored.
      if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg)) return
      return fail(null, -32600, 'invalid request')
    }
    const { id, method, params } = msg
    if (id === undefined) return // notification
    if (method === 'initialize') {
      const wanted = params?.protocolVersion ?? ''
      const protocolVersion = PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0]
      return reply({
        id,
        result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'cellaxon-code-map', title: 'CELLAXON Code Map', version }, instructions: mcpText(locale).instructions },
      })
    }
    if (method === 'ping') return reply({ id, result: {} })
    if (method === 'tools/list') return reply({ id, result: { tools: tools.map(({ run: _, ...tool }) => tool) } })
    // One at a time: a record added by one call must be seen by the next.
    if (method === 'tools/call') queue = queue.then(() => call(id, params))
    else fail(id, -32601, `method not found: ${method}`)
  }

  return new Promise((done) => {
    createInterface({ input }).on('line', handle).on('close', () => void queue.then(done))
  })
}
