import { openGaps, type EndpointInfo, type FoundCode, type Marks, type ProjectSummary, type RecordInfo } from '../core/types'
import type { Translate } from '../shared/messages'
import { ChangesView } from './changes'
import { h, icon, iconButton } from './dom'
import { groupEndpoints } from './groups'
import type { Requests } from '../shared/protocol'
import type { Host } from './host'
import { recordTitle, rowTag, shortMethod } from './parts'

type Tab = 'endpoints' | 'changes' | 'gaps'
/** Which endpoints the list is limited to. */
type Only = 'all' | 'writes' | 'uncertain'

export interface ListState {
  filter?: string
  only?: Only
  /** The branch that changes are compared with. */
  base?: string
}
export type CodeItem = FoundCode['items'][number]

export interface ListOptions {
  host: Host
  t: Translate
  saved: ListState
  /** With what has changed in its path, when it was picked for that. */
  onEndpoint: (id: string, at?: { node?: string; marks: Marks }) => void
  onCode: (item: CodeItem, marks?: Marks) => void
  onRecord: (r: RecordInfo) => void
  /** Has an agent fill gaps; absent where none can be started. */
  onFill?: () => void
  onOpen: (file: string, line: number) => void
  /** A gap was noted as needing nothing, or that was taken back: shows the project again. */
  onRecorded: () => Promise<void>
  /** The pointer rests on an endpoint, which is likely to be picked next. */
  onHover?: (id: string) => void
  /** The filter changed. */
  onChange: () => void
  onError: (e: unknown) => void
}

/** The list of APIs and gaps: in the side bar of VS Code, or on the left of the page in a browser. */
export class ListView {
  readonly element: HTMLElement
  private readonly t: Translate
  private project: ProjectSummary | undefined
  private current: string | undefined
  private showing: Tab = 'endpoints'
  private only: Only
  /** Groups that were opened or closed by hand. */
  private readonly toggled = new Map<string, boolean>()
  private found: FoundCode = { items: [], total: 0 }
  private searchTimer?: ReturnType<typeof setTimeout>

  private readonly stats = h('div', { className: 'muted small' })
  private readonly problem = h('div', { className: 'warning small', hidden: true })
  private readonly endpointsTab = this.tab('endpoints')
  private readonly changesTab = this.tab('changes')
  private readonly gapsTab = this.tab('gaps')
  private readonly changes: ChangesView
  private readonly filter: HTMLInputElement
  private readonly chips: HTMLElement
  private readonly list = h('div', { id: 'list' })
  private gapContent = ''

  constructor(private readonly o: ListOptions) {
    const { t, saved } = o
    this.t = t
    this.only = saved.only ?? 'all'
    this.filter = h('input', { id: 'filter', type: 'search', placeholder: t('ui.filter'), value: saved.filter ?? '', oninput: () => (this.search(), o.onChange()) })
    this.filter.setAttribute('aria-label', t('ui.filter'))
    const tabs = h('div', { className: 'tabs' }, this.endpointsTab, this.changesTab, this.gapsTab)
    tabs.setAttribute('role', 'tablist')
    const chip = (value: Only, text: string): HTMLElement => h('button', { className: 'filter-chip', value, onclick: () => ((this.only = value), this.renderEndpoints(), o.onChange()) }, text)
    this.chips = h('div', { className: 'filters' }, chip('all', t('ui.all')), chip('writes', t('ui.writes')), chip('uncertain', t('ui.uncertainOnly')))
    const searchBox = h('div', { className: 'search' }, icon('search'), this.filter)
    this.element = h('aside', { id: 'side' }, h('header', {}, this.stats, this.problem, searchBox, tabs, this.chips), this.list)
    this.changes = new ChangesView({
      host: o.host,
      t,
      base: saved.base ?? '',
      onEndpoint: o.onEndpoint,
      onCode: ({ id, kind, label, file, line }, marks) => o.onCode({ id, kind, label, file, line }, marks),
      onOpen: o.onOpen,
      onChange: () => (this.renderChangesTab(), o.onChange()),
    })
    this.listenToKeys()
  }

  get state(): ListState {
    return { filter: this.filter.value, only: this.only, base: this.changes.base }
  }

  /** Shows a project, or its new state after an analysis. */
  async show(project: ProjectSummary): Promise<void> {
    this.project = project
    this.renderHeader(project)
    this.changes.outdate()
    this.showTab(this.showing)
    if (this.filter.value) await this.findCode()
  }

  /** Marks the endpoint whose path is shown. */
  mark(id: string | undefined): void {
    this.current = id
    this.changes.mark(id)
    if (this.showing !== 'endpoints') return
    // Its group may be closed, for example after going back.
    if (id && !this.rows().some((r) => r.dataset.id === id)) this.renderEndpoints()
    for (const r of this.rows()) r.setAttribute('aria-current', String(r.dataset.id === id))
    this.rows().find((r) => r.dataset.id === id)?.scrollIntoView({ block: 'nearest' })
  }

  /** Something was committed, or another branch checked out: the code is the same, what it is compared with is not. */
  compareAgain(): void {
    this.changes.outdate()
    if (this.showing === 'changes') this.changes.show()
  }

  focusSearch(): void {
    this.filter.focus()
    this.filter.select()
  }

  private tab(id: Tab): HTMLButtonElement {
    const button = h('button', { id, className: 'tab', onclick: () => this.showTab(id) })
    button.setAttribute('role', 'tab')
    return button
  }

  private rows(): HTMLElement[] {
    return [...this.list.querySelectorAll<HTMLElement>('.row')]
  }

  private listenToKeys(): void {
    this.list.addEventListener('keydown', (e) => {
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !(e.target instanceof Element) || e.target.closest('form, select')) return
      e.preventDefault()
      const buttons = [...this.list.querySelectorAll<HTMLElement>('button:not(.icon-button, form button)')]
      // From the small button of a line, as from the line itself.
      const from = e.target.closest('.gap')?.querySelector<HTMLElement>('.item') ?? (e.target as HTMLElement)
      buttons[buttons.indexOf(from) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
    })
    this.filter.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown') return
      e.preventDefault()
      this.list.querySelector<HTMLElement>('button')?.focus()
    })
    document.addEventListener('keydown', (e) => {
      if (e.key !== '/' || (e.target instanceof Element && e.target.closest('input, textarea'))) return
      e.preventDefault()
      this.focusSearch()
    })
  }

  private endpointRow(e: EndpointInfo, text: string): HTMLElement {
    const flags = h(
      'span',
      { className: 'flags' },
      e.source && h('span', { className: 'added' }, this.t(e.stale ? 'stale' : e.confirmed ? 'confirmed' : 'added')),
      e.uncertain && h('span', { className: 'doubt' }, this.t('uncertain')),
      e.writes && h('span', {}, this.t('op.write')),
    )
    const row = h('button', { className: 'row', title: `${e.http} ${e.path}\n${e.handler}`, onclick: () => this.o.onEndpoint(e.id) }, rowTag(e.http), h('span', { className: 'cut' }, text), flags)
    row.dataset.id = e.id
    row.setAttribute('aria-current', String(e.id === this.current))
    row.addEventListener('mouseenter', () => this.o.onHover?.(e.id))
    return row
  }

  private isShown(e: EndpointInfo): boolean {
    return this.only === 'all' || (this.only === 'writes' ? e.writes : e.uncertain)
  }

  private renderEndpoints(): void {
    const { project } = this
    if (!project) return
    const text = this.filter.value.trim().toLowerCase()
    for (const c of this.chips.querySelectorAll('button')) c.setAttribute('aria-pressed', String(c.value === this.only))
    const shown = project.endpoints.filter((e) => this.isShown(e) && `${e.http} ${e.path} ${e.handler}`.toLowerCase().includes(text))
    const groups = groupEndpoints(shown)
    const content = groups.flatMap(({ name, items }): HTMLElement[] => {
      const rows = (): HTMLElement[] => items.map(({ endpoint, rest }) => this.endpointRow(endpoint, rest))
      if (!name) return rows()
      // While searching everything is open; otherwise only the group of the current endpoint.
      const open = this.toggled.get(name) ?? (!!text || items.some((i) => i.endpoint.id === this.current))
      const header = h('button', { className: 'group-header', title: name, onclick: () => (this.toggled.set(name, !open), this.renderEndpoints()) }, icon('chevron'), h('span', { className: 'cut' }, name), h('span', { className: 'count' }, String(items.length)))
      header.setAttribute('aria-expanded', String(open))
      return [header, ...(open ? [h('div', { className: 'grouped' }, ...rows())] : [])]
    })
    const code = text ? this.codeResults() : []
    if (code.length && content.length) content.unshift(h('h3', { className: 'section' }, `${this.t('ui.endpoints')} ${shown.length}`))
    // Keep the place in a long list when it is drawn again.
    const { scrollTop } = this.list
    this.list.replaceChildren(...content, ...code)
    if (!this.list.childElementCount) this.list.append(h('div', { className: 'empty' }, this.t('ui.noMatch')))
    this.list.scrollTop = scrollTop
  }

  /** Services, mappers, SQL and types whose name matches: the way from code to the APIs that use it. */
  private codeResults(): HTMLElement[] {
    if (!this.found.items.length) return []
    const rows = this.found.items.map((x) =>
      h('button', { className: 'item', title: `${x.file}:${x.line}`, onclick: () => this.o.onCode(x) }, h('div', { className: 'cut' }, x.label), h('div', { className: 'muted small cut' }, [this.t(`kind.${x.kind}`), x.sub].filter(Boolean).join(' · '))),
    )
    const more = this.found.total - this.found.items.length
    return [h('h3', { className: 'section' }, `${this.t('ui.code')} ${this.found.total}`), ...rows, ...(more > 0 ? [h('div', { className: 'empty small' }, this.t('ui.more', { count: more }))] : [])]
  }

  private search(): void {
    if (this.showing !== 'endpoints') this.showTab('endpoints')
    this.toggled.clear()
    if (!this.filter.value.trim()) this.found = { items: [], total: 0 }
    this.renderEndpoints()
    this.list.scrollTop = 0
    clearTimeout(this.searchTimer)
    this.searchTimer = setTimeout(() => void this.findCode().catch(this.o.onError), 150)
  }

  private async findCode(): Promise<void> {
    const text = this.filter.value
    const result: FoundCode = text.trim() ? await this.o.host.request('find', { text }) : { items: [], total: 0 }
    if (text !== this.filter.value) return // typed on meanwhile
    this.found = result
    if (this.showing === 'endpoints') this.renderEndpoints()
  }

  private gapItem(label: string, sub: string, file: string, line: number, onclick = () => this.o.onOpen(file, line)): HTMLElement {
    return h('button', { className: 'item', title: `${file}:${line}`, onclick }, h('div', { className: 'break' }, label), h('div', { className: 'muted small break clamp', title: sub }, sub))
  }

  /** A gap with a button that says it needs nothing. The reason is for whoever comes upon it later. */
  private openGap(item: HTMLElement, at: { file: string; line: number; label?: string }): HTMLElement {
    const { t } = this
    const note = h('input', { type: 'text', placeholder: t('gaps.reason'), maxLength: 300 })
    note.setAttribute('aria-label', t('gaps.reason'))
    const open = (isOpen: boolean): void => {
      form.hidden = !isOpen
      button.setAttribute('aria-expanded', String(isOpen))
      ;(isOpen ? note : button).focus()
    }
    const button = iconButton('done', t('gaps.check'), () => open(form.hidden !== false))
    button.setAttribute('aria-expanded', 'false')
    const save = h('button', { className: 'action', type: 'submit' }, t('gaps.check'))
    const form = h('form', { hidden: true }, note, h('div', { className: 'buttons' }, save, h('button', { type: 'button', className: 'quiet', onclick: () => open(false) }, t('gaps.cancel'))))
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      save.disabled = true
      this.record('check', { file: at.file, line: at.line, ...(at.label === undefined ? {} : { label: at.label }), note: note.value }).finally(() => (save.disabled = false))
    })
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') open(false)
    })
    return h('div', { className: 'gap' }, item, button, form)
  }

  private uncheckButton(id: string): HTMLElement {
    const button = iconButton('undo', this.t('gaps.undo'), () => {
      button.disabled = true
      void this.record('uncheck', { id }).finally(() => (button.disabled = false))
    })
    return button
  }

  private async record<M extends 'check' | 'uncheck'>(method: M, params: Requests[M]['params']): Promise<void> {
    try {
      await this.o.host.request(method, params)
      await this.o.onRecorded()
    } catch (e) {
      this.o.onError(e)
    }
  }

  private recordItem(r: RecordInfo): HTMLElement {
    const state = r.status === 'ok' ? (r.confirmed ? 'confirmed' : 'added') : r.status
    const item = this.gapItem(recordTitle(this.t, r), r.note ?? '', r.file, r.line, () => this.o.onRecord(r))
    item.prepend(h('span', { className: `state ${state}` }, this.t(state === 'added' ? 'fill.unconfirmed' : state)))
    return item
  }

  /** Whether an agent has filled gaps yet, what that is good for, and the button to start one. */
  private fillCard(filled: RecordInfo[], open: number): HTMLElement {
    const confirmed = filled.filter((r) => r.confirmed).length
    const { onFill } = this.o
    const button = open > 0 && onFill && h('button', { className: 'action', onclick: onFill }, this.t(filled.length ? 'fill.more' : 'fill.start'))
    return h(
      'div',
      { className: `fill ${filled.length ? 'filled' : 'unfilled'}` },
      h('b', {}, filled.length ? this.t('fill.count', { count: filled.length }) : this.t(open ? 'fill.none' : 'gaps.none')),
      filled.length > 0 && h('div', { className: 'muted small' }, this.t('fill.states', { unconfirmed: filled.length - confirmed, confirmed })),
      !filled.length && open > 0 && h('div', { className: 'small' }, this.t('fill.why')),
      filled.length > confirmed && h('div', { className: 'small' }, this.t('fill.confirmHint')),
      open > 0 && !onFill && h('div', { className: 'muted small' }, this.t('fill.noButton')),
      button,
      h('div', { className: 'muted small break' }, this.t('fill.where', { file: `${this.project?.name ?? ''}/.codemap/links.json` })),
    )
  }

  private renderGapList(): void {
    const { project } = this
    if (!project) return
    const g = project.gaps
    // The same list again: a reason that someone is typing stays.
    const content = JSON.stringify([project.name, g, project.annotations])
    if (content === this.gapContent && this.list.querySelector('#gap-list')) return
    this.gapContent = content
    const group = (title: string, items: HTMLElement[], hint = ''): Node[] =>
      items.length ? [h('h3', { className: 'section' }, `${title} ${items.length}`), ...(hint ? [h('div', { className: 'hint muted small' }, hint)] : []), ...items] : []
    const records = [...g.broken, ...g.stale].flatMap((id) => project.annotations.find((r) => r.id === id) ?? [])
    // Those that need another look are listed as gaps.
    const filled = project.annotations.filter((r) => r.status === 'ok' && r.type !== 'checked').toSorted((a, c) => Number(a.confirmed ?? false) - Number(c.confirmed ?? false))
    const checked = project.annotations.filter((r) => r.status === 'ok' && r.type === 'checked')
    const { scrollTop } = this.list
    this.list.replaceChildren(h('div', { id: 'gap-list' },
      this.fillCard(filled, openGaps(g)),
      ...group(this.t('fill.done'), filled.map((r) => this.recordItem(r))),
      ...group(this.t('gaps.candidates'), g.entryCandidates.map((c) => this.openGap(this.gapItem(shortMethod(c.id), `→ ${c.reaches.join(', ')}`, c.file, c.line), { file: c.file, line: c.line })), `${this.t('gaps.candidatesHint')} ${this.t('gaps.checkHint')}`),
      ...group(this.t('gaps.uncertain'), g.uncertain.map((u) => {
        const item = this.gapItem(u.label, [this.t(`note.${u.note}`), u.detail, u.also && this.t(u.sameBean ? 'gaps.sameBean' : 'gaps.also', { count: u.also.length })].filter(Boolean).join(' · '), u.file, u.line)
        return u.ofClass ? item : this.openGap(item, u)
      }), g.uncertain.some((u) => !u.ofClass) ? this.t('gaps.checkHint') : ''),
      ...group(this.t('gaps.records'), records.map((r) => this.recordItem(r))),
      ...group(this.t('gaps.files'), g.files.map((f) => this.gapItem(f.file, this.t(`file.${f.reason}`), f.file, f.line ?? 1))),
      ...group(this.t('gaps.checked'), checked.map((r) => h('div', { className: 'gap' }, this.gapItem(recordTitle(this.t, r), r.note, r.file, r.line, () => this.o.onRecord(r)), this.uncheckButton(r.id))), this.t('gaps.checkedHint')),
      ...group(this.t('gaps.unused'), g.unusedStatements.map((u) => this.gapItem(u.statement, `${u.file}:${u.line}`, u.file, u.line))),
    ))
    this.list.scrollTop = scrollTop
  }

  private showTab(tab: Tab): void {
    // The place in the list stays when the same tab is drawn again.
    const again = tab === this.showing
    this.showing = tab
    for (const b of [this.endpointsTab, this.changesTab, this.gapsTab]) b.setAttribute('aria-selected', String(b.id === tab))
    this.chips.hidden = tab !== 'endpoints'
    if (!again) this.list.scrollTop = 0
    if (tab === 'gaps') this.renderGapList()
    else if (tab === 'endpoints') this.renderEndpoints()
    else {
      if (!this.changes.element.isConnected) this.list.replaceChildren(this.changes.element)
      this.changes.show()
    }
  }

  private renderChangesTab(): void {
    const { impact } = this.changes
    this.changesTab.replaceChildren(this.t('ui.changes'), ...(impact ? [h('span', { className: 'count' }, String(impact.apis.length + impact.removed.length))] : []))
  }

  private renderHeader(project: ProjectSummary): void {
    const { stats: s, gaps: g } = project
    this.stats.replaceChildren(h('b', {}, project.name), ` ${this.t('ui.stats', { classes: s.javaClasses, mappers: s.mapperXml })}`)
    const count = (n: number): HTMLElement => h('span', { className: 'count' }, String(n))
    this.endpointsTab.replaceChildren(this.t('ui.endpoints'), count(s.endpoints))
    this.renderChangesTab()
    this.changesTab.title = this.t('changes.tab')
    this.gapsTab.replaceChildren(this.t('ui.gaps'), count(openGaps(g)))
    this.gapsTab.title = this.t('gaps.detail', { candidates: g.entryCandidates.length, uncertain: g.uncertain.length, records: g.broken.length + g.stale.length, files: g.files.length })
    this.problem.hidden = !project.storeProblem
    this.problem.textContent = project.storeProblem ? this.t(`store.${project.storeProblem}`) : ''
  }
}
