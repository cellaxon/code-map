// Code that runs without a request: scheduled methods and message listeners.
import { stringValue, type Handler } from './endpoints'
import type { AnnotationData } from './model'
import type { ClassInfo, MethodInfo, Program } from './program'

/** Listener annotations, and the one that marks the methods when the listener is the class. */
const LISTENERS: Record<string, string> = {
  KafkaListener: 'KafkaHandler',
  RabbitListener: 'RabbitHandler',
  SqsListener: 'SqsHandler',
  JmsListener: '',
  PulsarListener: '',
}
/** Attributes that say what is listened to, over all listener annotations. */
const SOURCES = ['value', 'topics', 'topicPattern', 'topicPartitions', 'queues', 'queueNames', 'queuesToDeclare', 'bindings', 'destination']
const RATES = ['fixedRate', 'fixedRateString', 'fixedDelay', 'fixedDelayString', 'initialDelay', 'initialDelayString']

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

/** Name of a topic or queue. It may be wrapped: @TopicPartition(topic = "a"), @QueueBinding(value = @Queue("a"), ...). */
function sourceName(raw: string): string {
  if (!raw.startsWith('@')) return textOf(raw)
  const wrapper = /@Queue\b.*/s.exec(raw)?.[0] ?? raw
  const inner = /^@[\w.]+\s*\((.*)/s.exec(wrapper)?.[1]
  if (inner === undefined) return ''
  const value = /(?:^|\b(?:topic|value|name)\s*=)\s*("(?:[^"\\]|\\.)*"|[\w.]+(?=\s*[,)]))/.exec(inner)?.[1]
  return value ? textOf(value) : ''
}

const sources = ({ args }: AnnotationData): string[] => SOURCES.flatMap((k) => args[k] ?? []).map(sourceName)

/** One entry for each method, however many schedules or topics it has: the path below it is the same. */
export function findTriggers(program: Program): Handler[] {
  const out: Handler[] = []
  const add = (entryType: 'scheduler' | 'listener', path: string, method: MethodInfo, controller: ClassInfo): void => {
    out.push({ id: `ep:${entryType}:${method.id}`, http: entryType.toUpperCase(), path, pathLiteral: true, entryType, method, controller })
  }
  for (const cls of program.classes) {
    const onClass = program.effectiveAnnotations(cls.annotations, cls).filter((a) => LISTENERS[a.name])
    for (const m of cls.methods) {
      if (!m.hasBody || !m.annotations.length) continue
      const own = program.effectiveAnnotations(m.annotations, cls)
      const name = `${cls.name}.${m.name}`
      const join = (parts: string[], separator: string): string => [...new Set(parts)].filter(Boolean).join(separator)
      const scheduled = own.filter((a) => a.name === 'Scheduled')
      if (scheduled.length) {
        const times = join(scheduled.map(schedule), '; ')
        add('scheduler', times ? `${name} (${times})` : name, m, cls)
      }
      const listening = [...own.filter((a) => a.name in LISTENERS), ...onClass.filter((a) => own.some((o) => o.name === LISTENERS[a.name]))]
      if (listening.length) add('listener', join(listening.flatMap(sources), ', ') || name, m, cls)
    }
  }
  return out.sort((a, b) => a.http.localeCompare(b.http, 'en') || a.path.localeCompare(b.path, 'en') || (a.id < b.id ? -1 : 1))
}
