/**
 * 稿面给容器写的最小 / 最大尺寸、定高容器里内容多出或少了一点：骨架照稿面的声明写。
 * 真实稿的情形：一栏文字写着最小高度 228（内容只有 162，上下居中）；26×26 的序号圆点写着最小宽度 26；
 * 商品卡的文字区定高 74，三行字加间距是 76——随内容的话每张卡片高出 2px，一页累下来长出十几像素。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designTree, type RawDsl, type RawNode } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, declClass, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'

type Node = Parameters<typeof buildSkeleton>[0]
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const label = (id: string, box: [number, number, number, number]) => make(id, 'text', box, undefined, { text: '文字', runs: [{ text: '文字', size: 16 }] })
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const build = (...nodes: Node[]) => buildSkeleton(make('root', 'frame', [0, 0, 1440, 900], [...nodes, label('note', [0, 800, 100, 22])], { flex: { flexDirection: 'column' } }), { assets: new Map(), whole: new Map() })
const raw = (root: RawNode): RawDsl => ({ styles: {}, nodes: [root] })

test('设计树：读出稿面写的最小 / 最大尺寸；被整体缩放过的、旋转过的节点不取', () => {
  const frame = (id: string, extra: Partial<RawNode> = {}, layout: Record<string, number> = {}): RawNode => ({ id, type: 'FRAME', layoutStyle: { width: 200, height: 100, relativeX: 0, relativeY: 0, ...layout }, ...extra })
  const tree = designTree(raw({ id: 'root', type: 'FRAME', layoutStyle: { width: 750, height: 600, relativeX: 0, relativeY: 0 }, children: [
    frame('both', {}, { minWidth: 132, maxWidth: 159.04 }), frame('tall', {}, { minHeight: 228 }), frame('plain'),
    frame('scaled', { _scale: 0.5 }, { minWidth: 132 }), frame('turned', {}, { minWidth: 132, rotate: 90 }), frame('zero', {}, { minWidth: 0 }),
  ] }))
  assert.deepEqual(tree.nodes.get('both')!.limits, { minWidth: 132, maxWidth: 159 })
  assert.deepEqual(tree.nodes.get('tall')!.limits, { minHeight: 228 })
  for (const id of ['plain', 'scaled', 'turned', 'zero']) assert.equal(tree.nodes.get(id)!.limits, undefined, id)
})

test('骨架：最小 / 最大尺寸照写；已经写了定宽的不重复写，和盒子对不上的（旧数据）不写', () => {
  // 序号圆点：横向、宽度随内容，最小宽度 26
  const dot = make('dot', 'frame', [0, 0, 26, 26], [label('dot-text', [7, 0, 12, 26])], { flex: { flexDirection: 'row', justifyContent: 'center', mainSizing: 'auto', crossSizing: 'fixed' }, limits: { minWidth: 26 } })
  // 一栏文字：纵向、高度随内容，最小高度 228，内容上下居中
  const column = make('column', 'frame', [0, 100, 560, 228], [label('column-title', [0, 133, 560, 90]), label('column-more', [0, 247, 140, 48])], { flex: { flexDirection: 'column', justifyContent: 'center', mainSizing: 'auto', crossSizing: 'fixed', gap: '24px' }, limits: { minHeight: 228 } })
  // 一行里两个填充项：最小 132、最大 800 照写（原来的 min-width: 0 换成稿面的）；最大值比盒子还小的是旧数据，不写
  const half = (id: string, x: number, limits: Node['limits']) => make(id, 'frame', [x, 400, 720, 100], [label(id + '-text', [x, 400, 200, 22])], { grow: true, flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' }, limits })
  const row = make('row', 'frame', [0, 400, 1440, 100], [half('left', 0, { minWidth: 132, maxWidth: 800 }), half('right', 720, { maxWidth: 500 })], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'fixed' } })
  // 定宽 144 的卡片写着最大宽度 144：宽度已经写了，不再写 max-width
  const card = (id: string, x: number) => make(id, 'frame', [x, 600, 144, 100], [label(id + '-text', [x, 600, 100, 22])], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' }, limits: { maxWidth: 144, minWidth: 300 } })
  const cards = make('cards', 'frame', [0, 600, 320, 100], [card('first', 0), card('second', 176)], { flex: { flexDirection: 'row', mainSizing: 'auto', crossSizing: 'auto', gap: '32px' } })
  const page = build(dot, column, row, cards)
  assert.equal(value(find(page, 'dot')!, 'min-width'), '26px'); assert.equal(value(find(page, 'dot')!, 'width'), undefined)
  assert.equal(value(find(page, 'column')!, 'min-height'), '228px'); assert.equal(value(find(page, 'column')!, 'height'), undefined)
  assert.equal(value(find(page, 'left')!, 'flex'), '1'); assert.equal(value(find(page, 'left')!, 'min-width'), '132px'); assert.equal(value(find(page, 'left')!, 'max-width'), '800px')
  assert.equal(find(page, 'left')!.decls.filter(([name]) => name === 'min-width').length, 1)
  assert.equal(value(find(page, 'right')!, 'min-width'), '0'); assert.equal(value(find(page, 'right')!, 'max-width'), undefined)
  assert.equal(value(find(page, 'first')!, 'width'), '144px'); assert.equal(value(find(page, 'first')!, 'max-width'), undefined); assert.equal(value(find(page, 'first')!, 'min-width'), undefined)
  // Tailwind 写法
  const unit = (px: number) => px + 'px'
  assert.equal(declClass(['min-width', '132px'], unit), 'min-w-[132px]'); assert.equal(declClass(['max-width', '800px'], unit), 'max-w-[800px]')
  assert.equal(declClass(['min-height', '228px'], unit), 'min-h-[228px]'); assert.equal(declClass(['max-height', '90px'], unit), 'max-h-[90px]')
  assert.equal(declClass(['min-width', '0'], unit), 'min-w-0'); assert.equal(declClass(['max-width', 'none'], unit), 'max-w-none')
})

test('纵向定高的容器：内容多出一点的照定的高度写，少了一点的写最小高度，正好排满的不写，多出很多的照旧随内容', () => {
  const lines = (id: string, y: number, heights: number[]) => { let top = y; return heights.map((height, index) => { const node = label(id + '-' + index, [0, top, 220, height]); top += height + 4; return node }) }
  const block = (id: string, y: number, height: number, heights: number[], extra: Record<string, unknown> = {}) => make(id, 'frame', [0, y, 220, height], lines(id, y, heights), { flex: { flexDirection: 'column', mainSizing: 'fixed', crossSizing: 'fixed', gap: '4px', ...extra } })
  // 三行字 20 + 30 + 18 加两段间距是 76，盒子定高 74
  const over = block('over', 0, 74, [20, 30, 18])
  // 正好排满
  const exact = block('exact', 100, 76, [20, 30, 18])
  // 20 高的文字按钮里一行 18 高的字，上下居中
  const under = make('under', 'frame', [0, 200, 103, 20], [label('under-text', [0, 201, 103, 18])], { flex: { flexDirection: 'column', justifyContent: 'center', alignItems: 'center', mainSizing: 'fixed', crossSizing: 'auto', gap: '4px' } })
  // 内容比盒子高出一大截（滚动区或旧数据）：不写死高度
  const far = block('far', 300, 74, [60, 60, 60])
  const page = build(over, exact, under, far)
  assert.equal(value(find(page, 'over')!, 'height'), '74px'); assert.equal(value(find(page, 'over')!, 'min-height'), undefined)
  assert.equal(value(find(page, 'exact')!, 'height'), undefined); assert.equal(value(find(page, 'exact')!, 'min-height'), undefined)
  assert.equal(value(find(page, 'under')!, 'min-height'), '20px'); assert.equal(value(find(page, 'under')!, 'height'), undefined)
  assert.equal(value(find(page, 'far')!, 'height'), undefined); assert.equal(value(find(page, 'far')!, 'min-height'), undefined)
})
