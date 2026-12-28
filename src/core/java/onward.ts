// Where a message or a request goes on inside the project: the listener of a topic or queue, and the
// controller of another service in the same repository.
import type { Handler } from './endpoints'
import type { Expr } from './model'
import { clientAddress, targetText } from './outgoing'
import { sourceRoot, type ClassInfo, type MethodInfo, type Program } from './program'
import type { Terminal } from './resolver'
import { listening, type Listening } from './triggers'
import type { Note } from '../types'

export interface Next {
  method: MethodInfo
  note: Note
}

/** By the type that sends: the annotation of those that receive. */
const BROKERS: [RegExp, string][] = [
  [/Kafka/, 'KafkaListener'],
  [/Rabbit|Amqp/, 'RabbitListener'],
  [/^Jms/, 'JmsListener'],
  [/^Sqs|^QueueMessaging/, 'SqsListener'],
  [/^Pulsar/, 'PulsarListener'],
  [/^RocketMQ/, 'RocketMQMessageListener'],
]

/** What a queue is told to take from an exchange. A key that is not known is null, and none at all takes everything. */
interface Binding {
  exchange: string
  key?: string | null
  queue?: string
  listener?: Listening
}

/** A binding key of RabbitMQ: "*" is one word, "#" any number of them. */
function takes(pattern: string, key: string): boolean {
  const match = (p: string[], k: string[]): boolean => {
    const [first, ...rest] = p
    if (first === undefined) return !k.length
    if (first === '#') return match(rest, k) || (k.length > 0 && match(p, k.slice(1)))
    return k.length > 0 && (first === '*' || first === k[0]) && match(rest, k.slice(1))
  }
  return match(pattern.split('.'), key.split('.'))
}

const VARIABLE = /\$?\{[^/]*\}/g
/** "/orders/{id}" and "/orders/${order.id}" ask for the same. Null when nothing in it tells it from others. */
function pathKey(path: string): string | null {
  const parts = path.replace(/[?#](?!\{).*$/s, '').split('/').filter(Boolean).map((p) => p.replace(VARIABLE, '{}'))
  return parts.some((p) => p !== '{}') ? parts.join('/') : null
}

/** The folder of the module that a class is in: "" when the project is only one. */
const moduleOf = (cls: ClassInfo): string => sourceRoot(cls.unit).replace(/(?:^|\/)src(?:\/.*)?$/, '')
/** "stock" for the service "stock-service" in the folder "services/stock". */
const serviceKey = (name: string): string => (name.split('/').pop() ?? '').toLowerCase().replace(/[-_.]?(?:service|server|svc|api|app|application)$/, '')

export class Onward {
  private readonly known = new Map<Terminal, Next[]>()
  private listeners?: Map<string, { listening: Listening; names: string[]; patterns: RegExp[] }[]>
  private bindings?: Binding[]
  private endpoints?: Map<string, Handler[]>
  private readonly modules: Set<string>

  constructor(
    private readonly program: Program,
    private readonly handlers: Handler[],
    /** The method as it runs on an object of a class. */
    private readonly versionOf: (m: MethodInfo, on: ClassInfo) => MethodInfo,
  ) {
    this.modules = new Set(handlers.filter((h) => !h.entryType).map((h) => moduleOf(h.controller)))
  }

  /** Methods of the project that get what is sent here. */
  of(t: Terminal, from: ClassInfo): Next[] {
    if (t.kind !== 'external' && t.kind !== 'client') return []
    let next = this.known.get(t)
    if (!next) this.known.set(t, (next = t.kind === 'client' ? this.client(t.cls, t.decl) : t.way === 'message' ? this.message(t, from) : this.request(t.http, '', targetText(this.program, t.to ?? '', from), from)))
    return next
  }

  client(cls: ClassInfo, decl: MethodInfo): Next[] {
    const { verb, service, name, path } = clientAddress(this.program, cls, decl)
    return this.request(verb, service, path, cls, name)
  }

  // --- requests --------------------------------------------------------------------------------------------

  /** Only a controller of another module is meant: a service does not call itself this way, but may well have the same path. */
  private request(verb: string | undefined, name: string, address: string, from: ClassInfo, called = ''): Next[] {
    if (this.modules.size < 2 && this.modules.has(moduleOf(from))) return []
    const whole = /^(?:\w+:\/\/|\$?\{)/.test(name) ? `${name}${address}` : address
    const [, host, rest] = /^\w+:\/\/([^/]*)(.*)$/s.exec(whole) ?? /^(\$?\{[^}]*\})(\/.*)$/s.exec(whole) ?? ['', name, whole]
    const key = rest?.startsWith('/') ? pathKey(rest) : null
    if (!key || rest === undefined) return []
    const module = moduleOf(from)
    const others = (this.byPath().get(key) ?? []).filter((h) => moduleOf(h.controller) !== module && (!verb || h.http === verb || h.http === 'ANY'))
    // The name of a service is often that of its folder.
    const domain = host && !/[{}$]|^localhost|^[\d.:]+$/.test(host) ? host.replace(/:\d+$/, '') : ''
    const service = [called, domain.replace(/\..*/s, '')].map((n) => (/[{}$]/.test(n) ? '' : serviceKey(n))).find((n) => n && [...this.modules].some((m) => serviceKey(m) === n))
    // "api.partner.example" is not a part of this project, whatever its paths are.
    if (!service && domain.includes('.') && !/\.(?:svc|internal|local|localhost)$/.test(domain)) return []
    const found = service ? others.filter((h) => serviceKey(moduleOf(h.controller)) === service) : others
    const [first] = found
    // With several, nothing tells which one it is.
    return first && new Set(found.map((h) => `${h.controller.id}>${h.method.id}`)).size === 1 ? [{ method: this.versionOf(first.method, first.controller), note: 'handledHere' }] : []
  }

  private byPath(): Map<string, Handler[]> {
    if (this.endpoints) return this.endpoints
    const out = (this.endpoints = new Map<string, Handler[]>())
    for (const h of this.handlers) {
      const key = h.entryType || !h.pathLiteral ? null : pathKey(h.path)
      if (key) out.set(key, [...(out.get(key) ?? []), h])
    }
    return out
  }

  // --- messages --------------------------------------------------------------------------------------------

  private message({ api, to, key }: Extract<Terminal, { kind: 'external' }>, from: ClassInfo): Next[] {
    const broker = BROKERS.find(([type]) => type.test(api))?.[1]
    const name = broker && to ? this.program.configuredText(to, from) : null
    if (!broker || name === null) return []
    // "orders:paid" is the topic "orders" with the tag "paid".
    const [topic = '', tag] = broker === 'RocketMQMessageListener' ? name.split(':') : [name]
    const direct = this.receivers(broker, topic).filter(({ tags }) => !tag || !tags || tags.includes(tag))
    if (broker !== 'RabbitListener' || key === undefined) return this.toListeners(direct)
    const routing = this.program.configuredText(key, from)
    // The exchange without a name takes the key for the name of a queue.
    if (!name) return routing ? this.toListeners(this.receivers(broker, routing)) : []
    const bound = (this.bindings ??= this.findBindings()).filter((b) => b.exchange === name && (b.key == null || routing === null || takes(b.key, routing)))
    const sure = bound.every((b) => b.key === undefined || (b.key !== null && routing !== null))
    const listeners = bound.flatMap((b) => (b.listener ? [b.listener] : b.queue ? this.receivers(broker, b.queue) : []))
    // convertAndSend("queue", message, processor) has three arguments as well.
    return listeners.length ? this.toListeners(listeners, sure) : this.toListeners(direct)
  }

  /** With several handlers in one listener, the type of the message decides. */
  private toListeners(list: Listening[], sure = true): Next[] {
    return [...new Map(list.map((l) => [l.method, l])).values()].map((l) => ({ method: l.method, note: sure && !l.oneOfSeveral ? 'received' : 'anyImpl' }))
  }

  private receivers(broker: string, name: string): Listening[] {
    this.listeners ??= this.findListeners()
    return (this.listeners.get(broker) ?? []).filter((l) => l.names.includes(name) || l.patterns.some((p) => p.test(name))).map((l) => l.listening)
  }

  private findListeners(): NonNullable<Onward['listeners']> {
    const out: NonNullable<Onward['listeners']> = new Map()
    for (const l of listening(this.program)) {
      const from = l.method.owner
      const patterns = l.patterns.flatMap((raw) => {
        const text = this.program.configuredText(raw, from, 'annotation')
        try {
          return text && !text.includes('${') ? [new RegExp(`^(?:${text})$`)] : []
        } catch {
          return []
        }
      })
      const names = l.sources.flatMap((raw) => {
        const text = this.program.configuredText(raw, from, 'annotation')
        if (!text) return []
        // "#{'${shop.topics}'.split(',')}"
        return text.startsWith('#{') ? [...text.matchAll(/\$\{[^{}]+\}/g)].map(([x]) => x) : [text]
      })
      out.set(l.broker, [...(out.get(l.broker) ?? []), { listening: l, names, patterns }])
    }
    return out
  }

  /** From the annotations of listeners, and from the beans of a configuration. */
  private findBindings(): Binding[] {
    const { program } = this
    const out: Binding[] = []
    for (const listener of listening(program)) {
      for (const { exchange, keys } of listener.bindings) {
        const name = program.configuredText(exchange, listener.method.owner, 'annotation')
        if (!name) continue
        if (!keys.length) out.push({ exchange: name, listener })
        for (const key of keys) out.push({ exchange: name, key: program.configuredText(key, listener.method.owner, 'annotation'), listener })
      }
    }
    const beans = this.namedBeans()
    for (const cls of program.classes) {
      for (const m of cls.methods) {
        if (!/(?:^|\.)Binding$/.test(m.ret)) continue
        const call = (name: string): MethodInfo['calls'][number] | undefined => m.calls.find((c) => c.name === name)
        const [queue, exchange] = [beans(call('bind')?.args[0], m, 'Queue'), beans(call('to')?.args[0], m, 'Exchange')]
        const key = call('with')
        if (queue && exchange) out.push({ exchange, queue, ...(key ? { key: key.text === undefined ? null : program.configuredText(key.text, cls) } : {}) })
      }
    }
    return out
  }

  /** The name that a queue or an exchange has, which a bean method makes. */
  private namedBeans(): (e: Expr | undefined, m: MethodInfo, kind: 'Queue' | 'Exchange') => string | null {
    const { program } = this
    const made: { kind: string; method: MethodInfo; beans: string[]; name: string | null }[] = []
    for (const owner of program.classes) {
      for (const method of owner.methods) {
        const kind = /(Queue|Exchange)$/.exec(method.ret)?.[1]
        if (!kind || !method.annotations.some((a) => a.name === 'Bean')) continue
        // new Queue("mail"), QueueBuilder.durable("mail"), ExchangeBuilder.topicExchange("orders").durable(true)
        const names = kind === 'Queue' ? /^(?:<init>|durable|nonDurable)$/ : /^(?:<init>|\w+Exchange)$/
        const text = method.calls.find((c) => c.text !== undefined && names.test(c.name))?.text
        made.push({ kind, method, beans: program.beanNames(method), name: text === undefined ? null : program.configuredText(text, owner) })
      }
    }
    const find = (kind: string, from: ClassInfo, is: (b: (typeof made)[number]) => boolean): string | null | undefined => {
      const all = made.filter((b) => b.kind === kind && is(b))
      return (all.find((b) => b.method.owner === from) ?? (all.length === 1 ? all[0] : undefined))?.name
    }
    const nameOf = (e: Expr | undefined, m: MethodInfo, kind: 'Queue' | 'Exchange', depth = 0): string | null => {
      if (e?.k === 'call') {
        const { obj, name } = m.calls[e.i] ?? {}
        return ((!obj || obj.k === 'this') && find(kind, m.owner, (b) => b.method.name === name)) || null
      }
      if (e?.k !== 'local' || depth > 5) return null
      const p = m.params[e.i]
      if (!p) return nameOf(m.locals[e.i]?.init, m, kind, depth + 1)
      const asked = program.askedBean(p, m.owner)
      const named = find(kind, m.owner, (b) => b.beans.includes(asked ?? p.name))
      const only = asked === undefined ? made.filter((b) => b.kind === kind) : []
      // Spring takes the only one there is, whatever the parameter is called.
      return named ?? (only.length === 1 ? (only[0]?.name ?? null) : null)
    }
    return nameOf
  }
}
