/**
 * 0.14.0 的回归：六份真实设计稿的基准里共有的还原问题。
 * 页面根不裁切（比画板宽的图层把页面横向撑宽）、骨架不写字体、旋转的图层按外接矩形写宽高、
 * 「填充容器」的子项写死宽度、排不下的间距声明、接口省略的 1 像素尺寸与缺坐标的自动布局子项。
 * 设计数据的形状取自真实返回，尺寸做了缩减。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designTree, type DesignTreeNode, type RawDsl, type RawNode } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, declClass, fontStack, skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { flexOf } from '../studios/design/src/layoutDocument.ts'

type Node = DesignTreeNode
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const linked = (node: Node, parent?: string): Node => { if (parent) node.parent = parent; for (const child of node.children ?? []) linked(child, node.id); return node }
const text = (id: string, box: [number, number, number, number], content: string, family = 'PingFang SC', extra: Partial<Node> = {}) => make(id, 'text', box, undefined, { text: content, runs: [{ text: content, family, size: 14, lineHeight: '22' }], textMode: 'single-line', ...extra })
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const has = (element: SkeletonElement, property: string, value?: string) => element.decls.some(([name, current]) => name === property && (value === undefined || current === value))
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const build = (root: Node) => buildSkeleton(linked(root), { assets: new Map(), whole: new Map() })
const column = { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' }
const raw = (root: RawNode): RawDsl => ({ styles: {}, nodes: [root] })

test('页面根裁掉伸到画板外面的图层，不让页面横向滚动', () => {
  // 750 宽的页面里有一条 928 宽的光带：画板会裁掉它，页面根不裁就能左右拖动。
  const page = build(make('root', 'frame', [0, 0, 750, 400], [make('glow', 'image', [-89, 40, 928, 200]), text('title', [40, 60, 200, 22], '標題')]))
  assert.ok(has(page, 'overflow', 'hidden'))
  assert.match(skeletonVue(page, px => px + 'px'), /<main class="[^"]*overflow-hidden/)
})

test('字体：用得最多的写在页面根上，别的字体由文字自己写', () => {
  const page = build(make('root', 'frame', [0, 0, 400, 120], [
    text('a', [0, 0, 200, 22], '這是一段正文內容，用的是整頁最常見的字體'),
    text('b', [0, 30, 200, 22], '12,550', 'OPPOSans'),
    text('c', [0, 60, 200, 22], '另一段正文'),
  ], { flex: column }))
  assert.equal(value(page, 'font-family'), "'PingFang SC', 'Microsoft YaHei', sans-serif")
  assert.ok(!has(find(page, 'a')!, 'font-family'), '与页面根相同的字体靠继承')
  assert.equal(value(find(page, 'b')!, 'font-family'), "'OPPOSans', 'PingFang SC', 'Microsoft YaHei', sans-serif")
  assert.match(skeletonVue(page, px => px + 'px'), /\[font-family:'OPPOSans','PingFang_SC','Microsoft_YaHei',sans-serif\]/)
})

test('字体兜底：苹果系统字体跟系统字体关键字，繁体苹方跟繁体兜底，稿面字体始终在最前', () => {
  assert.equal(fontStack('San Francisco Text'), "'San Francisco Text', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif")
  assert.equal(fontStack('PingFang HK'), "'PingFang HK', 'PingFang TC', 'Microsoft JhengHei', sans-serif")
  assert.equal(fontStack('PingFang SC'), "'PingFang SC', 'Microsoft YaHei', sans-serif")
})

test('同一段文字里换了字体的那几个字单独写字体', () => {
  const mixed = make('t', 'text', [0, 0, 200, 22], undefined, { text: '共 30 件', textMode: 'single-line', runs: [{ text: '共 ', family: 'PingFang SC', size: 14 }, { text: '30', family: 'OPPOSans', size: 14 }, { text: ' 件', family: 'PingFang SC', size: 14 }] })
  const page = build(make('root', 'frame', [0, 0, 400, 22], [mixed], { flex: column }))
  const spans = find(page, 't')!.children
  assert.equal(spans.length, 3)
  assert.ok(has(spans[1]!, 'font-family') && !has(spans[0]!, 'font-family'))
})

test('旋转的图层按转之前的盒子定位与定尺寸：横着的光带不再写成竖的', () => {
  // 144×499 的图转 90°：外接矩形是 499×144（设计树的 box），元素要写 144×499 再旋转。
  const streak = make('streak', 'image', [72, 66, 499, 144], undefined, { rotate: 90, natural: { x: 249.5, y: -111.5, width: 144, height: 499 } })
  const page = build(make('root', 'frame', [0, 0, 750, 400], [streak, make('card', 'shape', [40, 48, 225, 134], undefined, { fill: '#fff' }), make('other', 'shape', [60, 60, 100, 100], undefined, { fill: '#000' })]))
  const element = find(page, 'streak')!
  assert.equal(value(element, 'width'), '144px')
  assert.equal(value(element, 'height'), '499px')
  assert.equal(value(element, 'left'), '249.5px')
  assert.equal(value(element, 'top'), '-111.5px')
  assert.equal(value(element, 'transform'), 'rotate(90deg)')
})

test('文档流里旋转的图形：用外边距补上外接矩形与元素的差，周围的内容照旧让位', () => {
  const badge = make('badge', 'shape', [50, 20, 20, 60], undefined, { fill: '#f00', rotate: 90, natural: { x: 30, y: 40, width: 60, height: 20 } })
  const page = build(make('root', 'frame', [0, 0, 300, 100], [make('icon', 'shape', [10, 30, 40, 40], undefined, { fill: '#00f' }), badge, text('label', [70, 39, 100, 22], '標籤')], { flex: { flexDirection: 'row', alignItems: 'center', mainSizing: 'fixed', crossSizing: 'fixed', padding: '0px 10px' } }))
  const element = find(page, 'badge')!
  assert.equal(value(element, 'width'), '60px')
  assert.equal(value(element, 'height'), '20px')
  assert.equal(value(element, 'margin-left'), '-20px')
  assert.equal(value(element, 'margin-top'), '20px')
  assert.match(skeletonVue(page, px => px + 'px'), /-ml-\[20px\] -mr-\[20px\] mt-\[20px\] mb-\[20px\]/)
})

test('转了 180° 的与正方形转 90° 的不用换算；竖排的文字带上旋转', () => {
  const flipped = make('flip', 'shape', [10, 10, 40, 20], undefined, { fill: '#000', rotate: 180, natural: { x: 10, y: 10, width: 40, height: 20 } })
  const side = text('side', [100, 10, 22, 80], '活動規則', 'PingFang SC', { rotate: 270, natural: { x: 71, y: 39, width: 80, height: 22 } })
  const page = build(make('root', 'frame', [0, 0, 300, 100], [flipped, side, make('cover', 'shape', [0, 0, 60, 60], undefined, { fill: '#eee' })]))
  assert.equal(value(find(page, 'flip')!, 'left'), '10px')
  assert.equal(value(find(page, 'side')!, 'transform'), 'rotate(270deg)')
})

test('「填充容器」的子项写 flex: 1 而不是写死宽度', () => {
  // 导航：左边的内容占满剩余空间，右边的按钮组随内容。左边写死 1363 宽的话，右边的字一变宽就被顶出去。
  const left = make('left', 'frame', [0, 0, 1363, 16], [text('l1', [0, 0, 60, 16], '首頁'), text('l2', [92, 0, 60, 16], '分類')], { grow: true, flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'auto', gap: '32px' } })
  const right = make('right', 'frame', [1363, 0, 77, 16], [text('r1', [1363, 0, 77, 16], '登入')], { flex: { flexDirection: 'row', mainSizing: 'auto', crossSizing: 'auto' } })
  const page = build(make('root', 'frame', [0, 0, 1440, 16], [make('bar', 'frame', [0, 0, 1440, 16], [left, right], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'auto' } })], { flex: column }))
  const element = find(page, 'left')!
  assert.ok(has(element, 'flex', '1') && has(element, 'min-width', '0'))
  assert.ok(!has(element, 'width'))
  assert.match(skeletonVue(page, px => px + 'px'), /flex-1 min-w-0/)
})

test('标着填充、盒子却没排满的子项照旧写宽度', () => {
  // 实例改过尺寸后没重新排：五张 220 宽的卡片标着填充，容器却是 1440 宽。照 flex: 1 写每张会变成 269。
  const cards = [0, 244, 488].map((x, order) => make('card' + order, 'frame', [x, 0, 220, 60], [text('t' + order, [x, 0, 100, 22], '商品')], { grow: true, flex: column }))
  const page = build(make('root', 'frame', [0, 0, 1440, 60], [make('row', 'frame', [0, 0, 1440, 60], cards, { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'auto', gap: '24px' } })], { flex: column }))
  assert.equal(value(find(page, 'card0')!, 'width'), '220px')
  assert.ok(!has(find(page, 'card0')!, 'flex', '1'))
})

test('声明的间距在定宽容器里排不下、子项实际等距排在里面：以实际间距为准', () => {
  // 两栏各 720 正好排满 1440，gap 却写着 48：照写不是换行就是把右栏挤窄。
  const halves = [make('a', 'frame', [0, 0, 720, 300], [text('ta', [80, 100, 200, 22], '左')]), make('b', 'frame', [720, 0, 720, 300], [text('tb', [800, 100, 200, 22], '右')])]
  const banner = linked(make('banner', 'instance', [0, 0, 1440, 300], halves, { flex: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', mainSizing: 'fixed', crossSizing: 'fixed', gap: '48px' } }))
  assert.equal(flexOf(banner).gap, undefined)
  // 等距但不是 0：改成实际的间距。
  const trio = [0, 248, 496].map((x, order) => make('c' + order, 'frame', [x, 0, 144, 200], [text('tc' + order, [x, 0, 60, 22], '卡')]))
  const strip = linked(make('strip', 'frame', [0, 0, 720, 200], trio, { flex: { flexDirection: 'row', justifyContent: 'space-between', mainSizing: 'fixed', crossSizing: 'fixed', gap: '120px', padding: '0px 80px 0px 0px' } }))
  assert.equal(flexOf(strip).gap, '104px')
})

test('排得下的间距、文字子项的间距不动', () => {
  const fits = linked(make('fits', 'frame', [0, 0, 400, 40], [make('x', 'shape', [0, 0, 100, 40]), make('y', 'shape', [116, 0, 100, 40])], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'fixed', gap: '16px' } }))
  assert.equal(flexOf(fits).gap, '16px')
  // 文字盒子的宽度随字体变，推不出可靠的间距。
  const words = linked(make('words', 'frame', [0, 0, 100, 22], [text('p', [0, 0, 60, 22], '12,550'), text('q', [63, 0, 37, 22], '日元')], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'auto', gap: '8px' } }))
  assert.equal(flexOf(words).gap, '8px')
})

test('设计数据：只缺一个的宽高按 1 像素，细线不再是 0 厚度', () => {
  const tree = designTree(raw({ id: 'root', type: 'FRAME', layoutStyle: { width: 346, height: 69, relativeX: 0, relativeY: 0 }, flexContainerInfo: { flexDirection: 'column', gap: '1px' }, children: [
    { id: 'l1', type: 'LAYER', layoutStyle: { width: 346, relativeX: 0, relativeY: 0 } },
    { id: 'l2', type: 'LAYER', layoutStyle: { width: 346, relativeX: 0, relativeY: 2 } },
    { id: 'none', type: 'GROUP', layoutStyle: { relativeX: 0, relativeY: 4 } },
  ] }))
  assert.equal(tree.nodes.get('l1')!.box.height, 1)
  assert.equal(tree.nodes.get('l2')!.box.y, 2)
  assert.deepEqual([tree.nodes.get('none')!.box.width, tree.nodes.get('none')!.box.height], [0, 0], '两个都缺的不猜')
})

test('设计数据：自动布局里没有坐标的子项排在前后两项之间', () => {
  // 搜索框里竖着的分隔线：实例转了 90°，接口没给坐标；按 0 算它会排到最前面。
  const tree = designTree(raw({ id: 'root', type: 'FRAME', layoutStyle: { width: 700, height: 22, relativeX: 0, relativeY: 0 }, flexContainerInfo: { flexDirection: 'row', alignItems: 'center', gap: '24px' }, children: [
    { id: 'a', type: 'FRAME', layoutStyle: { width: 300, height: 22, relativeX: 0, relativeY: 0 } },
    { id: 'line', type: 'INSTANCE', layoutStyle: { width: 14, rotate: 90, relativeX: null as unknown as number, relativeY: null as unknown as number }, children: [{ id: 'line/bar', type: 'LAYER', layoutStyle: { width: 14, relativeX: 0, relativeY: 0 } }] },
    { id: 'b', type: 'FRAME', layoutStyle: { width: 351, height: 22, relativeX: 349, relativeY: 0 } },
  ] }))
  const line = tree.nodes.get('line')!
  assert.deepEqual([line.box.width, line.box.height], [1, 14], '14×1 转 90° 之后是 1×14')
  assert.equal(line.box.x, 324, '排在 300 与 349 之间')
  assert.equal(line.box.y, 4, '跟着相邻项纵向居中')
  assert.equal(tree.nodes.get('line/bar')!.box.x - line.natural!.x, 0, '子节点跟着一起挪')
})

test('设计数据：记下填充容器与转之前的盒子', () => {
  const tree = designTree(raw({ id: 'root', type: 'FRAME', layoutStyle: { width: 600, height: 600, relativeX: 0, relativeY: 0 }, children: [
    { id: 'grow', type: 'FRAME', flexGrow: 1, layoutStyle: { width: 100, height: 20, relativeX: 0, relativeY: 0 } },
    { id: 'turn', type: 'LAYER', layoutStyle: { width: 144, height: 499, relativeX: 249.5, relativeY: 50, rotate: 90 } },
  ] }))
  assert.equal(tree.nodes.get('grow')!.grow, true)
  const turned = tree.nodes.get('turn')!
  assert.deepEqual(turned.natural, { x: 249.5, y: 50, width: 144, height: 499 })
  assert.deepEqual([turned.box.x, turned.box.y, turned.box.width, turned.box.height], [72, 227.5, 499, 144])
})

test('新写法的 Tailwind 类', () => {
  const unit = (px: number) => px + 'rpx'
  assert.equal(declClass(['min-width', '0'], unit), 'min-w-0')
  assert.equal(declClass(['margin-bottom', '-20px'], unit), '-mb-[20rpx]')
  assert.equal(declClass(['margin-right', '12px'], unit), 'mr-[12rpx]')
})

test('面板里内缩的底板单独成层，不写成容器的 background', () => {
  // 面板 702×399：边框图铺满，里面一块 672×312 的深色渐变底板。以前底板被当成背景，和边框图并存时渐变被整个丢掉，面板成了另一种颜色。
  const frame = make('frame', 'vector', [1, 32, 700, 366])
  const plate = make('plate', 'shape', [15, 72, 672, 312], undefined, { fill: 'linear-gradient(270deg, #1B1F8A 0%, #424893 50%, #1B1F8A 100%)', radius: '6px' })
  const root = linked(make('root', 'frame', [0, 0, 702, 399], [frame, plate, text('a', [40, 100, 200, 22], '樂力值'), text('b', [40, 140, 200, 22], '排名')]))
  const page = buildSkeleton(root, { assets: new Map([['frame', 'export/frame.svg']]), whole: new Map() })
  const element = find(page, 'plate')
  assert.ok(element, '底板是一个单独的元素')
  assert.ok(has(element!, 'position', 'absolute') && has(element!, 'z-index', '-1'))
  assert.equal(value(element!, 'border-radius'), '6px')
  assert.ok(!has(page, 'border-radius'), '底板的圆角不跑到容器上')
  assert.match(value(page, 'background')!, /^url\(\/export\/frame\.svg\)/)
})

test('铺满容器的渐变底色与背景图并存时两层都保留', () => {
  const fill = make('fill', 'shape', [0, 0, 300, 200], undefined, { fill: 'linear-gradient(180deg, #111 0%, #222 100%)' })
  const art = make('art', 'vector', [0, 0, 300, 200])
  const root = linked(make('root', 'frame', [0, 0, 300, 200], [fill, art, text('a', [20, 20, 100, 22], '標題'), text('b', [20, 60, 100, 22], '說明')]))
  const page = buildSkeleton(root, { assets: new Map([['art', 'export/art.svg']]), whole: new Map() })
  const background = value(page, 'background')!
  assert.match(background, /^url\(\/export\/art\.svg\)[^,]*, linear-gradient\(180deg, #111 0%, #222 100%\) 0px 0px \/ 100% 100% no-repeat$/)
  // 铺满容器的层写 100%：容器多大它多大，不留下只在稿面尺寸下成立的像素数。
  assert.ok(background.startsWith('url(/export/art.svg) 0px 0px / 100% 100% no-repeat'))
})

test('背景图层自己的旋转与不透明度不搬到容器上', () => {
  // 铺满的半透明、带旋转的色块：以前它的 transform 会写到容器上，容器里的内容跟着一起转。
  const tilted = make('tilted', 'shape', [0, 0, 300, 200], undefined, { fill: '#FFF3E5', rotate: 180, opacity: 0.5, natural: { x: 0, y: 0, width: 300, height: 200 } })
  const root = linked(make('root', 'frame', [0, 0, 300, 200], [tilted, text('a', [20, 20, 100, 22], '標題'), text('b', [20, 60, 100, 22], '說明')]))
  const page = build(root)
  assert.ok(!has(page, 'transform') && !has(page, 'opacity'))
  assert.ok(find(page, 'tilted'), '改成单独的一层')
})

test('缩放过的实例没有整图时把内容裁在外框里', () => {
  // 外框 100×60，里面的内容还是原始大小（伸出去好几倍）：没有整图时不能让它盖住旁边的内容。
  const scaled = make('coupon', 'instance', [0, 0, 100, 60], [make('face', 'shape', [0, 0, 400, 240], undefined, { fill: '#fff' }), text('amount', [40, 40, 300, 120], '30,000')])
  const page = build(make('root', 'frame', [0, 0, 400, 200], [scaled, text('note', [0, 80, 200, 22], '說明')], { flex: column }))
  assert.ok(has(find(page, 'coupon')!, 'overflow', 'hidden'))
})

test('带旋转的位图：没转过的原图由 CSS 来转，导出时转好的按外接矩形摆', async () => {
  const { turnedBitmaps } = await import('../studios/design/src/reader.ts')
  const streak = make('streak', 'image', [72, 66, 499, 144], undefined, { rotate: 90, blend: 'overlay', natural: { x: 249.5, y: -111.5, width: 144, height: 499 } })
  const nodes = new Map([['streak', streak]])
  // 文件 178×52 对得上转之后的外接矩形：已经转好。
  assert.ok(turnedBitmaps([{ usedBy: 'streak', kind: 'image', width: 178, height: 52 }], nodes, false).has('streak'))
  // 文件 144×499 对得上转之前的盒子：原图。
  assert.ok(!turnedBitmaps([{ usedBy: 'streak', kind: 'image', width: 144, height: 499 }], nodes, false).has('streak'))
  // 转了 180° 两头都对得上：画布导出的按已转好，直接读设计数据的按原图。
  const flipped = make('flip', 'image', [0, 0, 348, 196], undefined, { rotate: 180, natural: { x: 0, y: 0, width: 348, height: 196 } })
  assert.ok(turnedBitmaps([{ usedBy: 'flip', kind: 'image', width: 696, height: 392 }], new Map([['flip', flipped]]), false).has('flip'))
  assert.ok(!turnedBitmaps([{ usedBy: 'flip', kind: 'image', width: 696, height: 392 }], new Map([['flip', flipped]]), true).has('flip'))

  const root = () => linked(make('root', 'frame', [0, 0, 750, 400], [{ ...streak }, make('card', 'shape', [40, 48, 225, 134], undefined, { fill: '#fff' }), make('other', 'shape', [60, 60, 100, 100], undefined, { fill: '#000' })]))
  const original = find(buildSkeleton(root(), { assets: new Map([['streak', 'export/streak.png']]), whole: new Map() }), 'streak')!
  assert.equal(value(original, 'width'), '144px')
  assert.equal(value(original, 'transform'), 'rotate(90deg)')
  assert.equal(value(original, 'mix-blend-mode'), 'overlay', '混合模式不在文件里，要写')
  const baked = find(buildSkeleton(root(), { assets: new Map([['streak', 'export/streak.png']]), whole: new Map(), flattened: new Set(['streak']) }), 'streak')!
  assert.equal(value(baked, 'width'), '499px')
  assert.ok(!has(baked, 'transform'))
})
