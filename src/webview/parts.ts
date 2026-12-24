// Small pieces that both the list and the details use.
import type { RecordInfo } from '../core/types'
import type { Translate } from '../shared/messages'
import { h } from './dom'

export const httpTag = (http: string): HTMLElement => h('span', { className: `http ${/^[A-Z]+$/.test(http) ? http : ''}` }, http)

const lastPart = (s: string): string => s.slice(s.lastIndexOf('.') + 1)
/** "a.b.C#run(String)" as "C.run(String)". */
export const shortMethod = (id: string): string => `${lastPart(id.split('#')[0] ?? '')}.${id.split('#')[1] ?? ''}`
export const recordTitle = (t: Translate, r: RecordInfo): string =>
  r.type === 'entry' ? t('ui.entry', { name: r.name ?? '' }) : t('ui.link', { from: shortMethod(r.from ?? ''), to: shortMethod(r.to ?? '') })
