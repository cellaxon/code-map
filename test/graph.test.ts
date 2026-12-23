import { expect, it } from 'vitest'
import { analyzeAt, fixture } from './helpers/project'
import { render } from './helpers/render'

// One small project per group of cases. The expected maps are checked by hand; review any change to them.
it.each(['basic', 'jpa', 'dispatch', 'mapping', 'names', 'gaps'])('maps the %s fixture', async (name) => {
  await expect(render(await analyzeAt(fixture(name)))).toMatchFileSnapshot(`expected/${name}.txt`)
})
