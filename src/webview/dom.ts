type Child = Node | string | false | null | undefined

/** Creates an element. Children are added as text, never as markup: names come from the analysed code. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...children.filter((c): c is Node | string => !!c || c === ''))
  return el
}
