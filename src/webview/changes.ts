// The tab that tells which APIs the changed code affects.
import type { AffectedApi, ChangedCode, Impact, Marks } from '../core/types'
import { errorText, type Translate } from '../shared/messages'
import { h } from './dom'
import type { Host } from './host'
import { rowTag } from './parts'

export interface ChangesOptions {
  host: Host
  t: Translate
  /** The branch to compare with; empty for the last commit. */
  base: string
  onEndpoint: (id: string, at: { node?: string; marks: Marks }) => void
  onCode: (item: ChangedCode, marks: Marks) => void
  onOpen: (file: string, line: number) => void
  /** Another branch was chosen, or there is something else to show. */
  onChange: () => void
}

/** Names under an API; more are only counted. */
const MAX_NAMES = 2
const MAX_FILES = 50

export class ChangesView {
  readonly element = h('div', {})
  base: string
  impact: Impact | undefined
  current: string | undefined
  private bases: string[] = []
  private stale = true
  private asked = 0
  private readonly choice: HTMLSelectElement
  private readonly content = h('div', {})

  constructor(private readonly o: ChangesOptions) {
    this.base = o.base
    this.choice = h('select', { onchange: () => ((this.base = this.choice.value), o.onChange(), void this.load()) })
    this.choice.setAttribute('aria-label', o.t('changes.base'))
    this.content.setAttribute('aria-live', 'polite')
    this.element.append(h('div', { className: 'base' }, this.choice), this.content)
    this.renderChoice()
  }

  /** Asks again the next time this is shown. */
  outdate(): void {
    this.stale = true
  }

  show(): void {
    if (this.stale) void this.load()
  }

  mark(id: string | undefined): void {
    this.current = id
    for (const r of this.content.querySelectorAll<HTMLElement>('.api')) r.setAttribute('aria-current', String(r.dataset.id === id))
  }

  private async load(): Promise<void> {
    const { t, host } = this.o
    const mine = ++this.asked
    this.stale = false
    if (!this.impact || this.impact.base !== this.base) this.content.replaceChildren(h('div', { className: 'empty' }, t('changes.loading')))
    try {
      const impact = await host.request('impact', { base: this.base })
      if (mine !== this.asked) return // another branch was chosen meanwhile
      this.impact = impact
      this.bases = impact.bases
      this.renderChoice()
      this.render(impact)
    } catch (e) {
      if (mine !== this.asked) return
      this.impact = undefined
      this.stale = true
      this.content.replaceChildren(h('div', { className: 'empty' }, errorText(t, e)))
    }
    this.o.onChange()
  }

  private renderChoice(): void {
    const { t } = this.o
    const option = (value: string, text: string): HTMLOptionElement => h('option', { value, selected: value === this.base }, text)
    // The branch chosen earlier may be gone; it stays in the list, so that what is shown is what is compared.
    const bases = this.base && !this.bases.includes(this.base) ? [this.base, ...this.bases] : this.bases
    this.choice.replaceChildren(option('', t('changes.uncommitted')), ...bases.map((b) => option(b, t('changes.since', { branch: b }))))
  }

  private render({ apis, removed, code, others, marks }: Impact): void {
    const { t } = this.o
    const group = (title: string, items: HTMLElement[], hint = ''): Node[] =>
      items.length ? [h('h3', { className: 'section' }, `${title} ${items.length}`), ...(hint ? [h('div', { className: 'hint muted small' }, hint)] : []), ...items] : []
    const gone = removed.map((e) => h('div', { className: 'row gone', title: `${e.http} ${e.path}` }, rowTag(e.http), h('span', { className: 'cut' }, e.path)))
    const files = others.slice(0, MAX_FILES).map((f) => h('div', { className: 'item muted small break' }, f))
    const { scrollTop } = this.element.parentElement ?? { scrollTop: 0 }
    this.content.replaceChildren(
      ...(code.length || others.length || removed.length ? [] : [h('div', { className: 'empty' }, t(this.base ? 'changes.noneSince' : 'changes.none'))]),
      ...(code.length && !apis.length && !removed.length ? [h('div', { className: 'empty' }, t('changes.noApis'))] : []),
      ...group(t('changes.apis'), apis.map((e) => this.apiRow(e, code, marks))),
      ...group(t('changes.removed'), gone),
      ...group(t('changes.code'), code.map((c) => this.codeRow(c, marks))),
      ...group(t('changes.others'), files, t('changes.othersHint')),
      ...(others.length > MAX_FILES ? [h('div', { className: 'empty small' }, t('changes.moreFiles', { count: others.length - MAX_FILES }))] : []),
    )
    if (this.element.parentElement) this.element.parentElement.scrollTop = scrollTop
  }

  private apiRow(e: AffectedApi, code: ChangedCode[], marks: Marks): HTMLElement {
    const { t } = this.o
    const names = [...new Set(e.by.flatMap((i) => code[i]?.label ?? []))]
    const more = names.length > MAX_NAMES ? ` +${names.length - MAX_NAMES}` : ''
    const flags = h('span', { className: 'flags' }, e.state && h('span', { className: 'added' }, t(`changes.${e.state}`)), e.uncertain && h('span', { className: 'doubt' }, t('uncertain')), e.writes && h('span', {}, t('op.write')))
    const row = h(
      'button',
      { className: 'row api', title: [`${e.http} ${e.path}`, e.was && t('changes.was', { api: e.was }), ...names].filter(Boolean).join('\n'), onclick: () => this.o.onEndpoint(e.id, { ...(e.node ? { node: e.node } : {}), marks }) },
      rowTag(e.http),
      h('span', { className: 'cut' }, e.path),
      flags,
      (e.was || names.length > 0) && h('span', { className: 'why muted small cut' }, e.was ? t('changes.was', { api: e.was }) : `${names.slice(0, MAX_NAMES).join(', ')}${more}`),
    )
    row.dataset.id = e.id
    row.setAttribute('aria-current', String(e.id === this.current))
    return row
  }

  private codeRow(c: ChangedCode, marks: Marks): HTMLElement {
    const { t, onCode, onOpen } = this.o
    const what = [t(`kind.${c.kind}`), t(`changes.code.${c.change}`), c.detail, c.change !== 'removed' && (c.apis ? t('ui.methodReach', { count: c.apis }) : t('changes.noApi'))].filter(Boolean).join(' · ')
    const content = [h('div', { className: 'cut' }, c.label), h('div', { className: 'muted small cut' }, what)]
    const title = `${c.file}:${c.line}\n${what}`
    if (c.change === 'removed') return h('div', { className: 'item gone', title }, ...content)
    return h('button', { className: 'item', title, onclick: () => (c.id ? onCode(c, marks) : onOpen(c.file, c.line)) }, ...content)
  }
}
