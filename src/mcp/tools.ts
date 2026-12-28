import type { Analysis } from '../core/analyze'
import { addEntryPoint, addLink, markChecked } from '../core/record-edits'
import { ENTRY_TYPES, removeRecord } from '../core/records'
import type { EndpointInfo, FlowEdge, FlowNode, Note, RecordInfo, TypeRef } from '../core/types'
import { openGaps } from '../core/types'
import { fill, translator, type Locale } from '../shared/messages'
import { mcpText } from './text'

export interface Tool {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean }
  run: (analysis: Analysis, args: Record<string, unknown>) => string | Promise<string>
}

const text = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v))
const string = (description?: string): Record<string, unknown> => ({ type: 'string', ...(description ? { description } : {}) })
const short = (methodId: string): string => {
  const [cls = '', method] = methodId.split('#')
  const name = cls.slice(cls.lastIndexOf('.') + 1)
  return method === undefined ? name : `${name}.${method}`
}
/** Certain, but worth a word: the next step is not a plain call. */
const LEADING = new Set<Note>(['event', 'anyImpl', 'received', 'handledHere'])
const MAX_USAGES = 40
const MAX_TRACES = 3
/** APIs, and changes, listed by find_impact. */
const MAX_IMPACT = 100
/** Lines per section of list_gaps: large projects have hundreds, more than an agent can take in at once. */
const MAX_GAPS = 40

export function createTools(locale: Locale): Tool[] {
  const t = translator(locale)
  const m = mcpText(locale)

  const tag = (n: TypeRef & Partial<FlowNode>): string =>
    [
      n.kind,
      n.source && (n.confirmed ? m.addedConfirmed : m.added),
      n.stale && t('stale'),
      n.tx !== undefined && `@Transactional${n.tx ? `(${n.tx})` : ''}`,
      n.op && n.op !== 'unknown' && t(`op.${n.op}`),
      n.io && t(`io.${n.io}`),
      n.uncertain && t('uncertain'),
    ]
      .filter(Boolean)
      .join(',')
  const remark = (n: Partial<FlowNode>): string => {
    const tables = n.kind === 'entity' ? undefined : n.tables?.map((x) => `${x.name}${x.op && x.op !== n.op ? ` ${t(`op.${x.op}`)}` : ''}${x.uncertain ? ` ${t('uncertain')}` : ''}${x.along ? ` (${t('ui.along')})` : ''}`)
    const parts = [n.sub, n.note && n.note !== 'entity' ? t(`note.${n.note}`) : '', tables?.length ? `${m.tables} ${tables.join(', ')}` : ''].filter(Boolean)
    return parts.length ? `  (${parts.join('; ')})` : ''
  }

  /** How far the map can be trusted, so the caller knows whether to read code as well. */
  const coverage = (a: Analysis): string => {
    const g = a.summary.gaps
    const count = openGaps(g)
    const state = count
      ? fill(m.coverage, { count, candidates: g.entryCandidates.length, uncertain: g.uncertain.length, broken: g.broken.length, stale: g.stale.length, files: g.files.length })
      : m.coverageNone
    return a.summary.storeProblem ? `${state}\n${t(`store.${a.summary.storeProblem}`)}` : state
  }

  const traceText = (a: Analysis, ep: EndpointInfo): string => {
    const flow = a.flow(ep.id)
    const byId = new Map(flow.nodes.map((n) => [n.id, n]))
    const outgoing = Map.groupBy(flow.edges, (e) => e.from)
    const lines: string[] = []
    const seen = new Set<string>()
    const walk = (id: string, indent: number, via?: FlowEdge): void => {
      const n = byId.get(id)
      if (!n) return
      const again = seen.has(id)
      const doubt = via?.uncertain && !n.uncertain ? `,${t('uncertain')}${via.note ? `: ${t(`note.${via.note}`)}` : ''}` : via?.note && LEADING.has(via.note) ? `,${t(`note.${via.note}`)}` : ''
      const added = via?.source && !n.source ? `,${via.confirmed ? m.addedConfirmed : m.added}${via.via ? `: ${via.via}` : ''}${via.stale ? `,${t('stale')}` : ''}` : ''
      lines.push(`${'  '.repeat(indent)}[${tag(n)}${doubt}${added}] ${n.label}  ${n.file}:${n.line}${remark(n)}${again ? `  ${m.sameAsAbove}` : ''}`)
      if (again) return
      seen.add(id)
      for (const e of outgoing.get(id) ?? []) walk(e.to, indent + 1, e)
    }
    walk(ep.id, 0)
    // request bodies point at the handler instead of being called
    for (const n of flow.nodes) if (!seen.has(n.id)) lines.push(`[${tag(n)}] ${n.label}  ${n.file}:${n.line}`)
    return lines.join('\n')
  }

  const recordLine = (r: RecordInfo | undefined): string => {
    if (!r) return ''
    const what = r.type === 'checked' ? short(r.method ?? '') : r.type === 'entry' ? `${r.entryType ?? ''} "${r.name ?? ''}" ${short(r.method ?? '')}` : `${short(r.from ?? '')} -> ${short(r.to ?? '')}`
    return `- ${r.id} ${what}  ${r.file}:${r.line}`
  }

  return [
    {
      name: 'list_endpoints',
      description: m.listEndpoints,
      inputSchema: { type: 'object', properties: { filter: string() } },
      annotations: { readOnlyHint: true },
      run: (a, args) => {
        const f = text(args.filter).toLowerCase()
        const hits = a.summary.endpoints.filter((e) => `${e.http} ${e.path} ${e.handler}`.toLowerCase().includes(f))
        const lines = hits.map(
          (e) =>
            `${e.http} ${e.path}  -> ${e.handler}  ${e.file}:${e.line}${e.writes ? `  [${m.writes}]` : ''}${e.uncertain ? `  [${t('uncertain')}]` : ''}${e.source ? `  [${m.addedEntry}]` : ''}`,
        )
        return `${lines.join('\n') || m.noEndpoint}\n\n${coverage(a)}`
      },
    },
    {
      name: 'trace_endpoint',
      description: m.traceEndpoint,
      inputSchema: { type: 'object', properties: { endpoint: string() }, required: ['endpoint'] },
      annotations: { readOnlyHint: true },
      run: (a, args) => {
        const want = text(args.endpoint).trim().toLowerCase()
        const all = a.summary.endpoints
        const exact = all.filter((e) => `${e.http} ${e.path}`.toLowerCase() === want || e.id.toLowerCase() === want)
        const hits = exact.length ? exact : all.filter((e) => `${e.http} ${e.path} ${e.handler}`.toLowerCase().includes(want))
        if (!hits.length) return m.noEndpointHint
        if (hits.length > MAX_TRACES) return `${m.several}\n${hits.map((e) => `${e.http} ${e.path}`).join('\n')}`
        return `${hits.map((e) => traceText(a, e)).join('\n\n')}\n\n${coverage(a)}`
      },
    },
    {
      name: 'find_usages',
      description: m.findUsages,
      inputSchema: { type: 'object', properties: { name: string() }, required: ['name'] },
      annotations: { readOnlyHint: true },
      run: (a, args) => {
        const f = text(args.name).toLowerCase()
        const found = a.graph.items().filter((x) => `${x.label} ${x.file} ${x.sub ?? ''}`.toLowerCase().includes(f))
        if (!found.length) return m.noItem
        const out = found
          .slice(0, MAX_USAGES)
          .map((n) => {
            const apis = a.table(n.id)?.reach.map((e) => `    ${e.http} ${e.path}  [${t(`op.${e.op}`)}${e.along ? `, ${t('ui.along')}` : ''}]`) ?? a.reach(n.id).map((e) => `    ${e.http} ${e.path}`)
            return [`[${tag(n)}] ${n.label}  ${n.file}:${n.line}`, ...apis].join('\n')
          })
        if (found.length > MAX_USAGES) out.push(fill(m.more, { count: found.length - MAX_USAGES }))
        return `${out.join('\n')}\n\n${coverage(a)}`
      },
    },
    {
      name: 'find_impact',
      description: m.findImpact,
      inputSchema: { type: 'object', properties: { base: string(m.argBase) } },
      annotations: { readOnlyHint: true },
      run: async (a, args) => {
        const { apis, removed, code, others, base } = await a.impact(text(args.base).trim())
        const section = (heading: string, lines: string[]): string[] =>
          lines.length ? [fill(heading, { count: lines.length }), ...lines.slice(0, MAX_IMPACT), ...(lines.length > MAX_IMPACT ? [fill(m.moreLines, { count: lines.length - MAX_IMPACT })] : [])] : []
        const apiLine = (e: (typeof apis)[number]): string => {
          const states = [e.state && t(`changes.${e.state}`), e.was && t('changes.was', { api: e.was }), e.writes && m.writes, e.uncertain && t('uncertain')].filter(Boolean)
          const names = [...new Set(e.by.flatMap((i) => code[i]?.label ?? []))]
          return `- ${e.http} ${e.path}${states.length ? `  [${states.join(', ')}]` : ''}${names.length ? `  <- ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', ...' : ''}` : ''}`
        }
        const out = [
          ...section(m.hAffected, apis.map(apiLine)),
          ...section(m.hRemoved, removed.map((e) => `- ${e.http} ${e.path}`)),
          ...section(m.hChanged, code.map((c) => `- [${c.kind}, ${t(`changes.code.${c.change}`)}] ${c.label}${c.detail ? ` (${c.detail})` : ''}  ${c.file}:${c.line}  APIs: ${c.apis}`)),
          ...section(m.hOthers, others.map((f) => `- ${f}`)),
        ]
        if (!out.length) return base ? t('changes.noneSince') : m.noChanges
        if (!apis.length && code.length) out.unshift(t('changes.noApis'))
        return `${out.join('\n')}\n\n${coverage(a)}`
      },
    },
    {
      name: 'list_gaps',
      description: m.listGaps,
      inputSchema: { type: 'object', properties: { limit: { type: 'integer', description: m.argLimit } } },
      annotations: { readOnlyHint: true },
      run: (a, args) => {
        const limit = Math.max(1, Math.trunc(Number(args.limit)) || MAX_GAPS)
        const g = a.summary.gaps
        const record = (id: string): string => recordLine(a.summary.annotations.find((r) => r.id === id))
        const section = (heading: string, lines: string[]): string[] => 
          lines.length ? [fill(heading, { count: lines.length }), ...lines.slice(0, limit), ...(lines.length > limit ? [fill(m.moreGaps, { count: lines.length - limit })] : [])] : []
        const out = [
          ...section(
            m.hCandidates,
            g.entryCandidates.map((c) => {
              const clues = [...c.annotations, ...c.supers.map((s) => m.extends + s)].join(' ') || m.none
              return `- ${short(c.id)}  ${c.file}:${c.line}\n    ${m.clues}: ${clues}\n    ${m.leadsTo}(${c.reachCount}): ${c.reaches.join(', ')}`
            }),
          ),
          ...section(
            m.hUncertain,
            g.uncertain.map((u) => {
              const places = u.also && !u.sameBean ? `: ${u.also.slice(0, 5).map((p) => `${p.file}:${p.line}`).join(', ')}${u.also.length > 5 ? ', …' : ''}` : ''
              const more = u.also ? `; ${t(u.sameBean ? 'gaps.sameBean' : 'gaps.also', { count: u.also.length })}${places}` : ''
              return `- ${u.label}  ${u.file}:${u.line}  (${t(`note.${u.note}`)}${u.detail ? `: ${u.detail}` : ''}${more})`
            }),
          ),
          ...section(m.hBroken, g.broken.map(record)),
          ...section(m.hStale, g.stale.map(record)),
          ...section(m.hFiles, g.files.map((f) => `- ${f.file}${f.line ? `:${f.line}` : ''}  (${t(`file.${f.reason}`)})`)),
          ...section(m.hUnused, g.unusedStatements.map((u) => `- ${u.statement}  ${u.file}:${u.line}`)),
        ]
        const checked = a.summary.annotations.filter((r) => r.type === 'checked')
        const unneeded = checked.filter((r) => r.status !== 'ok')
        if (checked.length > unneeded.length) out.push(fill(m.hChecked, { count: checked.length - unneeded.length }))
        out.push(...section(m.hUnneeded, unneeded.map(recordLine)))
        if (a.summary.storeProblem) out.push(t(`store.${a.summary.storeProblem}`))
        return out.join('\n') || m.noGaps
      },
    },
    {
      name: 'add_entry_point',
      description: m.addEntryPoint,
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: [...ENTRY_TYPES], description: m.argType },
          name: string(m.argName),
          class: string(m.argClass),
          method: string(m.argMethod),
          applies_to: { type: 'array', items: { type: 'string' } },
          note: string(m.argEntryNote),
        },
        required: ['type', 'name', 'class', 'method'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (a, args) => {
        const appliesTo = Array.isArray(args.applies_to) ? args.applies_to.map(text) : []
        const r = addEntryPoint(a, { type: text(args.type), name: text(args.name), class: text(args.class), method: text(args.method), note: text(args.note), appliesTo })
        return `${m.recorded} ${r.id}: ${r.entryType} "${r.name}" -> ${short(r.method)}  ${r.file}:${r.line}`
      },
    },
    {
      name: 'add_link',
      description: m.addLink,
      inputSchema: {
        type: 'object',
        properties: {
          from_class: string(m.argClass),
          from_method: string(m.argMethod),
          to_class: string(m.argClass),
          to_method: string(m.argMethod),
          line: { type: 'integer', description: m.argLine },
          note: string(),
        },
        required: ['from_class', 'from_method', 'to_class', 'to_method', 'line'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (a, args) => {
        const r = addLink(a, { fromClass: text(args.from_class), fromMethod: text(args.from_method), toClass: text(args.to_class), toMethod: text(args.to_method), line: Number(args.line), note: text(args.note) })
        return `${m.recorded} ${r.id}: ${short(r.from)} -> ${short(r.to)}  ${m.evidence} ${r.file}:${r.line}  \`${r.snippet}\``
      },
    },
    {
      name: 'mark_checked',
      description: m.markChecked,
      inputSchema: {
        type: 'object',
        properties: { class: string(m.argClass), method: string(m.argGapMethod), line: { type: 'integer', description: m.argGapLine }, note: string(m.argReason) },
        required: ['class', 'note'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: (a, args) => {
        const r = markChecked(a, { class: text(args.class), note: text(args.note), ...(args.method === undefined ? {} : { method: text(args.method) }), ...(args.line === undefined ? {} : { line: Number(args.line) }) })
        return `${m.recorded} ${r.id}: ${short(r.method)}  ${r.file}:${r.line}`
      },
    },
    {
      name: 'remove_annotation',
      description: m.removeAnnotation,
      inputSchema: { type: 'object', properties: { id: string() }, required: ['id'] },
      annotations: { readOnlyHint: false, destructiveHint: true },
      run: (a, args) => {
        removeRecord(a.root, text(args.id))
        return `${m.removed} ${text(args.id)}`
      },
    },
  ]
}
