// Reads what SeaORM is told in attributes, from their text, and adds the types that its derives write.
import type { ItemData, TypeData } from './model'

const said = (key: string, text: string): string | undefined => new RegExp(String.raw`\b${key}\s*=\s*"([^"]*)"`).exec(text)?.[1]

/** #[sea_orm(table_name = "orders", schema_name = "shop")] struct Model: the table, and the types Entity and ActiveModel beside it. */
export function entityTypes(model: ItemData, attributes: string[]): ItemData[] {
  const isWhole = model.derives?.includes('DeriveEntityModel')
  if (model.kind !== 'struct' || model.name !== 'Model' || !(isWhole || model.derives?.includes('DeriveActiveModel'))) return []
  const text = attributes.filter((a) => /^#\[\s*sea_orm\b/.test(a)).join('\n')
  const [table, schema] = [said('table_name', text), said('schema_name', text)]
  const active: ItemData = {
    kind: 'struct',
    name: 'ActiveModel',
    line: model.line,
    derives: ['DeriveActiveModel'],
    fields: new Map([...(model.fields ?? [])].map(([name, type]): [string, TypeData] => [name, { name: 'ActiveValue', args: [type] }])),
  }
  return [...(isWhole && table ? [{ kind: 'struct' as const, name: 'Entity', line: model.line, derives: ['DeriveEntity'], fields: new Map(), table: schema ? `${schema}.${table}` : table }] : []), active]
}

/** #[sea_orm(belongs_to = "super::customer::Entity")] Customer: the entity on the other side, by variant. */
export function relationsOf(variants: { name: string; attributes: string[] }[]): Map<string, string> | undefined {
  const out = new Map<string, string>()
  for (const { name, attributes } of variants) {
    const text = attributes.join('\n')
    const to = said('belongs_to', text) ?? said('has_many', text) ?? said('has_one', text)
    if (to) out.set(name, to.replace(/\s+/g, ''))
  }
  return out.size ? out : undefined
}
