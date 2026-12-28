// The declarations of a Java file as text, to tell which of them differ between two versions.
import type { Node } from 'web-tree-sitter'
import { isComment, kids, lineOf } from '../syntax'
import { annotationName, CLASS_KIND, isAnnotation, paramsOf } from './extract-java'
import { simpleTypeName } from './type-text'

export interface JavaPart {
  /** class: all of a class but its fields and methods. */
  kind: 'class' | 'field' | 'method'
  /** Fully qualified name of the class. */
  cls: string
  /** Name of the class or field; for a method as in its ID: `place(OrderForm)`. */
  name: string
  line: number
  /** Without comments and with one space between any two tokens. */
  text: string
}

/** Annotations that change nothing about what the code does, or whose effect shows where it is used. */
const QUIET = /^(?:Slf4j|XSlf4j|Log|Log4j2?|CommonsLog|JBossLog|Flogger|CustomLog|(?:No|All|Required)ArgsConstructor|SuppressWarnings|Generated)$/
const TOKENS = /"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[\w$\u0080-\uffff]+|[^\s\w]/g

const tokens = (source: string): string => (source.replace(/\r\n?/g, '\n').match(TOKENS) ?? []).filter((t) => !t.startsWith('//') && !t.startsWith('/*')).join(' ')

export function outline(root: Node): JavaPart[] {
  const out: JavaPart[] = []
  const pkg = kids(root).find((n) => n.type === 'package_declaration')
  const prefix = pkg ? (kids(pkg).find((c) => c.type.endsWith('identifier'))?.text ?? '') : ''
  for (const n of kids(root)) addClass(n, prefix, out)
  return out
}

// Joined by line ends, as a comment may reach to the end of its line.
const isQuiet = (n: Node): boolean => isAnnotation(n) && QUIET.test(annotationName(n))
/** Text of a node without the annotations that do not count. */
const heading = (n: Node): string => (n.type === 'modifiers' ? n.children.map((c) => (c && !isQuiet(c) ? c.text : '')).join('\n') : n.text)

function addClass(n: Node, outer: string, out: JavaPart[]): void {
  const name = n.childForFieldName('name')?.text
  if (!CLASS_KIND[n.type] || !name) return
  const cls = outer ? `${outer}.${name}` : name
  const body = n.childForFieldName('body')
  const rest = n.children.flatMap((c) => (c && c.id !== body?.id ? [heading(c)] : []))
  const own: JavaPart = { kind: 'class', cls, name, line: lineOf(n.childForFieldName('name') ?? n), text: '' }
  out.push(own)
  const add = (kind: 'field' | 'method', member: string, at: Node, source: string): void => void out.push({ kind, cls, name: member, line: lineOf(at), text: tokens(source) })
  for (const m of (body ? kids(body) : []).flatMap((x) => (x.type === 'enum_body_declarations' ? kids(x) : [x]))) {
    const id = m.childForFieldName('name')
    if (CLASS_KIND[m.type]) addClass(m, cls, out)
    else if (m.type === 'enum_constant') add('field', id?.text ?? '', m, m.text)
    else if (m.type === 'field_declaration' || m.type === 'constant_declaration') {
      const declarators = kids(m).filter((d) => d.type === 'variable_declarator')
      const shared = kids(m).filter((d) => d.type !== 'variable_declarator').map((d) => d.text).join('\n')
      for (const d of declarators) add('field', d.childForFieldName('name')?.text ?? '', d, `${shared}\n${d.text}`)
    } else if (/^(?:method|constructor|compact_constructor|annotation_type_element)_declaration$/.test(m.type)) {
      const params = paramsOf(m.childForFieldName('parameters')).map((p) => simpleTypeName(p.type))
      add('method', `${m.type.includes('constructor') ? '<init>' : (id?.text ?? '')}(${params.join(',')})`, id ?? m, m.text)
    } else if (!isComment(m)) rest.push(m.text) // initialisers
  }
  own.text = tokens(rest.join('\n'))
}
