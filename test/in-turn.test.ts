import { expect, it } from 'vitest'
import { inTurn } from '../app/utils/in-turn'

it('starts a task only after the one before it has finished, even if that one failed', async () => {
  const order: string[] = []
  const task = (name: string, fails = false) => inTurn(async () => {
    order.push(`${name} start`)
    await new Promise(resolve => setTimeout(resolve, 5))
    order.push(`${name} end`)
    if (fails) throw new Error(name)
  })

  const results = await Promise.allSettled([task('a'), task('b', true), task('c')])
  expect(order).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end'])
  expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
})
