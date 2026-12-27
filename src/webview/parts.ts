// Small pieces that both the list and the details use.
import type { RecordInfo } from '../core/types'
import type { Translate } from '../shared/messages'
import { h } from './dom'

/** The column for these is as wide as "DELETE". The full name is in the tooltip of the row and in the heading. */
const SHORT: Record<string, string> = { SCHEDULER: 'JOB', LISTENER: 'LISTEN', STARTUP: 'START', INTERCEPTOR: 'INTER', VALIDATOR: 'VALID' }

export const httpTag = (http: string, text = http): HTMLElement => h('span', { className: `http ${/^[A-Z]+$/.test(http) ? http : ''}` }, text)
export const rowTag = (http: string): HTMLElement => httpTag(http, SHORT[http])

const lastPart = (s: string): string => s.slice(s.lastIndexOf('.') + 1)
/** "a.b.C#run(String)" as "C.run(String)", and a class "a.b.C" as "C". */
export const shortMethod = (id: string): string => {
  const [cls = '', method] = id.split('#')
  return method === undefined ? lastPart(cls) : `${lastPart(cls)}.${method}`
}
/** One gap about a class goes by the name it has in the list. */
const checkedTitle = ({ method = '', gaps }: RecordInfo): string => (!method.includes('#') && gaps?.length === 1 ? (gaps[0] ?? '') : shortMethod(method))
export const recordTitle = (t: Translate, r: RecordInfo): string =>
  r.type === 'checked' ? checkedTitle(r) : r.type === 'entry' ? t('ui.entry', { name: r.name ?? '' }) : t('ui.link', { from: shortMethod(r.from ?? ''), to: shortMethod(r.to ?? '') })
