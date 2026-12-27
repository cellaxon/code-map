// Small pieces that both the list and the details use.
import type { RecordInfo } from '../core/types'
import type { Translate } from '../shared/messages'
import { h } from './dom'

/** The column for these is as wide as "DELETE". The full name is in the tooltip of the row and in the heading. */
const SHORT: Record<string, string> = { SCHEDULER: 'JOB', LISTENER: 'LISTEN', STARTUP: 'START', INTERCEPTOR: 'INTER', VALIDATOR: 'VALID' }

export const httpTag = (http: string, text = http): HTMLElement => h('span', { className: `http ${/^[A-Z]+$/.test(http) ? http : ''}` }, text)
export const rowTag = (http: string): HTMLElement => httpTag(http, SHORT[http])

const lastPart = (s: string): string => s.slice(s.lastIndexOf('.') + 1)
/** "a.b.C#run(String)" as "C.run(String)". */
export const shortMethod = (id: string): string => `${lastPart(id.split('#')[0] ?? '')}.${id.split('#')[1] ?? ''}`
export const recordTitle = (t: Translate, r: RecordInfo): string =>
  r.type === 'checked' ? shortMethod(r.method ?? '') : r.type === 'entry' ? t('ui.entry', { name: r.name ?? '' }) : t('ui.link', { from: shortMethod(r.from ?? ''), to: shortMethod(r.to ?? '') })
