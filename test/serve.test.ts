import { request } from 'node:http'
import { resolve } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { startServer } from '../src/cli/serve'
import { Session } from '../src/core/session'
import { fixture, wasmDir } from './helpers/project'

let url: string
const opened: string[] = []
beforeAll(async () => {
  url = await startServer({ session: new Session(fixture('basic'), { wasmDir }), locale: 'en', port: 0, assets: resolve('src/webview'), open: (file, line) => opened.push(`${file}:${line}`) })
})
const api = async (method: string, params: object): Promise<{ result?: unknown; error?: string }> =>
  (await fetch(`${url}api/${method}`, { method: 'POST', body: JSON.stringify(params) })).json() as Promise<{ result?: unknown; error?: string }>

it('answers the requests of the map view', async () => {
  expect((await api('project', {})).result).toMatchObject({ name: 'basic', stats: { endpoints: 3 } })
  expect((await api('flow', { id: 'nope' })).error).toBe('Unknown endpoint: nope')
  expect((await api('reach', { node: 'dto:shop.OrderForm' })).result).toMatchObject([{ http: 'POST', path: '/orders' }])
  const file = 'src/main/java/shop/OrderService.java'
  expect((await api('source', { file, line: 1 })).result).toMatchObject({ from: 1 })
  await api('open', { file, line: 3 })
  expect(opened).toEqual([`${resolve(fixture('basic'), file)}:3`])
})

it('serves nothing outside the analysis', async () => {
  for (const file of ['../../../package.json', 'src/test/java/shop/OrderControllerTest.java', resolve('package.json')]) {
    expect((await api('source', { file, line: 1 })).error).toMatch(/not part of the analysis/)
    expect((await api('open', { file, line: 1 })).error).toMatch(/not part of the analysis/)
  }
  expect(opened).toHaveLength(1)
})

it('refuses other origins and rebound host names', async () => {
  const status = (headers: Record<string, string>): Promise<number | undefined> =>
    new Promise((done) => request(`${url}api/project`, { method: 'POST', headers }, (r) => done(r.resume().statusCode)).end('{}'))
  expect(await status({ host: 'evil.example' })).toBe(403)
  expect(await status({ origin: 'https://evil.example' })).toBe(403)
  expect(await status({})).toBe(200)
})
