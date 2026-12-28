import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compactTree, designTree, parseDsl, type DesignTreeNode } from '../studios/design/src/designDsl.ts'
import { distorted, gridOfFlex, inferLayout, layoutCensus, visibleBox } from '../studios/design/src/layoutPlan.ts'
import { christmasDslText } from './christmas-fixture.ts'

/** 造一个最小的设计树节点；box 是整页绝对坐标。 */
const make = (id: string, kind: DesignTreeNode['kind'], box: [number, number, number, number], children?: DesignTreeNode[], extra: Partial<DesignTreeNode> = {}): DesignTreeNode => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const label = (id: string, box: [number, number, number, number]) => make(id, 'text', box, undefined, { text: id })

test('布局推断：自上而下互不重叠的文字内容进文档流，不含文字的图形是压在下面的图层', () => {
  const card = make('card', 'group', [20, 100, 700, 400], [
    make('frame', 'vector', [20, 100, 700, 400]),
    make('star', 'vector', [660, 90, 40, 40]),
    label('title', [270, 130, 200, 40]),
    label('body', [60, 200, 600, 120]),
    label('note', [60, 344, 600, 60]),
  ])
  const hint = inferLayout(card)!
  assert.equal(hint.mode, 'stack')
  assert.deepEqual(hint.flow, ['title', 'body', 'note'])
  // 第一项到容器顶部 30，其余是与上一项的间距
  assert.deepEqual(hint.gap, [30, 30, 24])
  assert.deepEqual(hint.left, [250, 40, 40])
  assert.equal(hint.bottom, 96)
  // 与容器同大的边框图是容器自己的背景，只有没铺满的角花才是要定位的图层
  assert.deepEqual(hint.backgrounds, ['frame']); assert.deepEqual(hint.layers, ['star'])
})

test('布局推断：一行、网格、居中与整体叠放', () => {
  const row = make('row', 'group', [0, 0, 400, 60], [make('bg', 'shape', [0, 0, 400, 60]), label('a', [20, 10, 100, 40]), label('b', [140, 10, 100, 40]), label('c', [260, 10, 100, 40])])
  assert.deepEqual(inferLayout(row), { mode: 'row', flow: [{ row: ['a', 'b', 'c'], gap: 20, left: 20 }], gap: [10], bottom: 10, backgrounds: ['bg'] })
  const cell = (id: string, x: number, y: number) => make(id, 'group', [x, y, 200, 120], [make(id + '-icon', 'vector', [x + 60, y, 80, 80]), label(id + '-text', [x, y + 90, 200, 30])])
  const grid = make('grid', 'group', [0, 0, 660, 280], [cell('g1', 0, 0), cell('g2', 230, 0), cell('g3', 460, 0), cell('g4', 0, 160), cell('g5', 230, 160), cell('g6', 460, 160)])
  const hinted = inferLayout(grid)!
  assert.equal(hinted.mode, 'grid'); assert.equal(hinted.columns, 3); assert.equal(hinted.columnGap, 30); assert.equal(hinted.rowGap, 40)
  assert.deepEqual(hinted.flow, ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'])
  // 单独成行的内容在容器里水平居中：写 align，不写 left
  const button = make('button', 'component', [100, 0, 280, 92], [make('face', 'vector', [100, 0, 280, 92]), label('caption', [161, 18, 158, 47])])
  assert.equal(inferLayout(button)!.align, 'center'); assert.equal(inferLayout(button)!.left, undefined)
  // 互相重叠的内容排不进文档流：整体叠放
  const badge = make('badge', 'frame', [0, 0, 112, 96], [make('ring', 'vector', [15, 4, 81, 81]), label('count', [44, 14, 22, 50]), make('pill', 'frame', [2, 56, 108, 37], [label('pill-text', [12, 59, 88, 31])])])
  assert.deepEqual(inferLayout(badge), { mode: 'overlay', layers: ['ring'] })
  // 稿面开了自动布局的容器不推断；纯图形组不推断
  assert.equal(inferLayout({ ...row, flex: { flexDirection: 'row' } }), undefined)
  assert.equal(inferLayout(make('art', 'group', [0, 0, 100, 100], [make('p1', 'vector', [0, 0, 50, 50]), make('p2', 'vector', [50, 50, 50, 50])])), undefined)
})

test('布局推断：通栏插画上面的内容是舞台，后面的区块进文档流（圣诞页真实数据）', () => {
  const { root } = designTree(parseDsl(christmasDslText)!)
  const hint = inferLayout(root)!
  assert.equal(hint.mode, 'stack')
  // 主视觉插画高 1624，区块从 1430 开始：按钮、角标、提示条都在舞台里绝对定位
  assert.equal(hint.stage!.height, 1430)
  // 主视觉里只有贴右边的两个悬浮按钮定位；日期在上，「剩餘次數 + 两个按钮」一行与提示条贴底
  assert.deepEqual(hint.stage!.items, ['53:9469', '53:8700'])
  assert.deepEqual(hint.stage!.flow, ['55:21748', { row: ['53:7319', '53:3326', '49:3903'], gap: [19, 18], left: 15 }, '53:7166'])
  assert.deepEqual(hint.stage!.gap, [374, 808, 24]); assert.equal(hint.stage!.push, 1); assert.equal(hint.stage!.align, 'center'); assert.equal(hint.stage!.bottom, 45)
  assert.equal(hint.flow![0], '55:02833')
  // 主视觉图铺满舞台：是舞台盒子的背景；标题的装饰落在舞台范围里，归舞台
  assert.deepEqual(hint.stage!.backgrounds, ['55:19635']); assert.ok(hint.stage!.layers!.includes('55:26989')); assert.ok(!hint.layers!.includes('55:26989'))
  // 规则区：边框与角花是图层，文字栏（稿面是自动布局）进文档流并居中
  const rules = [...root.children!].find(node => node.id === '55:09477')!
  const ruled = inferLayout(rules)!
  assert.deepEqual(ruled.flow, ['55:21735']); assert.equal(ruled.align, 'center'); assert.ok(ruled.backgrounds!.includes('55:09509')); assert.ok(ruled.layers!.includes('55:09487'))
  // 推断结果写进精简设计树；整棵树里文档流与自动布局的容器远多于整体叠放的
  // 奖品区：稿面是纵向 flex 套两行横向 flex，各行三列对齐——等价于 3 列的 grid
  const coupons = gridOfFlex([...designTree(parseDsl(christmasDslText)!).nodes.values()].find(node => node.id === '55:2561')!)!
  assert.equal(coupons.columns, 3); assert.equal(coupons.rowGap, 48); assert.equal(coupons.items.length, 6)
  const compact = compactTree(root) as { layout?: { mode: string } }
  assert.equal(compact.layout?.mode, 'stack')
  const census = layoutCensus(root)
  assert.ok(census.flex + census.stack > census.overlay * 3, JSON.stringify(census))
})

test('布局推断：占了大半的主体进文档流，搭在它上面的小件钉住；带底纹的面板不算舞台；缩放过的实例不排版', () => {
  // 面板上沿搭着一条标题：面板是主体，标题钉住
  const section = make('section', 'frame', [0, 0, 750, 760], [
    make('border', 'vector', [8, 20, 734, 730]),
    make('panel', 'group', [44, 52, 662, 676], [make('fill', 'shape', [44, 52, 662, 676], undefined, { mask: 'outline' }), make('texture', 'image', [44, 16, 662, 993]), label('copy', [64, 120, 600, 560])]),
    make('ribbon', 'group', [212, 5, 326, 103], [make('ribbon-art', 'vector', [212, 5, 326, 103]), label('ribbon-text', [300, 12, 149, 47])]),
  ])
  const hint = inferLayout(section)!
  assert.equal(hint.mode, 'stack'); assert.deepEqual(hint.flow, ['panel']); assert.deepEqual(hint.pinned, ['ribbon']); assert.deepEqual(hint.gap, [52]); assert.equal(hint.bottom, 32)
  // 面板里：底纹图铺满，但内容占了大半——位图只是背景，内容照常进文档流；伸出蒙版的底纹不算进下内边距
  const panel = inferLayout(section.children![1]!)!
  assert.equal(panel.stage, undefined); assert.deepEqual(panel.flow, ['copy']); assert.equal(panel.bottom, 48)
  // 普通的组盒子比内容矮：按内容实际的底边算
  const short = make('short', 'group', [0, 0, 300, 100], [make('bg', 'vector', [0, 0, 300, 400]), label('t', [10, 10, 100, 30])])
  assert.equal(visibleBox(short).height, 400)
  assert.equal(visibleBox(section.children![1]!).height, 676)
  // 缩放过的实例：内容远远伸出外框
  const scaled = make('scaled', 'instance', [0, 0, 120, 120], [make('art', 'shape', [0, 0, 228, 228]), label('big', [20, 60, 200, 120])])
  assert.equal(distorted(scaled), true); assert.equal(inferLayout(scaled), undefined)
})
