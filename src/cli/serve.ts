import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import { join } from 'node:path'
import type { Session } from '../core/session'
import { errorText, translator, type Locale } from '../shared/messages'
import { pageHtml } from '../shared/page'
import { METHODS } from '../shared/protocol'
import { answer, knownFile } from '../core/requests'

export interface ServeOptions {
  session: Session
  locale: Locale
  /** 0 picks a free port. */
  port: number
  /** Folder with the built map view. */
  assets: string
  open: (file: string, line: number) => void
}

const ASSETS: Record<string, string> = { '/main.js': 'text/javascript', '/main.css': 'text/css' }
const MAX_BODY = 64 * 1024

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = ''
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk
    if (text.length > MAX_BODY) throw new Error('request too large')
  }
  return JSON.parse(text || '{}') as Record<string, unknown>
}

/** Serves the map view on the loopback interface. Resolves with its address. */
export function startServer(o: ServeOptions): Promise<string> {
  const t = translator(o.locale)
  const server = createServer(async (req, res) => {
    const { port } = server.address() as { port: number }
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
    const send = (status: number, type: string, body: string | Buffer): void => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).end(body)
    }
    const { origin, host } = req.headers
    // Other web pages must not reach the project: neither through a rebound name nor across origins.
    if (!host || !hosts.includes(host) || (origin && !hosts.includes(origin.replace(/^http:\/\//, '')))) return send(403, 'text/plain', 'forbidden')
    const path = (req.url ?? '/').split('?')[0] ?? '/'
    if (req.method === 'GET') {
      if (path === '/') {
        const nonce = randomBytes(16).toString('base64')
        return send(200, 'text/html', pageHtml({ scriptSrc: `'nonce-${nonce}'`, styleSrc: "'self'", connectSrc: "'self'", scriptUri: '/main.js', styleUri: '/main.css', nonce, locale: o.locale }))
      }
      const type = ASSETS[path]
      return type ? send(200, type, readFileSync(join(o.assets, path))) : send(404, 'text/plain', 'not found')
    }
    const method = path.replace(/^\/api\//, '') as (typeof METHODS)[number]
    if (req.method !== 'POST' || !path.startsWith('/api/') || !METHODS.includes(method)) return send(404, 'text/plain', 'not found')
    try {
      const params = await readBody(req)
      const analysis = await o.session.current()
      let result: unknown = null
      if (method === 'open') {
        const { file, line } = knownFile(analysis, params)
        o.open(join(o.session.root, file), line)
      } else result = await answer(analysis, method, params)
      send(200, 'application/json', JSON.stringify({ result }))
    } catch (e) {
      send(200, 'application/json', JSON.stringify({ error: errorText(t, e) }))
    }
  })
  return new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(o.port, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}/`))
  })
}
