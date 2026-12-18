import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareLayout, type PlacedBlock } from '../studios/design/src/layout.ts'

const block = (nodeId: string, design: [number, number, number, number], actual: [number, number, number, number]): PlacedBlock => ({ nodeId, name: nodeId, design: { x: design[0], y: design[1], width: design[2], height: design[3] }, actual: { x: actual[0], y: actual[1], width: actual[2], height: actual[3] } })

test('整页位置：叠放的绝对定位页面直接比到页面顶部的距离，一个区块错位不连带别的区块', () => {
  const blocks = [
    block('hero', [0, 0, 750, 1624], [0, 0, 750, 1624]),
    block('title', [65, 82, 629, 314], [65, 82, 629, 314]),
    // 没有坐标的实例被放在了 (0, 0)
    block('button', [146, 1223, 280, 92], [0, 0, 280, 92]),
    block('tip', [21, 1339, 707, 46], [21, 1339, 707, 46]),
  ]
  const absolute = compareLayout(blocks, { tolerance: 2, rootMeasured: true, rootId: 'root', absolute: true })
  assert.deepEqual(absolute.differences.map(item => item.node + ' ' + item.field), ['button page-y', 'button page-x'])
  assert.match(absolute.differences[0]!.expected, /距页面顶部 1223px/)
  // 按「与上方区块的间距」比时，按钮错位会让它下面的提示条也被报出来
  const flow = compareLayout(blocks, { tolerance: 2, rootMeasured: true, rootId: 'root' })
  assert.ok(flow.differences.some(item => item.node === 'tip' && item.field === 'page-y'))
  // 多个区块偏了同样的距离：合并成一条
  const shifted = compareLayout([block('a', [0, 100, 10, 10], [0, 140, 10, 10]), block('b', [0, 300, 10, 10], [0, 340, 10, 10]), block('c', [0, 500, 10, 10], [0, 540, 10, 10])], { tolerance: 2, rootMeasured: true, rootId: 'root', absolute: true })
  assert.equal(shifted.differences.length, 1); assert.equal(shifted.differences[0]!.count, 3); assert.match(shifted.differences[0]!.actual, /一致偏下 40px/)
})
