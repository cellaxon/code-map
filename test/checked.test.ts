import { expect, it } from 'vitest'
import type { Analysis } from '../src/core/analyze'
import { addLink, checkGap, confirmRecord, markChecked, uncheckGap } from '../src/core/record-edits'
import { loadRecords } from '../src/core/records'
import { openGaps } from '../src/core/types'
import { analyzeAt, tempProject } from './helpers/project'

const FILE = 'src/a/C.java'
const CODE = `package a;
@Mapper interface Items { @Select("select 1 from item") int all(); }
interface Sender { void send(); }
@Service class Mail implements Sender { Items items; public void send() { items.all(); } }
@Service class Sms implements Sender { Items items; public void send() { items.all(); } }
@RestController class C {
  Items items;
  @GetMapping("/a") void a() { Sender s = pick(1);
    s.send();
  }
  @GetMapping("/b") void b() { Sender s = pick(2);
    s.send();
  }
  Sender pick(int i) { return null; }
}
class Leftover {
  Items items;
  int old() {
    return items.all();
  }
}
`
const project = () => {
  const { root, write } = tempProject({ [FILE]: CODE })
  return { root, now: () => analyzeAt(root), change: (from: string, to: string) => write(FILE, CODE.replace(from, to)) }
}
const asked = (a: Analysis): string[] => [...a.graph.gaps.entryCandidates.map((c) => c.id), ...a.graph.gaps.uncertain.map((u) => u.label)]
const states = (a: Analysis): string[] => a.summary.annotations.map((r) => r.status)
const ALL = ['a.Leftover#old()', 'C.a → Mail.send, Sms.send']

it('does not ask again about a gap that someone has looked at', async () => {
  const p = project()
  const a = await p.now()
  expect(asked(a)).toEqual(ALL)
  markChecked(a, { class: 'Leftover', method: 'old', note: 'nothing calls it' })
  // The second call asks the same question, so one answer is enough.
  markChecked(a, { class: 'C', method: 'b', line: 12, note: 'chosen by a setting' })
  const b = await p.now()
  expect(asked(b)).toEqual([])
  expect(openGaps(b.summary.gaps)).toBe(0)
  expect(states(b)).toEqual(['ok', 'ok'])
  // The map says as before what is not certain.
  expect(b.summary.endpoints.map((e) => e.uncertain)).toEqual([true, true])
})

it('asks again when the code or the candidates have changed', async () => {
  const p = project()
  const a = await p.now()
  markChecked(a, { class: 'Leftover', method: 'old', note: 'nothing calls it' })
  markChecked(a, { class: 'C', method: 'a', line: 9, note: 'chosen by a setting' })
  p.change('  int old() {', '  int old() { items.all();')
  expect(asked(await p.now())).toEqual(['a.Leftover#old()'])
  // Moved, but still the same.
  p.change('@RestController', '\n\n@RestController')
  expect(asked(await p.now())).toEqual([])
  p.change('class Leftover', '@Service class Push implements Sender { Items items; public void send() { items.all(); } }\nclass Leftover')
  const more = await p.now()
  expect(asked(more)).toEqual(['C.a → Mail.send, Sms.send, Push.send'])
  // It is no gap of its own that a note is not needed any more, and a new answer replaces it.
  expect(states(more).toSorted()).toEqual(['ok', 'stale'])
  expect(more.summary.gaps.stale).toEqual([])
  markChecked(more, { class: 'C', method: 'a', line: 9, note: 'also Push' })
  expect(loadRecords(p.root).entries.map((r) => r.note)).toEqual(['nothing calls it', 'also Push'])
  expect(asked(await p.now())).toEqual([])
})

it('refuses what is not a gap, and asks for a reason', async () => {
  const p = project()
  const a = await p.now()
  const mark = (input: Partial<Parameters<typeof markChecked>[1]>) => () => markChecked(a, { class: 'C', method: 'a', note: 'x', ...input })
  expect(mark({ line: 9, note: ' ' })).toThrow('reasonRequired')
  expect(mark({})).toThrow(/noGap: C\.a: 8: 9/)
  expect(mark({ line: 12 })).toThrow('lineOutside')
  expect(mark({ method: 'pick' })).toThrow('noGap')
  expect(mark({ method: 'nope' })).toThrow('methodNotFound')
  expect(loadRecords(p.root).entries).toEqual([])
})

it('lets a person confirm it, and makes way for a link', async () => {
  const p = project()
  const { id } = markChecked(await p.now(), { class: 'C', method: 'a', line: 9, note: 'chosen by a setting' })
  confirmRecord(await p.now(), id)
  const a = await p.now()
  expect(a.summary.annotations).toMatchObject([{ id, type: 'checked', confirmed: true, status: 'ok' }])
  addLink(a, { fromClass: 'C', fromMethod: 'a', toClass: 'Mail', toMethod: 'send', line: 9 })
  // The other call asks the question now.
  const b = await p.now()
  expect(asked(b)).toEqual(['a.Leftover#old()', 'C.b → Mail.send, Sms.send'])
})

it('takes the word of a person for one gap, without a reason, and takes it back', async () => {
  const p = project()
  const a = await p.now()
  const [candidate] = a.graph.gaps.entryCandidates
  const [call] = a.graph.gaps.uncertain
  if (!candidate || !call) throw new Error('no gaps')
  expect(() => checkGap(a, { file: FILE, line: candidate.line, label: 'other', note: '' })).toThrow('gapGone')
  expect(() => checkGap(a, { file: FILE, line: call.line, note: '' })).toThrow('gapGone')
  checkGap(a, { file: FILE, line: candidate.line, note: ' ' })
  checkGap(await p.now(), { file: FILE, line: call.line, label: call.label, note: 'by a setting' })
  const b = await p.now()
  expect(asked(b)).toEqual([])
  expect(b.records).toMatchObject([
    { type: 'checked', note: '', addedBy: 'human', confirmed: true, status: 'ok' },
    { type: 'checked', note: 'by a setting', status: 'ok' },
  ])
  for (const r of b.records) uncheckGap(b, r.id)
  const c = await p.now()
  expect(asked(c)).toEqual(ALL)
  const { id } = addLink(c, { fromClass: 'C', fromMethod: 'a', line: 9, toClass: 'Mail', toMethod: 'send', note: 'x' })
  expect(() => uncheckGap(c, id)).toThrow('noRecord')
})

it('takes the same answer once', async () => {
  const { root } = tempProject({ 'src/a/M.java': 'package a; @Mapper interface M { @Select("select 1 from t") int read(); }', 'src/a/L.java': 'package a; class L { M m; void old() { m.read(); } }' })
  const a = await analyzeAt(root); const c = a.graph.gaps.entryCandidates[0]!
  checkGap(a, { file: c.file, line: c.line, note: '' }); checkGap(a, { file: c.file, line: c.line, note: '' })
  const b = await analyzeAt(root); expect(b.records).toHaveLength(1)
  uncheckGap(b, b.records[0]!.id); expect((await analyzeAt(root)).graph.gaps.entryCandidates).toHaveLength(1)
})

const OM = 'src/k/Om.java'
const MAPPER = 'package k;\n@Mapper\npublic interface Om extends tk.mybatis.mapper.common.Mapper<Order> {}\n'
const classes = () => {
  const { root, write } = tempProject({
    'src/a/Form.java': 'package a; public class Form { String id; }',
    'src/b/Form.java': 'package b; public class Form { String id; }',
    'src/w/C.java': 'package w; import a.*; import b.*; @RestController class C { @PostMapping("/x") void x(@RequestBody Form f) { } }',
    'src/k/K.java': 'package k; @RestController class K { Om om; @GetMapping("/k") void k() { om.selectByPrimaryKey(1); om.deleteByPrimaryKey(1); } }',
    [OM]: MAPPER,
  })
  return { root, write, now: () => analyzeAt(root) }
}
const OF_CLASS = ['Om.selectByPrimaryKey', 'Om.deleteByPrimaryKey', 'Form']

it('takes the word of a person for a gap about a class', async () => {
  const p = classes()
  const a = await p.now()
  expect(asked(a)).toEqual(OF_CLASS)
  for (const u of a.graph.gaps.uncertain.filter((x) => x.label !== 'Om.deleteByPrimaryKey')) checkGap(a, { file: u.file, line: u.line, label: u.label, note: '' })
  const b = await p.now()
  expect(asked(b)).toEqual(['Om.deleteByPrimaryKey'])
  expect(b.summary.annotations).toMatchObject([
    { type: 'checked', status: 'ok', method: 'k.Om', file: OM, line: 3, gaps: ['Om.selectByPrimaryKey'] },
    { type: 'checked', status: 'ok', method: 'a.Form', gaps: ['Form'] },
  ])
  uncheckGap(b, b.records[0]?.id ?? '')
  expect(asked(await p.now())).toEqual(['Om.selectByPrimaryKey', 'Om.deleteByPrimaryKey'])
})

it('asks about a class again when its declaration has changed', async () => {
  const p = classes()
  markChecked(await p.now(), { class: 'Om', note: 'built in' })
  expect(asked(await p.now())).toEqual(['Form'])
  // Moved, but still the same.
  p.write(OM, MAPPER.replace('@Mapper', '/** Orders. */\n\n@Mapper'))
  const moved = await p.now()
  expect(asked(moved)).toEqual(['Form'])
  confirmRecord(moved, moved.records[0]?.id ?? '')
  expect((await p.now()).summary.annotations).toMatchObject([{ line: 5, confirmed: true, status: 'ok' }])
  p.write(OM, MAPPER.replace('common.Mapper<Order>', 'common.BaseMapper<Order>'))
  const changed = await p.now()
  expect(asked(changed)).toEqual(OF_CLASS)
  expect(states(changed)).toEqual(['stale'])
  p.write(OM, MAPPER.replaceAll('Om', 'Other'))
  expect(states(await p.now())).toEqual(['broken'])
})

it('lets an agent answer for a class, or for one method that the class inherits', async () => {
  const p = classes()
  const a = await p.now()
  expect(markChecked(a, { class: 'Om', method: 'selectByPrimaryKey', note: 'built in' }).about).toHaveLength(1)
  expect(asked(await p.now())).toEqual(['Om.deleteByPrimaryKey', 'Form'])
  expect(markChecked(a, { class: 'k.Om', note: 'built in' }).about).toHaveLength(2)
  markChecked(a, { class: 'a.Form', note: 'both are the same' })
  expect(asked(await p.now())).toEqual([])
  expect(() => markChecked(a, { class: 'Om', method: 'nope', note: 'x' })).toThrow('methodNotFound')
  expect(() => markChecked(a, { class: 'K', note: 'x' })).toThrow('noClassGap')
})
