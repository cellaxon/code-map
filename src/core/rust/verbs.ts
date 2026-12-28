import type { CallData, Expr, FunctionData } from './model'

/** Functions of axum that take the handler of an address. */
export const VERBS: ReadonlySet<string> = new Set(['get', 'post', 'put', 'delete', 'patch', 'head', 'options', 'trace', 'connect', 'any', 'on'])
const BESIDE = /^(?:layer|route_layer|with_state|fallback|method_not_allowed_fallback)$/
/** With aide, get_with(list, describe) is get(list) with something for the documentation. */
export const verbOf = (name: string): string => (name.endsWith('_with') ? name.slice(0, -5) : name)
/** Routers of axum, and those of aide and utoipa-axum around them. */
export const ROUTERS: ReadonlySet<string> = new Set(['Router', 'ApiRouter', 'OpenApiRouter'])

/** Whether what is handed to a function of this name is a handler: `get(list).post(place)`, but not `lines.iter().any(is_open)`. */
export function takesHandler({ name, on }: Pick<CallData, 'name' | 'on'>, f: Pick<FunctionData, 'calls' | 'locals'>): boolean {
  return VERBS.has(verbOf(name)) && (!on || isHandled(on, f))
}

function isHandled(e: Expr | undefined, f: Pick<FunctionData, 'calls' | 'locals'>): boolean {
  if (e?.k === 'local') return isHandled(f.locals[e.i]?.init, f)
  const call = e?.k === 'call' ? f.calls[e.i] : undefined
  if (!call) return false
  if (call.on) return (VERBS.has(verbOf(call.name)) || BESIDE.test(call.name)) && isHandled(call.on, f)
  return VERBS.has(verbOf(call.name)) || /(?:^|::)MethodRouter::/.test(call.path ?? '')
}
