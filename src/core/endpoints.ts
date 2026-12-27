import type { AnnotationData } from './model'
import { bindingsOf, selfType, signatureOf, type ClassInfo, type MethodInfo, type Program } from './program'

const HTTP_ANNOTATIONS: Record<string, string> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
}
const HTTP_METHOD = /\b(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE)\b/

export interface Handler {
  /** Based on the handler method, so it survives a change of path or HTTP method. */
  id: string
  /** HTTP method, or the entry type in capitals. */
  http: string
  /** For a scheduled method its name and schedule, for a listener what it listens to. */
  path: string
  /** Absent for HTTP endpoints. */
  entryType?: 'scheduler' | 'listener' | 'startup' | 'filter' | 'interceptor'
  /** False when part of the path is an expression rather than a string literal. */
  pathLiteral: boolean
  method: MethodInfo
  controller: ClassInfo
}

interface Mapping {
  http: string[]
  paths: PathValue[]
}
interface PathValue {
  text: string
  literal: boolean
}

/** Text of the first string literal, or the source expression when there is none. */
export function stringValue(raw: string): PathValue {
  const m = /"((?:[^"\\]|\\.)*)"/.exec(raw)
  if (!m) return { text: raw, literal: false }
  return { text: m[1] ?? '', literal: raw.replace(/"(?:[^"\\]|\\.)*"/g, '').trim() === '' }
}

function mappingOf(annotations: AnnotationData[]): Mapping | null {
  for (const a of annotations) {
    const http = HTTP_ANNOTATIONS[a.name]
    if (!http && a.name !== 'RequestMapping') continue
    return {
      http: http ? [http] : (a.args.method ?? []).flatMap((m) => HTTP_METHOD.exec(m)?.[1] ?? []),
      paths: (a.args.path ?? a.args.value ?? []).map(stringValue),
    }
  }
  return null
}

/** HTTP endpoints of every controller, including mappings declared on interfaces and base classes. */
export function findEndpoints(program: Program): Handler[] {
  const out: Handler[] = []
  for (const cls of program.classes) {
    if ((cls.kind !== 'class' && cls.kind !== 'record') || cls.abstract || program.role(cls) !== 'controller') continue
    out.push(...controllerEndpoints(program, cls))
  }
  return out.sort((a, b) => a.path.localeCompare(b.path, 'en') || a.http.localeCompare(b.http, 'en') || (a.id < b.id ? -1 : 1))
}

function controllerEndpoints(program: Program, cls: ClassInfo): Handler[] {
  const lineage = program.lineage(selfType(cls))
  let base: Mapping | null = null
  for (const t of lineage) if (t.cls) base ??= mappingOf(program.effectiveAnnotations(t.cls.annotations, t.cls))

  // The method that runs, and the first mapping found on it or on a declaration it overrides.
  const handlers = new Map<string, { method?: MethodInfo; mapping: Mapping | null }>()
  for (const t of lineage) {
    if (!t.cls) continue
    const bindings = bindingsOf(t)
    for (const m of t.cls.methods) {
      const signature = `${m.name}(${signatureOf(program, m, bindings)})`
      let h = handlers.get(signature)
      if (!h) handlers.set(signature, (h = { mapping: null }))
      if (m.hasBody) h.method ??= m
      h.mapping ??= mappingOf(program.effectiveAnnotations(m.annotations, t.cls))
    }
  }

  const out: Handler[] = []
  for (const { method, mapping } of handlers.values()) {
    if (!method || !mapping) continue
    const id = method.owner === cls ? `ep:${method.id}` : `ep:${cls.id}>${method.id}`
    const none: PathValue[] = [{ text: '', literal: true }]
    const verbs = mapping.http.length ? mapping.http : base?.http.length ? base.http : ['ANY']
    let n = 0
    for (const prefix of base?.paths.length ? base.paths : none) {
      for (const path of mapping.paths.length ? mapping.paths : none) {
        for (const http of verbs) {
          out.push({
            id: n ? `${id}~${n}` : id,
            http,
            path: `/${prefix.text}/${path.text}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1'),
            pathLiteral: prefix.literal && path.literal,
            method,
            controller: cls,
          })
          n++
        }
      }
    }
  }
  return out
}
