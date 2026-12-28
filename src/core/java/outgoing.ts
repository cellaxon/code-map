// What leaves the application: requests to other services and messages. The path of an API ends there.
import type { AnnotationData, CallData } from './model'
import { bindingsOf, selfType, signatureOf, type ClassInfo, type MethodInfo, type Program } from './program'

export type Way = 'httpCall' | 'message'

const REST_TEMPLATE: Record<string, string> = {
  getForObject: 'GET',
  getForEntity: 'GET',
  headForHeaders: 'HEAD',
  postForObject: 'POST',
  postForEntity: 'POST',
  postForLocation: 'POST',
  put: 'PUT',
  patchForObject: 'PATCH',
  delete: 'DELETE',
  optionsForAllow: 'OPTIONS',
  exchange: '',
  execute: '',
}
const http = (...names: string[]) => ({ way: 'httpCall' as const, methods: Object.fromEntries(names.map((n) => [n, ''])) })
const message = (...names: string[]) => ({ way: 'message' as const, methods: Object.fromEntries(names.map((n) => [n, ''])) })
const rest = { way: 'httpCall' as const, methods: REST_TEMPLATE }
const template = message('send', 'convertAndSend', 'convertSendAndReceive', 'convertSendAndReceiveAsType', 'sendAndReceive', 'convertAndSendToUser')
const kafka = message('send', 'sendDefault', 'sendAndReceive')

/** Methods of library types that send something, with the HTTP method where the name tells it. */
const SENDERS = new Map<string, { way: Way; methods: Record<string, string> }>([
  ...['RestTemplate', 'RestOperations', 'AsyncRestTemplate'].map((n) => [n, rest] as const),
  ...['HttpClient', 'CloseableHttpClient', 'CloseableHttpAsyncClient'].map((n) => [n, http('send', 'sendAsync', 'execute')] as const),
  ['OkHttpClient', http('newCall')],
  ['URL', http('openConnection', 'openStream')],
  ...['KafkaTemplate', 'KafkaOperations', 'ReplyingKafkaTemplate', 'ReactiveKafkaProducerTemplate'].map((n) => [n, kafka] as const),
  ...['RabbitTemplate', 'AmqpTemplate', 'RabbitOperations', 'RabbitMessagingTemplate', 'JmsTemplate', 'JmsOperations', 'JmsMessagingTemplate', 'SimpMessagingTemplate', 'SimpMessageSendingOperations'].map((n) => [n, template] as const),
  ...['RedisTemplate', 'StringRedisTemplate'].map((n) => [n, message('convertAndSend')] as const),
  ['RocketMQTemplate', message('send', 'convertAndSend', 'sendAndReceive', 'sendMessageInTransaction', ...['syncSend', 'asyncSend', 'sendOneWay'].flatMap((n) => [n, `${n}Orderly`]), 'syncSendDelayTimeSeconds', 'syncSendDelayTimeMills', 'syncSendDeliverTimeMills')],
  ...['SqsTemplate', 'SnsTemplate'].map((n) => [n, message('send', 'sendAsync', 'convertAndSend', 'sendNotification')] as const),
  ['QueueMessagingTemplate', template],
  ['PulsarTemplate', message('send', 'sendAsync')],
  ['StreamBridge', message('send')],
  ...['JavaMailSender', 'MailSender', 'JavaMailSenderImpl'].map((n) => [n, message('send')] as const),
])

export function sender(type: string, method: string): { way: Way; http?: string } | null {
  const known = SENDERS.get(type)
  if (!known || !Object.hasOwn(known.methods, method)) return null
  const verb = known.methods[method]
  return { way: known.way, ...(verb ? { http: verb } : {}) }
}

/** client.get().uri("/x").retrieve(): the clients whose requests are put together step by step. */
export const FLUENT_CLIENTS = new Set(['WebClient', 'RestClient'])
/** What the steps of such a request are called on; its type argument is the HTTP method. */
export const REQUEST = '$Request'
export const FLUENT_METHOD = /^(?:get|head|post|put|patch|delete|options|method)$/

/** HttpMethod.GET, given to a call. */
export function httpMethodIn(call: CallData): string | undefined {
  for (const a of call.args) if (a.k === 'field' && a.obj.k === 'name' && a.obj.name === 'HttpMethod') return a.name
  return undefined
}

const MAX_TARGET = 160
/** A variable by itself says something only if it is called after an address or a queue, unlike "request" and "message". A property always does. */
const TELLING = /ur[il]|address|endpoint|host|path|topic|queue|channel|exchange|destination|binding|routing/i
/** An address or the name of a queue: what is not known in it stays as "${name}" or "{}". Empty when nothing is known. */
export function targetText(program: Program, raw: string, from: ClassInfo): string {
  let known = !raw.includes('${')
  const text = program
    .valueText(raw, from, () => (known = false))
    .replace(/%\d*\$?[a-z]|\$\{\.\.\.\}/g, '{}')
    .replace(/\$\{this\./g, '${')
    // The first of the values that a variable may have.
    .replace(/;.*$/s, '')
    .replace(/[?#](?!\{).*$/s, '')
    .replace(/\s+/g, ' ')
    .trim()
  const [, alone] = /^\$\{([^}]*)\}$/.exec(text) ?? []
  return /^(?:\{\})*$/.test(text) || (alone !== undefined && !known && !TELLING.test(alone)) ? '' : text.slice(0, MAX_TARGET)
}

const CLIENT_METHODS: Record<string, string> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
  RequestMapping: '',
  GetExchange: 'GET',
  PostExchange: 'POST',
  PutExchange: 'PUT',
  DeleteExchange: 'DELETE',
  PatchExchange: 'PATCH',
  HttpExchange: '',
}
/** Of Retrofit, whose names JAX-RS has as well. */
const RETROFIT: Record<string, string> = { GET: 'GET', POST: 'POST', PUT: 'PUT', DELETE: 'DELETE', PATCH: 'PATCH', HEAD: 'HEAD', OPTIONS: 'OPTIONS', HTTP: '' }
const isRetrofit = (cls: ClassInfo, a: AnnotationData): boolean => Object.hasOwn(RETROFIT, a.name) && (cls.unit.imports[a.name]?.startsWith('retrofit2.') || cls.unit.stars.includes('retrofit2.http'))
const isExchange = (a: AnnotationData): boolean => a.name.endsWith('Exchange') && Object.hasOwn(CLIENT_METHODS, a.name)

/** An interface that Spring implements by calling another service. */
export function isClient(program: Program, cls: ClassInfo): boolean {
  if (cls.kind !== 'interface') return false
  if (program.effectiveAnnotations(cls.annotations, cls).some((a) => a.name === 'FeignClient' || a.name === 'HttpExchange')) return true
  return program.lineage(selfType(cls)).some(({ cls: c }) => c?.methods.some((m) => m.annotations.some((a) => isExchange(a) || isRetrofit(c, a))))
}

const textIn = (a: AnnotationData | undefined, ...names: string[]): string => {
  for (const n of names) {
    const text = /"((?:[^"\\]|\\.)*)"/.exec(a?.args[n]?.[0] ?? '')?.[1]
    if (text) return text
  }
  return ''
}

/** The request that a method of such an interface makes: "GET orders/api/orders/{id}". */
export function clientRequest(program: Program, cls: ClassInfo, method: MethodInfo): string {
  const { verb, service, path } = clientAddress(program, cls, method)
  return [verb, `${service}${path === '/' && service ? '' : path}`].filter(Boolean).join(' ')
}

/** `service` is the name or the start of an address; with an address, there may be a name as well. */
export function clientAddress(program: Program, cls: ClassInfo, method: MethodInfo): { verb?: string; service: string; name?: string; path: string } {
  const feign = program.effectiveAnnotations(cls.annotations, cls).find((a) => a.name === 'FeignClient')
  const wanted = signatureOf(program, method, undefined)
  // The mapping may be on an interface that the client extends, which can be shared with the controller.
  const lineage = program.lineage(selfType(cls))
  let mapping: AnnotationData | undefined
  let prefix = textIn(feign, 'path')
  for (const t of lineage) {
    const { cls: declaring } = t
    if (!declaring) continue
    const base = program.effectiveAnnotations(declaring.annotations, declaring).find((a) => a.name === 'RequestMapping' || a.name === 'HttpExchange')
    prefix ||= textIn(base, 'value', 'path', 'url')
    const declared = declaring.methods.find((x) => x.name === method.name && signatureOf(program, x, bindingsOf(t)) === wanted)
    mapping ??= declared && program.effectiveAnnotations(declared.annotations, declaring).find((a) => Object.hasOwn(CLIENT_METHODS, a.name) || isRetrofit(declaring, a))
  }
  const verb = mapping && (CLIENT_METHODS[mapping.name] || RETROFIT[mapping.name] || /\b[A-Z]{3,}\b/.exec(mapping.args.method?.[0] ?? '')?.[0])
  const own = textIn(mapping, 'value', 'path', 'url')
  // Such a method may ask for another address than the rest of its interface.
  // Without a path of its own, Retrofit gets the address as an argument.
  if (own.includes('://') || (!own && mapping && Object.hasOwn(RETROFIT, mapping.name))) return { ...(verb ? { verb } : {}), service: own, path: '' }
  const path = `${prefix && !prefix.startsWith('/') && !/^\$\{|:\/\//.test(prefix) ? '/' : ''}${prefix}/${own}`.replace(/(?<!:)\/+/g, '/').replace(/(.)\/$/, '$1')
  const [url, name] = [textIn(feign, 'url'), textIn(feign, 'name', 'value')]
  return { ...(verb ? { verb } : {}), service: url || name, ...(url && name ? { name } : {}), path }
}
