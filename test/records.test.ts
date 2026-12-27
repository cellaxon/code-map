import { build } from 'esbuild'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nodeBundle } from '../scripts/bundle-options.mjs'
import type { Analysis } from '../src/core/analyze'
import { addEntryPoint, addLink, confirmRecord } from '../src/core/record-edits'
import { loadRecords, removeRecord, STORE_FILE, today } from '../src/core/records'
import { analyzeAt, tempProject } from './helpers/project'

const LISTENER = `package a;

public class Listener {
    private AuditMapper audit;

    public void onOrder(String event) {
        audit.log(event);
    }

    void other() {}
}
`
const SERVICE = `package a;

public class Publisher {
    private org.springframework.context.ApplicationEventPublisher events;

    public void publish(String event) {
        String copy = event;
        events.publishEvent(copy);
    }
}
`
const FILES = {
  'src/main/java/a/Listener.java': LISTENER,
  'src/main/java/a/Publisher.java': SERVICE,
  'src/main/java/a/AuditMapper.java': 'package a;\n@org.apache.ibatis.annotations.Mapper\npublic interface AuditMapper {\n    @Insert("x")\n    void log(String s);\n}\n',
  'src/main/java/a/C.java': 'package a;\n@RestController\npublic class C {\n    private Publisher p;\n    @GetMapping("/go")\n    public void go() { p.publish("x"); }\n}\n',
}
const LINK = { fromClass: 'Publisher', fromMethod: 'publish', toClass: 'a.Listener', toMethod: 'onOrder', line: 8, note: 'event' }
const status = (a: Analysis) => a.records.map((r) => `${r.status} ${r.line}`)
const code = (run: () => unknown): string => {
  try {
    run()
  } catch (e) {
    return (e as { code?: string }).code ?? String(e)
  }
  return 'accepted'
}

describe('adding records', () => {
  it('extends the path and closes the gap', async () => {
    const { root } = tempProject(FILES)
    const before = await analyzeAt(root)
    expect(before.summary.gaps.entryCandidates.map((c) => c.id)).toEqual(['a.Listener#onOrder(String)'])
    const { id } = addLink(before, LINK)
    const after = await analyzeAt(root)
    const [ep] = after.summary.endpoints
    expect(ep).toMatchObject({ path: '/go', writes: true, data: true })
    expect(after.flow(ep?.id ?? '').edges).toContainEqual({ from: 'm:a.Publisher#publish(String)', to: 'm:a.Listener#onOrder(String)', line: 8, source: 'agent', annId: id })
    expect(after.summary.gaps.entryCandidates).toEqual([])
  })

  it('merges an entry point into the endpoints it applies to', async () => {
    const { root } = tempProject(FILES)
    addEntryPoint(await analyzeAt(root), { type: 'listener', name: 'audit', class: 'Listener', method: 'onOrder', appliesTo: ['GET /go'] })
    const a = await analyzeAt(root)
    expect(a.summary.endpoints.map((e) => `${e.http} ${e.path} ${e.data}`)).toEqual(['GET /go true', 'LISTENER audit true'])
    expect(loadRecords(root).entries[0]).toMatchObject({ method: 'a.Listener#onOrder(String)', appliesTo: ['ep:a.C#go()'] })
  })

  it('settles an uncertain call, until its evidence changes', async () => {
    const mapper = (name: string): string => `package a;\n@org.apache.ibatis.annotations.Mapper\npublic interface ${name} {\n    @Update("x")\n    void go();\n}\n`
    const impl = (name: string): string => `package a;\npublic class ${name} implements Job {\n    private ${name}Mapper m;\n    public void go() { m.go(); }\n}\n`
    const caller = 'package a;\n@RestController\npublic class C {\n    private Job job;\n    @GetMapping("/go")\n    public void b() {\n        job.go();\n        Registry.pick().go();\n    }\n}\n'
    const { root, write } = tempProject({
      'src/main/java/a/Job.java': 'package a;\npublic interface Job { void go(); }\n',
      'src/main/java/a/One.java': impl('One'),
      'src/main/java/a/Two.java': impl('Two'),
      'src/main/java/a/OneMapper.java': mapper('OneMapper'),
      'src/main/java/a/TwoMapper.java': mapper('TwoMapper'),
      'src/main/java/a/C.java': caller,
    })
    const uncertain = (a: Analysis): string[] => a.summary.gaps.uncertain.map((u) => `${u.line} ${u.label}`)
    const edges = (a: Analysis) => a.flow('ep:a.C#b()').edges.filter((e) => e.from === 'm:a.C#b()')
    const before = await analyzeAt(root)
    expect(uncertain(before)).toEqual(['8 ?.go', '7 C.b → One.go, Two.go'])

    const link = { fromClass: 'C', fromMethod: 'b', toMethod: 'go', note: '' }
    const one = addLink(before, { ...link, toClass: 'One', line: 7 })
    const after = await analyzeAt(root)
    expect(uncertain(after)).toEqual(['8 ?.go'])
    expect(edges(after)).toContainEqual({ from: 'm:a.C#b()', to: 'm:a.One#go()', line: 7, source: 'agent', annId: one.id })
    // The other implementation stays on the map as what it is: possible.
    expect(edges(after)).toContainEqual({ from: 'm:a.C#b()', to: 'm:a.Two#go()', line: 7, uncertain: true, note: 'multipleImpl' })
    addLink(after, { ...link, toClass: 'TwoMapper', line: 8 })
    expect(uncertain(await analyzeAt(root))).toEqual([])

    write('src/main/java/a/C.java', caller.replace('job.go();', 'job .go();'))
    const changed = await analyzeAt(root)
    expect(uncertain(changed)).toEqual(['7 C.b → One.go, Two.go'])
    expect(edges(changed)).toContainEqual({ from: 'm:a.C#b()', to: 'm:a.One#go()', line: 7, uncertain: true, note: 'multipleImpl', source: 'agent', annId: one.id, stale: true })
  })

  it('refuses what the code does not support', async () => {
    const { root } = tempProject(FILES)
    const a = await analyzeAt(root)
    const entry = { type: 'listener', name: 'n', class: 'Listener', method: 'onOrder' }
    expect(code(() => addEntryPoint(a, { ...entry, type: 'nope' }))).toBe('entryType')
    expect(code(() => addEntryPoint(a, { ...entry, name: ' ' }))).toBe('nameRequired')
    expect(code(() => addEntryPoint(a, { ...entry, class: 'Nope' }))).toBe('classNotFound')
    expect(code(() => addEntryPoint(a, { ...entry, method: 'nope' }))).toBe('methodNotFound')
    expect(code(() => addEntryPoint(a, { ...entry, class: 'AuditMapper', method: 'log' }))).toBe('noBody')
    expect(code(() => addEntryPoint(a, { ...entry, appliesTo: ['GET /nope'] }))).toBe('unknownEndpoints')
    expect(code(() => addLink(a, { ...LINK, line: 2 }))).toBe('lineOutside')
    expect(existsSync(join(root, STORE_FILE))).toBe(false)
    addLink(a, LINK)
    expect(code(() => addLink(a, LINK))).toBe('duplicate')
  })
})

describe('following the evidence', () => {
  const setup = async () => {
    const p = tempProject(FILES)
    const a = await analyzeAt(p.root)
    addLink(a, LINK)
    addEntryPoint(a, { type: 'listener', name: 'audit', class: 'Listener', method: 'onOrder' })
    return p
  }

  it('is not disturbed by changes outside the method, moved lines or line endings', async () => {
    const { root, write } = await setup()
    write('src/main/java/a/Publisher.java', SERVICE.replace('public class Publisher {', '// one\n// two\npublic class Publisher {').replace('String copy', '\n        String copy').replaceAll('\n', '\r\n'))
    write('src/main/java/a/Listener.java', LISTENER.replace('void other() {}', 'void other() { int changed; }').replaceAll('    ', '\t').replaceAll('\n', '\r\n'))
    expect(status(await analyzeAt(root))).toEqual(['ok 11', 'ok 6'])
  })

  it('asks for another look when the evidence itself changed, and accepts a confirmation', async () => {
    const { root, write } = await setup()
    write('src/main/java/a/Publisher.java', SERVICE.replace('events.publishEvent(copy);', 'events.publishEvent(event);'))
    write('src/main/java/a/Listener.java', LISTENER.replace('audit.log(event);', 'audit.log(event + "!");'))
    const a = await analyzeAt(root)
    expect(status(a)).toEqual(['stale 6', 'stale 6'])
    const [link, entry] = a.records
    expect(code(() => confirmRecord(a, link?.id ?? ''))).toBe('evidenceGone')
    confirmRecord(a, entry?.id ?? '')
    const again = await analyzeAt(root)
    expect(again.records[1]).toMatchObject({ status: 'ok', confirmed: true })
  })

  it('stops applying a record whose code is gone', async () => {
    const { root, write } = await setup()
    write('src/main/java/a/Listener.java', LISTENER.replace('onOrder(String event)', 'onOrder(String event, int n)'))
    const a = await analyzeAt(root)
    expect(a.records.map((r) => r.status)).toEqual(['broken', 'broken'])
    expect(a.summary.endpoints).toHaveLength(1)
    expect(a.summary.gaps.broken).toHaveLength(2)
  })
})

describe('the record file', () => {
  it('loses nothing when several writers work at once', { timeout: 60_000 }, async () => {
    const { root } = tempProject({})
    const outfile = join(root, 'writer.cjs')
    await build({ ...nodeBundle, entryPoints: [resolve('test/bundle/store-writer.ts')], outfile })
    await Promise.all(
      ['a', 'b', 'c', 'd'].map(
        (name) =>
          new Promise<void>((done, fail) => {
            const w = new Worker(outfile, { workerData: { root, count: 15, name } })
            w.once('error', fail)
            w.once('exit', () => done())
          }),
      ),
    )
    const { entries, problem } = loadRecords(root)
    expect(problem).toBeUndefined()
    expect(new Set(entries.map((e) => e.type === 'link' && e.from)).size).toBe(60)
    expect(new Set(entries.map((e) => e.id)).size).toBe(60)
    expect(readdirSync(join(root, '.codemap'))).toEqual(['links.json'])
  })

  it.each([
    ['{"version": 1, "entries": [', 'unreadable'],
    ['{"version": 99, "entries": []}', 'version'],
    ['[]', 'version'],
  ])('keeps the map working without records and never overwrites %s', async (text, problem) => {
    const { root, write } = tempProject(FILES)
    write(STORE_FILE, text)
    const a = await analyzeAt(root)
    expect(a.summary).toMatchObject({ storeProblem: problem, annotations: [], endpoints: [{ path: '/go' }] })
    expect(code(() => addLink(a, LINK))).toBe(problem === 'version' ? 'storeVersion' : 'storeUnreadable')
    expect(readFileSync(join(root, STORE_FILE), 'utf8')).toBe(text)
  })

  it('skips malformed entries and reports them', async () => {
    const { root, write } = tempProject(FILES)
    addLink(await analyzeAt(root), LINK)
    const data = JSON.parse(readFileSync(join(root, STORE_FILE), 'utf8')) as { version: number; entries: unknown[] }
    write(STORE_FILE, JSON.stringify({ ...data, entries: [{ id: 1, type: 'link' }, null, ...data.entries] }))
    const a = await analyzeAt(root)
    expect(a.summary.storeProblem).toBe('invalidEntries')
    expect(status(a)).toEqual(['ok 8'])
  })

  it('removes by ID', async () => {
    const { root } = tempProject(FILES)
    const { id } = addLink(await analyzeAt(root), LINK)
    expect(id).toMatch(/^r[0-9a-f]{10}$/)
    removeRecord(root, id)
    expect(loadRecords(root).entries).toEqual([])
    expect(code(() => removeRecord(root, id))).toBe('noRecord')
  })
})

describe('the date of a record', () => {
  const zone = process.env['TZ']
  afterEach(() => {
    vi.useRealTimers()
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })

  it.each([
    ['Asia/Seoul', '2026-12-27T15:30:00Z', '2026-12-28'],
    ['Asia/Seoul', '2026-12-31T15:00:00Z', '2027-01-01'],
    ['America/Los_Angeles', '2026-03-01T07:59:00Z', '2026-02-28'],
    ['UTC', '2026-01-05T00:00:00Z', '2026-01-05'],
  ])('is the day it is in %s at %s', (tz, now, day) => {
    process.env['TZ'] = tz
    vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] })
    expect(today()).toBe(day)
  })
})
