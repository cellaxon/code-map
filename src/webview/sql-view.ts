import type { SqlText } from '../core/types'
import type { Translate } from '../shared/messages'
import { h, icon, iconButton } from './dom'

/** The SQL of a statement as the code has it, followed by the parts that it includes. */
export function sqlBlocks(t: Translate, parts: SqlText[], onOpen: (file: string, line: number) => void): HTMLElement[] {
  const [first, ...included] = parts
  if (!first) return []
  const title = first.jpql ? 'JPQL' : 'SQL'
  const copy = iconButton('copy', t('ui.copySql'), () => {
    void navigator.clipboard.writeText(first.text).then(() => {
      copy.replaceChildren(icon('done'))
      setTimeout(() => copy.replaceChildren(icon('copy')), 1500)
    })
  })
  return [
    h('div', { className: 'sql-head' }, h('h3', {}, title), copy),
    text(first, title),
    ...included.flatMap((p) => [h('button', { className: 'file', title: t('ui.open'), onclick: () => onOpen(p.file, p.line) }, icon('open'), h('span', { className: 'break' }, p.name ?? '')), text(p, p.name ?? title)]),
    ...(parts.some((p) => p.text.includes('${')) ? [h('div', { className: 'muted small' }, t('ui.sqlOpen'))] : []),
  ]
}

function text({ text }: SqlText, label: string): HTMLElement {
  // It may have to be scrolled, also with the keyboard.
  const box = h('pre', { className: 'sql', tabIndex: 0 }, text)
  box.setAttribute('role', 'region')
  box.setAttribute('aria-label', label)
  return box
}
