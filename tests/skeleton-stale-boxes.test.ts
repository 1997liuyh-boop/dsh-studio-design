/**
 * 设计数据里的盒子信不过时：骨架按自动布局的声明画，自检不把「盒子对不上」当成「画错了」。
 * 组件实例改过尺寸、文字之后，设计数据里常留着组件原来的内边距与坐标；文字的盒子也常比字宽得多。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Image } from '../studios/design/src/compare.ts'
import { buildSkeleton, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { CHECK_HIGH, checkSkeleton, coarseMismatch, type CheckBox } from '../studios/design/src/skeletonCheck.ts'

type Node = Parameters<typeof buildSkeleton>[0]
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const label = (id: string, box: [number, number, number, number]) => make(id, 'text', box, undefined, { text: '文字', runs: [{ text: '文字', size: 16 }] })
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]

test('纵向定高的容器：内容没排满时写出最小高度（一行字在 48 高的按钮里居中），正好排满的不写', () => {
  // 按钮：纵向、定高 48、上下居中，里面只有一行 22 高的字
  const button = make('button', 'frame', [0, 0, 140, 48], [label('button-text', [32, 13, 76, 22])], { flex: { flexDirection: 'column', justifyContent: 'center', alignItems: 'center', mainSizing: 'fixed', crossSizing: 'auto', padding: '0px 32px' } })
  // 一栏：纵向、定高 100，两块 40 高的内容加 20 的间距正好排满
  const block = (id: string, y: number) => make(id, 'frame', [0, y, 300, 40], [label(id + '-text', [0, y, 100, 22])])
  const column = make('column', 'frame', [0, 100, 300, 100], [block('first', 100), block('second', 160)], { flex: { flexDirection: 'column', mainSizing: 'fixed', crossSizing: 'fixed', gap: '20px' } })
  // 同样定高 100，但只放了一块：上下分开摆的写法要靠这段高度
  const spread = make('spread', 'frame', [0, 300, 300, 100], [block('top', 300), block('bottom', 360)], { flex: { flexDirection: 'column', justifyContent: 'space-between', mainSizing: 'fixed', crossSizing: 'fixed' } })
  const page = buildSkeleton(make('root', 'frame', [0, 0, 750, 600], [button, column, spread], { flex: { flexDirection: 'column' } }), { assets: new Map(), whole: new Map() })
  assert.equal(value(find(page, 'button')!, 'min-height'), '48px')
  assert.equal(value(find(page, 'column')!, 'min-height'), undefined); assert.equal(value(find(page, 'column')!, 'height'), undefined)
  assert.equal(value(find(page, 'spread')!, 'min-height'), '100px')
})

test('内边距比盒子还大：是实例改小后留下的旧数据，这个方向的内边距不写；随内容的方向照声明写', () => {
  // 定宽 200 的按钮，左右内边距各写着 143（组件原来是 362 宽）
  const button = make('button', 'frame', [0, 0, 200, 54], [label('button-text', [72, 14, 56, 24])], { flex: { flexDirection: 'column', justifyContent: 'center', alignItems: 'center', mainSizing: 'fixed', crossSizing: 'fixed', padding: '14px 143px' } })
  // 宽度随内容的胶囊：盒子是旧的（比内边距还小），内边距照写
  const pill = make('pill', 'frame', [0, 100, 60, 30], [label('pill-text', [40, 104, 56, 22])], { flex: { flexDirection: 'row', alignItems: 'center', mainSizing: 'auto', crossSizing: 'auto', padding: '4px 40px' } })
  const page = buildSkeleton(make('root', 'frame', [0, 0, 750, 400], [button, pill], { flex: { flexDirection: 'column' } }), { assets: new Map(), whole: new Map() })
  assert.equal(value(find(page, 'button')!, 'padding'), '14px 0px 14px 0px'); assert.equal(value(find(page, 'button')!, 'width'), '200px')
  assert.equal(value(find(page, 'pill')!, 'padding'), '4px 40px')
})

test('一行里几个填充项：内边距一样写 flex: 1；不一样时把各自的宽度写成起始宽度，分出来才和稿面一样宽', () => {
  const half = (id: string, x: number, padding: string | undefined) => make(id, 'frame', [x, 0, 720, 300], [label(id + '-text', [x + 80, 100, 200, 22])], { grow: true, flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed', ...(padding ? { padding } : {}) } })
  const row = (id: string, left: string | undefined, right: string | undefined) => make(id, 'frame', [0, 0, 1440, 300], [half(id + '-left', 0, left), half(id + '-right', 720, right)], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'fixed' } })
  const build = (node: Node) => buildSkeleton(make('root', 'frame', [0, 0, 1440, 600], [node, label('note', [0, 400, 100, 22])], { flex: { flexDirection: 'column' } }), { assets: new Map(), whole: new Map() })
  const uneven = build(row('uneven', '0px 80px', '0px 80px 0px 0px'))
  assert.equal(value(find(uneven, 'uneven-left')!, 'flex'), '1 1 720px'); assert.equal(value(find(uneven, 'uneven-right')!, 'flex'), '1 1 720px')
  assert.equal(value(find(uneven, 'uneven-left')!, 'width'), undefined)
  const even = build(row('even', '0px 80px', '0px 80px'))
  assert.equal(value(find(even, 'even-left')!, 'flex'), '1'); assert.equal(value(find(even, 'even-right')!, 'flex'), '1')
})

const canvasOf = (width: number, height: number): Image => { const data = new Uint8Array(width * height * 4).fill(255); return { width, height, data } }
const paint = (image: Image, box: CheckBox) => {
  for (let y = Math.round(box.y); y < Math.min(image.height, Math.round(box.y + box.height)); y += 1) for (let x = Math.round(box.x); x < Math.min(image.width, Math.round(box.x + box.width)); x += 1) { const at = (y * image.width + x) * 4; image.data[at] = image.data[at + 1] = image.data[at + 2] = 0 }
}
const element = (id: string, children: SkeletonElement[] = [], extra: Partial<SkeletonElement> = {}): SkeletonElement => ({ tag: 'div', id, name: id, decls: [], children, ...extra })

test('自检：盒子对不上、画面却一样的不报——文字盒子比字宽、实例里的旧坐标、整段跟着上面的内容往下错开；画面真不一样的照报', () => {
  const design = canvasOf(400, 400), actual = canvasOf(400, 400)
  const designBoxes = new Map<string, CheckBox>([['root', { x: 0, y: 0, width: 400, height: 400 }]]), drawn = new Map<string, CheckBox>([['root', { x: 0, y: 0, width: 400, height: 400 }]])
  // 画错的：稿面上是一块深色，骨架里什么都没画
  paint(design, { x: 0, y: 0, width: 100, height: 80 })
  designBoxes.set('wrong', { x: 0, y: 0, width: 100, height: 80 }); drawn.set('wrong', { x: 0, y: 0, width: 100, height: 80 })
  // 居中的一行字：稿面的文字盒子铺满整行，骨架里的元素只有字那么宽。两张图在同一个地方画着同样的字
  paint(design, { x: 150, y: 100, width: 100, height: 20 }); paint(actual, { x: 150, y: 100, width: 100, height: 20 })
  designBoxes.set('centred', { x: 0, y: 100, width: 400, height: 20 }); drawn.set('centred', { x: 150, y: 100, width: 100, height: 20 })
  // 实例里的旧坐标：设计数据说它在 x=200，画布上和骨架里它都在 x=100
  paint(design, { x: 100, y: 200, width: 100, height: 80 }); paint(actual, { x: 100, y: 200, width: 100, height: 80 })
  designBoxes.set('stale', { x: 200, y: 200, width: 100, height: 80 }); drawn.set('stale', { x: 100, y: 200, width: 100, height: 80 })
  // 整段往下错开 10px（上面的内容在回落字体下高了一点），里面又是一行铺满的居中文字
  paint(design, { x: 150, y: 320, width: 100, height: 20 }); paint(actual, { x: 150, y: 330, width: 100, height: 20 })
  designBoxes.set('section', { x: 0, y: 300, width: 400, height: 80 }); drawn.set('section', { x: 0, y: 310, width: 400, height: 80 })
  designBoxes.set('section-text', { x: 0, y: 320, width: 400, height: 20 }); drawn.set('section-text', { x: 150, y: 330, width: 100, height: 20 })
  // 只按各自的盒子裁，这三处都「差得很多」
  for (const id of ['centred', 'stale', 'section-text']) assert.ok(coarseMismatch(design, designBoxes.get(id)!, 1, actual, drawn.get(id)!).ratio >= CHECK_HIGH, id)
  const page = element('root', [element('wrong'), element('centred', [], { text: '活动规则' }), element('stale'), element('section', [element('section-text', [], { text: '版权所有' })])])
  const result = checkSkeleton(page, { design, designScale: 1, actual, drawn, designBoxes })
  assert.deepEqual(result.findings.map(finding => finding.nodeId), ['wrong'])
  assert.ok(result.findings[0]!.fixable); assert.ok(result.findings[0]!.ratio >= 0.9)
  // 盒子对不上、画面也确实不一样（稿面上是深色块，骨架把它画小了、而且什么都没画出来）：照报
  const blank = canvasOf(400, 400)
  const both = checkSkeleton(element('root', [element('stale')]), { design, designScale: 1, actual: blank, drawn: new Map([...drawn, ['stale', { x: 120, y: 200, width: 60, height: 80 }]]), designBoxes: new Map([...designBoxes, ['stale', { x: 100, y: 200, width: 100, height: 80 }]]) })
  assert.deepEqual(both.findings.map(finding => finding.nodeId), ['stale'])
})

test('推断出来的一行排出了容器（横向滑动的列表）：横向滚动，各项不收缩；排得下的一行不变', () => {
  const panel = (id: string, x: number, width: number) => make(id, 'frame', [x, 24, width, 307], [label(id + '-text', [x + 48, 150, 120, 22])])
  const section = (id: string, listWidth: number) => make(id, 'frame', [0, 0, 1440, 355], [panel(id + '-side', 0, 252), panel(id + '-list', 268, listWidth)])
  const build = (node: Node) => buildSkeleton(make('root', 'frame', [0, 0, 1440, 600], [node, label('note', [0, 400, 100, 22])], { flex: { flexDirection: 'column' } }), { assets: new Map(), whole: new Map() })
  const holder = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.children.some(child => child.id === id) ? page : page.children.map(child => holder(child, id)).find(Boolean)
  // 左栏 252 加一组 1324 宽的卡片，放在 1440 宽的容器里：排不下
  const wide = build(section('wide', 1324)), wideRow = holder(wide, 'wide-side')!
  assert.equal(value(wideRow, 'overflow-x'), 'auto')
  assert.equal(value(find(wide, 'wide-side')!, 'flex'), 'none'); assert.equal(value(find(wide, 'wide-list')!, 'flex'), 'none')
  // 排得下：不滚动，也不加 flex: none
  const fits = build(section('fits', 1000)), fitsRow = holder(fits, 'fits-side')!
  assert.equal(value(fitsRow, 'overflow-x'), undefined); assert.equal(value(find(fits, 'fits-side')!, 'flex'), undefined)
})
