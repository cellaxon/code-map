// Code that runs without a controller: jobs, message listeners, filters, interceptors and what runs when the application starts.
import { stringValue, type Handler } from './endpoints'
import { Listeners } from './events'
import type { AnnotationData } from './model'
import { quartzTimes } from './quartz'
import { selfType, type ClassInfo, type MethodInfo, type Program } from './program'

/** Listener annotations, and the one that marks the methods when the listener is the class. */
const LISTENERS: Record<string, string> = {
  KafkaListener: 'KafkaHandler',
  RabbitListener: 'RabbitHandler',
  SqsListener: 'SqsHandler',
  JmsListener: '',
  PulsarListener: '',
}
/** The class listens: it has one method, of an interface of the library. */
const ON_MESSAGE = 'RocketMQMessageListener'
/** Attributes that say what is listened to, over all listener annotations. */
const SOURCES = ['value', 'topics', 'topicPattern', 'topicPartitions', 'queues', 'queueNames', 'queuesToDeclare', 'bindings', 'destination']
const RATES = ['fixedRate', 'fixedRateString', 'fixedDelay', 'fixedDelayString', 'initialDelay', 'initialDelayString']

/** Events that Spring publishes while an application starts. */
const STARTS = new Set(['ApplicationReadyEvent', 'ApplicationStartedEvent', 'ContextRefreshedEvent', 'ContextStartedEvent', 'WebServerInitializedEvent', 'ServletWebServerInitializedEvent', 'ReactiveWebServerInitializedEvent'])
/** Interfaces with a method that Spring calls while it starts. */
const RUNNERS: Record<string, string> = { ApplicationRunner: 'run', CommandLineRunner: 'run', InitializingBean: 'afterPropertiesSet', SmartInitializingSingleton: 'afterSingletonsInstantiated' }

/** Methods that a library calls on classes that extend one of its types. */
interface Hook {
  entryType: 'scheduler' | 'filter' | 'interceptor'
  /** Name of a type of the library that the class is or extends. */
  type: RegExp
  /** Only the first of these that a class has: it is the one that calls the others. */
  names: string[]
  /** A parameter that tells the method from others with its name. */
  param: RegExp
}
const FILTER = /Filter(Bean)?$/
const REQUEST = /^(Http)?ServletRequest$/
const HOOKS: Hook[] = [
  { entryType: 'scheduler', type: /Job(Bean)?$/, names: ['execute', 'executeInternal'], param: /^JobExecutionContext$/ },
  { entryType: 'filter', type: FILTER, names: ['doFilter', 'doFilterInternal', 'filter'], param: /^(Web|Gateway)?FilterChain$/ },
  // A login of Spring Security: its filter calls these one after the other.
  ...['attemptAuthentication', 'successfulAuthentication', 'unsuccessfulAuthentication'].map((name): Hook => ({ entryType: 'filter', type: FILTER, names: [name], param: REQUEST })),
  ...['preHandle', 'postHandle', 'afterCompletion'].map((name): Hook => ({ entryType: 'interceptor', type: /(?:Handler|WebRequest)Interceptor(?:Adapter)?$/, names: [name], param: /^(?:HttpServletRequest|ServerHttpRequest|WebRequest)$/ })),
]

const textOf = (raw: string): string => {
  const { text, literal } = stringValue(raw)
  return literal ? text : raw
}

/** "0 0 3 * * *" with its kind in front, or the rate or delay with its unit. */
function schedule({ args }: AnnotationData): string {
  const cron = args.cron?.[0]
  if (cron) return `cron ${textOf(cron)}`
  const key = RATES.find((k) => args[k]?.[0])
  if (!key) return ''
  const value = textOf(args[key]?.[0] ?? '')
  const unit = args.timeUnit?.[0]?.split('.').pop() ?? 'ms'
  return `${key.replace(/String$/, '')} ${value}${/^[\d_]+L?$/.test(value) ? ` ${unit}` : ''}`
}

/** Name of a topic or queue, as it is written. It may be wrapped: @TopicPartition(topic = "a"), @QueueBinding(value = @Queue("a"), ...). */
function sourceOf(raw: string): string {
  return raw.startsWith('@') ? inside(nested(raw, 'Queue') ?? raw) : raw
}
/** An annotation within another one, up to its own closing bracket. */
function nested(raw: string, name: string): string | undefined {
  const at = new RegExp(`@(?:[\\w.]+\\.)?${name}\\b\\s*`).exec(raw)
  if (!at) return undefined
  const from = at.index + at[0].length
  if (raw[from] !== '(') return at[0]
  let depth = 0
  for (const { 0: part, index } of raw.slice(from).matchAll(/"(?:[^"\\]|\\.)*"|[()]/g)) {
    if (part === '(') depth++
    else if (part === ')' && !--depth) return raw.slice(at.index, from + index + 1)
  }
  return raw.slice(at.index)
}
/** The name that such an annotation gives. */
function inside(annotation: string): string {
  // What is in brackets of its own belongs to another one: arguments = @Argument(name = "x-ttl", value = "1").
  const inner = (/^@[\w.]+\s*\((.*)/s.exec(annotation)?.[1] ?? '').replace(/@[\w.]+\s*\([^()]*\)/g, '')
  return /(?:^|\b(?:topic|value|name)\s*=)\s*("(?:[^"\\]|\\.)*"|[\w.]+(?=\s*[,)]))/.exec(inner)?.[1] ?? ''
}

const sources = ({ args }: AnnotationData): string[] => SOURCES.flatMap((k) => args[k] ?? []).map(sourceOf)
const VALUE = /"(?:[^"\\]|\\.)*"|[A-Za-z][\w.]*/g

/** A method that receives messages, with the source texts of where from. */
export interface Listening {
  method: MethodInfo
  cls: ClassInfo
  /** Name of the annotation, which says through what the messages come. */
  broker: string
  sources: string[]
  /** Regular expressions for the names of topics. */
  patterns: string[]
  /** What the queue of a listener is told to take from an exchange. */
  bindings: { exchange: string; keys: string[] }[]
  /** The tags that messages must have, if only some do. */
  tags?: string[]
  /** The class listens, and has a method for each type of message. */
  oneOfSeveral: boolean
}

const listeningCache = new WeakMap<Program, Listening[]>()
export function listening(program: Program): Listening[] {
  let out = listeningCache.get(program)
  if (out) return out
  listeningCache.set(program, (out = []))
  for (const cls of program.classes) {
    const annotations = program.effectiveAnnotations(cls.annotations, cls)
    const onClass = annotations.filter((a) => LISTENERS[a.name])
    const whole = annotations.find((a) => a.name === ON_MESSAGE)
    const method = whole && program.lineage(selfType(cls)).flatMap((t) => t.cls?.methods ?? []).find((m) => m.name === 'onMessage' && m.hasBody && m.params.length === 1)
    if (whole && method) {
      const { topic = [], selectorExpression: [only] = [] } = whole.args
      const tags = only && stringValue(only).literal ? stringValue(only).text.split('||').map((t) => t.trim()) : ['*']
      out.push({ method, cls, broker: ON_MESSAGE, sources: topic, patterns: [], bindings: [], ...(tags.includes('*') ? {} : { tags }), oneOfSeveral: false })
    }
    for (const method of cls.methods) {
      if (!method.hasBody || !method.annotations.length) continue
      const own = program.effectiveAnnotations(method.annotations, cls)
      const handles = (a: AnnotationData, m = own): boolean => m.some((o) => o.name === LISTENERS[a.name])
      for (const a of [...own.filter((x) => x.name in LISTENERS), ...onClass.filter((x) => handles(x))]) {
        const handlers = onClass.includes(a) ? cls.methods.filter((m) => m.hasBody && handles(a, program.effectiveAnnotations(m.annotations, cls))) : []
        const bindings = (a.args.bindings ?? []).flatMap((raw) => {
          const exchange = nested(raw, 'Exchange')
          const keys = /\bkey\s*=\s*(\{(?:"(?:[^"\\]|\\.)*"|[^"}])*\}|"(?:[^"\\]|\\.)*"|[\w.]+)/.exec(raw)?.[1]
          return exchange ? [{ exchange: inside(exchange), keys: keys?.match(VALUE) ?? [] }] : []
        })
        out.push({ method, cls, broker: a.name, sources: sources(a), patterns: a.args.topicPattern ?? [], bindings, oneOfSeveral: handlers.length > 1 })
      }
    }
  }
  return out
}

/** Methods that run once, when the application starts, and what makes them. */
function startups(program: Program): Map<MethodInfo, string> {
  const out = new Map<MethodInfo, string>()
  for (const { method, events } of new Listeners(program).all) {
    const event = events.find((e) => !e.cls && STARTS.has(e.base))
    if (event) out.set(method, event.base)
  }
  for (const cls of program.classes) {
    if (cls.kind === 'interface' || cls.kind === 'annotation') continue
    const [runner] = cls.abstract ? [] : program.libraryTypes(selfType(cls)).filter((t) => t.base in RUNNERS)
    const run = runner && program.lineage(selfType(cls)).flatMap((t) => t.cls?.methods ?? []).find((m) => m.name === RUNNERS[runner.base] && m.hasBody)
    if (runner && run) out.set(run, runner.base)
    for (const m of cls.methods) {
      if (!m.hasBody) continue
      if (m.annotations.some((a) => a.name === 'PostConstruct')) out.set(m, '@PostConstruct')
      // @Bean CommandLineRunner fill(Items items) { return args -> ... }
      const made = m.inPlace && m.annotations.some((a) => a.name === 'Bean') ? program.resolveType(m.ret, cls, m) : null
      if (made && !made.cls && made.base in RUNNERS) out.set(m, made.base)
    }
  }
  return out
}

/** Jobs of Quartz, filters and interceptors. A method that several classes inherit is one entry for each of them: they fill in different steps. */
function hooked(program: Program): { hook: Hook; method: MethodInfo; cls: ClassInfo }[] {
  const out: { hook: Hook; method: MethodInfo; cls: ClassInfo }[] = []
  for (const cls of program.classes) {
    if (cls.kind !== 'class' || cls.abstract) continue
    const types = program.libraryTypes(selfType(cls))
    const hooks = HOOKS.filter((h) => types.some((t) => h.type.test(t.base)))
    if (!hooks.length) continue
    const methods = program.lineage(selfType(cls)).flatMap((t) => t.cls?.methods ?? []).filter((m) => m.hasBody && !m.fixed)
    for (const hook of hooks) {
      const fits = (m: MethodInfo): boolean => m.params.some((p) => hook.param.test(program.resolveType(p.type, m.owner, m).base))
      const method = hook.names.map((name) => methods.find((m) => m.name === name && fits(m))).find((m) => m)
      if (method) out.push({ hook, method, cls })
    }
  }
  return out
}

const join = (parts: string[], separator: string): string => [...new Set(parts)].filter(Boolean).join(separator)

/** One entry for each method, however many schedules or topics it has: the path below it is the same. */
export function findTriggers(program: Program): Handler[] {
  const out: Handler[] = []
  const add = (entryType: NonNullable<Handler['entryType']>, path: string, method: MethodInfo, controller: ClassInfo): void => {
    const on = method.owner === controller ? '' : `${controller.id}>`
    out.push({ id: `ep:${entryType}:${on}${method.id}`, http: entryType.toUpperCase(), path, pathLiteral: true, entryType, method, controller })
  }
  for (const cls of program.classes) {
    for (const m of cls.methods) {
      if (!m.hasBody || !m.annotations.length) continue
      const own = program.effectiveAnnotations(m.annotations, cls)
      const name = `${cls.name}.${m.name}`
      const scheduled = own.filter((a) => a.name === 'Scheduled')
      if (scheduled.length) {
        const times = join(scheduled.map(schedule), '; ')
        add('scheduler', times ? `${name} (${times})` : name, m, cls)
      }
      // When it runs is kept outside of the project.
      const job = own.find((a) => a.name === 'XxlJob')
      if (job && !scheduled.length) add('scheduler', `${name} (${join(['XXL-JOB', textOf(job.args.value?.[0] ?? '')], ' ')})`, m, cls)
    }
  }
  for (const [method, list] of Map.groupBy(listening(program), (l) => l.method)) add('listener', join(list.flatMap((l) => l.sources).map(textOf), ', ') || `${method.owner.name}.${method.name}`, method, method.owner)
  for (const [method, why] of startups(program)) add('startup', `${method.owner.name}.${method.name} (${why})`, method, method.owner)
  const times = quartzTimes(program)
  for (const { hook, method, cls } of hooked(program)) {
    const why = hook.entryType === 'scheduler' ? ` (${['Quartz', ...(times.get(cls) ?? [])].join('; ')})` : ''
    add(hook.entryType, `${cls.name}.${method.name}${why}`, method, cls)
  }
  return out.sort((a, b) => a.http.localeCompare(b.http, 'en') || a.path.localeCompare(b.path, 'en') || (a.id < b.id ? -1 : 1))
}
