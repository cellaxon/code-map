import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { onTestFinished, expect, it } from 'vitest'
import { Session } from '../src/core/session'
import { serveMcp } from '../src/mcp/server'
import { fixture, tempProject, wasmDir } from './helpers/project'

interface Reply {
  id: number | null
  result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string }[]; protocolVersion?: string }
  error?: { code: number }
}

function client(session: Session) {
  const input = new PassThrough()
  const output = new PassThrough()
  const waiting = new Map<number | null, (r: Reply) => void>()
  let buffer = ''
  output.setEncoding('utf8').on('data', (d: string) => {
    buffer += d
    for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
      const reply = JSON.parse(buffer.slice(0, i)) as Reply
      buffer = buffer.slice(i + 1)
      waiting.get(reply.id)?.(reply)
    }
  })
  const done = serveMcp({ session, locale: 'en', version: '0', input, output })
  onTestFinished(() => void input.end())
  let next = 1
  const send = (line: string, id: number | null): Promise<Reply> =>
    new Promise((resolve) => {
      waiting.set(id, resolve)
      input.write(`${line}\n`)
    })
  const request = (method: string, params: object = {}): Promise<Reply> => {
    const id = next++
    return send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id)
  }
  const call = async (name: string, args: object = {}): Promise<string> => (await request('tools/call', { name, arguments: args })).result?.content?.[0]?.text ?? ''
  return { input, done, send, request, call }
}

it('answers the handshake before the project is analysed', async () => {
  const never = { root: '', current: () => new Promise(() => undefined) } as unknown as Session
  const c = client(never)
  void c.request('tools/call', { name: 'list_gaps' })
  expect((await c.request('initialize', { protocolVersion: '2025-06-18' })).result?.protocolVersion).toBe('2025-06-18')
  expect((await c.request('initialize', { protocolVersion: '1999-01-01' })).result?.protocolVersion).toBe('2025-11-25')
  expect((await c.request('tools/list')).result?.tools?.map((t) => t.name)).toEqual([
    'list_endpoints',
    'trace_endpoint',
    'find_usages',
    'find_impact',
    'list_gaps',
    'add_entry_point',
    'add_link',
    'mark_checked',
    'remove_annotation',
  ])
})

it('reports protocol errors and closes with its input', async () => {
  const c = client(new Session(fixture('basic'), { wasmDir }))
  expect((await c.send('{nope', null)).error?.code).toBe(-32700)
  expect((await c.request('nope')).error?.code).toBe(-32601)
  expect((await c.request('tools/call', { name: 'nope' })).error?.code).toBe(-32602)
  c.input.end()
  await c.done
})

it('answers questions about the map', async () => {
  const c = client(new Session(fixture('basic'), { wasmDir }))
  expect(await c.call('list_endpoints', { filter: 'post' })).toBe(
    `POST /orders  -> OrderController.create  src/main/java/shop/OrderController.java:20  [writes]

State of the map: 1 gap (entry point candidates 1, uncertain 0, broken records 0, records to check again 0, files not read in full 0). See list_gaps.`,
  )
  expect((await c.call('trace_endpoint', { endpoint: 'GET /orders/{id}' })).split('\n').slice(0, 6)).toEqual([
    '[endpoint] GET /orders/{id}  src/main/java/shop/OrderController.java:15',
    '  [controller] OrderController.find  src/main/java/shop/OrderController.java:15  (shop)',
    '    [service] OrderService.find  src/main/java/shop/OrderService.java:17  (shop)',
    '      [mapper] OrderMapper.selectOrder  src/main/java/shop/OrderMapper.java:7  (shop)',
    '        [sql,read] <select id="selectOrder">  src/main/resources/mapper/OrderMapper.xml:5  (OrderMapper.xml; tables orders)',
    '    [dto,response] OrderView  src/main/java/shop/OrderView.java:3  (shop)',
  ])
  expect(await c.call('trace_endpoint', { endpoint: 'orders' })).toContain('POST /orders')
  expect(await c.call('trace_endpoint', { endpoint: 'nope' })).toContain('No matching endpoint')
  expect(await c.call('find_usages', { name: 'insertOrder' })).toContain('    POST /orders')
  const orders = (await c.call('find_usages', { name: 'orders' })).split('\n')
  expect(orders.slice(orders.findIndex((x) => x.startsWith('[table]'))).slice(0, 3)).toEqual(['[table] orders  src/main/resources/mapper/OrderMapper.xml:5', '    POST /orders  [write]', '    GET /orders/{id}  [read]'])
  const gaps = await c.call('list_gaps')
  expect(gaps).toContain('- OrderService.purge()')
  expect(gaps).toContain('OrderMapper.neverCalled')
})

it('records an addition, uses it in the next answer, and removes it', async () => {
  const read = (f: string): string => readFileSync(join(fixture('basic'), f), 'utf8')
  const java = 'src/main/java/shop'
  const files = ['OrderController', 'OrderService', 'OrderMapper', 'AuditMapper', 'StockClient', 'OrderForm', 'OrderView'].map((n) => `${java}/${n}.java`)
  const { root, write } = tempProject(Object.fromEntries([...files, 'src/main/resources/mapper/OrderMapper.xml'].map((f) => [f, read(f)])))
  const c = client(new Session(root, { wasmDir }))
  const refused = await c.request('tools/call', { name: 'add_entry_point', arguments: { type: 'scheduler', name: 'x', class: 'Nope', method: 'purge' } })
  expect(refused.result).toEqual({ isError: true, content: [{ type: 'text', text: 'There is no class, type or module Nope.' }] })

  const added = await c.call('add_entry_point', { type: 'scheduler', name: 'nightly purge', class: 'OrderService', method: 'purge', note: 'cron' })
  const id = /Recorded (r[0-9a-f]+): scheduler "nightly purge" -> OrderService\.purge\(\)/.exec(added)?.[1] ?? ''
  expect(id).not.toBe('')
  expect(await c.call('list_endpoints', { filter: 'purge' })).toContain('SCHEDULER nightly purge')
  expect(await c.call('list_gaps')).not.toContain('OrderService.purge')

  // The agent edits the code; the next answer already knows.
  write(`${java}/OrderService.java`, read(`${java}/OrderService.java`).replace('orderMapper.deleteExpired();', 'orderMapper.neverCalled();'))
  expect(await c.call('trace_endpoint', { endpoint: 'nightly' })).toContain('needs another look')
  expect(await c.call('list_gaps')).toContain(id)

  expect(await c.call('remove_annotation', { id })).toBe(`Removed ${id}`)
  expect(await c.call('list_gaps')).toContain('- OrderService.purge()')
})

it('lists only so many gaps of a kind, and says how many are left', async () => {
  const c = client(new Session(fixture('gaps'), { wasmDir }))
  const all = await c.call('list_gaps')
  expect(all).not.toContain('larger limit')
  const some = await c.call('list_gaps', { limit: 1 })
  expect(some).toContain('## Uncertain connections: 4')
  expect(some).toContain('... and 3 more')
})

it('keeps a note on a gap that needs nothing, and tells which notes are not needed any more', async () => {
  const code = (body: string): string => `package a;\n@Mapper interface Items { @Select("select 1") int all(); }\nclass Old {\n  Items items;\n  int run() { return ${body}; }\n}\n`
  const { root, write } = tempProject({ 'src/a/Old.java': code('items.all()') })
  const c = client(new Session(root, { wasmDir }))
  expect(await c.call('list_gaps')).toContain('- Old.run()')
  const id = /Recorded (r\w+): Old\.run\(\) {2}src\/a\/Old\.java:5/.exec(await c.call('mark_checked', { class: 'Old', method: 'run', note: 'left over' }))?.[1] ?? ''
  expect(await c.call('list_gaps')).toBe('Looked at before, nothing to add: 1 (not listed)')
  write('src/a/Old.java', code('0'))
  expect(await c.call('list_gaps')).toContain(`## Notes on gaps that are not there any more: 1 (remove_annotation deletes them)\n- ${id} Old.run()`)
})

it('settles the gaps of a class without a method', async () => {
  const { root } = tempProject({
    'src/k/K.java': 'package k; @RestController class K { Om om; @GetMapping("/k") void k() { om.selectByPrimaryKey(1); } }',
    'src/k/Om.java': 'package k;\n@Mapper interface Om extends tk.mybatis.mapper.common.Mapper<Order> {}',
  })
  const c = client(new Session(root, { wasmDir }))
  expect(await c.call('list_gaps')).toContain('- Om.selectByPrimaryKey  src/k/Om.java:2')
  expect(await c.call('mark_checked', { class: 'Om', note: 'built in' })).toMatch(/Recorded r\w+: Om {2}src\/k\/Om\.java:2/)
  expect(await c.call('list_gaps')).toBe('Looked at before, nothing to add: 1 (not listed)')
})
