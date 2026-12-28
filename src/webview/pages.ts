// Help and settings, shown over the list in the side bar.
import type { MessageKey, Translate } from '../shared/messages'
import type { SettingsInfo } from '../shared/protocol'
import { h, iconButton } from './dom'
import type { Host } from './host'

export type PageName = 'help' | 'settings'

const HELP: [title: MessageKey, text: MessageKey][] = [
  ['help.start', 'help.startText'],
  ['help.table', 'help.tableText'],
  ['help.changes', 'help.changesText'],
  ['help.large', 'help.largeText'],
  ['help.lines', 'help.linesText'],
  ['help.cursor', 'help.cursorText'],
  ['help.gaps', 'help.gapsText'],
  ['help.share', 'help.shareText'],
  ['help.keys', 'help.keysText'],
]

export class Pages {
  private readonly box = h('section', { id: 'page', hidden: true })
  private before: Element | null = null

  constructor(
    private readonly host: Host,
    private readonly t: Translate,
    /** What a page covers. It cannot be used meanwhile. */
    private readonly behind: HTMLElement,
  ) {
    document.body.append(this.box)
    this.box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close()
    })
  }

  async open(page: PageName): Promise<void> {
    if (page === 'help') return this.show('help.title', this.help())
    this.show('settings.title', this.settings(await this.host.request('settings', {})))
  }

  private show(title: MessageKey, content: HTMLElement[]): void {
    if (this.box.hidden) this.before = document.activeElement
    const back = iconButton('back', this.t('ui.toList'), () => this.close())
    this.box.replaceChildren(h('div', { className: 'page-head' }, back, h('h1', {}, this.t(title))), ...content)
    this.box.hidden = false
    this.behind.inert = true
    back.focus()
  }

  close(): void {
    if (this.box.hidden) return
    this.box.hidden = true
    this.behind.inert = false
    if (this.before instanceof HTMLElement) this.before.focus()
  }

  private help(): HTMLElement[] {
    return HELP.map(([title, text]) => h('div', { className: 'block' }, h('h2', {}, this.t(title)), h('p', {}, this.t(text))))
  }

  private settings(info: SettingsInfo): HTMLElement[] {
    const { t, host } = this
    const errors = h('p', { className: 'warning', hidden: true })
    errors.setAttribute('role', 'alert')
    const run = (work: Promise<unknown>): void =>
      void work.then(
        () => (errors.hidden = true),
        (e: unknown) => {
          errors.textContent = t('ui.error', { message: e instanceof Error ? e.message : String(e) })
          errors.hidden = false
        },
      )
    const fact = (name: MessageKey, ...value: (Node | string)[]): HTMLElement[] => [h('dt', { className: 'muted small' }, t(name)), h('dd', { className: 'break' }, ...value)]
    const facts = h(
      'dl',
      { className: 'facts' },
      ...fact('settings.project', info.project),
      ...fact(
        'settings.records',
        info.records,
        info.recordsExist ? h('button', { className: 'link', onclick: () => run(host.request('reveal', { what: 'records' })) }, t('settings.openRecords')) : h('div', { className: 'muted small' }, t('settings.noRecords')),
      ),
      ...fact('settings.repository', info.repository ?? t('settings.noRepository'), h('div', { className: 'muted small' }, t(info.repository ? 'settings.commit' : 'settings.noCommit'))),
      ...fact('settings.trust', t(info.trusted ? 'settings.trusted' : 'settings.untrusted')),
      ...fact('settings.version', info.version),
    )

    const idea = h('input', { type: 'text', value: info.ideaPath, placeholder: 'idea64.exe', onchange: () => run(host.request('settings', { set: { ideaPath: idea.value.trim() } })) })
    const ideaRow = h('label', { className: 'field', hidden: info.openWith !== 'idea' }, t('settings.ideaPath'), idea)
    const choice = (value: SettingsInfo['openWith'], text: string): HTMLElement =>
      h(
        'label',
        { className: 'choice' },
        h('input', {
          type: 'radio',
          name: 'openWith',
          value,
          checked: info.openWith === value,
          onchange: () => {
            ideaRow.hidden = value !== 'idea'
            run(host.request('settings', { set: { openWith: value } }))
          },
        }),
        text,
      )
    return [
      facts,
      errors,
      h('fieldset', {}, h('legend', {}, t('settings.openWith')), choice('vscode', t('settings.vscode')), choice('idea', 'IntelliJ IDEA'), ideaRow),
      h('button', { className: 'link', onclick: () => run(host.request('reveal', { what: 'settings' })) }, t('settings.all')),
    ]
  }
}
