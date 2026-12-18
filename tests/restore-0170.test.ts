/**
 * 0.17.0 的回归：真实稿还原里反复改不好的七处样式，都出在骨架的生成规则上。
 * 贴右、贴底的装饰写成「距左、距上」；缩放过的品牌标宽高对不上；页面边上的悬浮按钮排进了文档流；
 * 居中的大块写死宽度；铺满的背景写成像素；合成出来的背景图按旋转之后的外接矩形判成「伸出容器」。
 * 设计数据的形状取自真实返回，尺寸做了缩减。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { maskShape, type DesignTreeNode } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { edgeAnchor, inferLayout } from '../studios/design/src/layoutPlan.ts'
import { layoutOutline } from '../studios/design/src/layoutDocument.ts'
import { applyBackdrops, backdropGroups, inkBounds, settleBackdrop, type BackdropShot } from '../studios/design/src/skeletonBackdrop.ts'

type Node = DesignTreeNode
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const linked = (node: Node, parent?: string): Node => { if (parent) node.parent = parent; for (const child of node.children ?? []) linked(child, node.id); return node }
const text = (id: string, box: [number, number, number, number], content: string) => make(id, 'text', box, undefined, { text: content, runs: [{ text: content, family: 'PingFang SC', size: 14, lineHeight: '22' }], textMode: 'single-line' })
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const build = (root: Node, assets: [string, string][] = [], whole: [string, string][] = []) => buildSkeleton(linked(root), { assets: new Map(assets), whole: new Map(whole) })
const unit = (px: number) => Math.round(px * 10) / 10 + 'rpx'

type Decls = [string, string][]
const el = (id: string | undefined, decls: Decls, children: SkeletonElement[] = [], extra: Partial<SkeletonElement> = {}): SkeletonElement => ({ tag: 'div', ...(id ? { id } : {}), decls, children, ...extra })
const under = (id: string, src: string, more: Decls = []): SkeletonElement => ({ tag: 'img', id, graphic: true, decls: [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['z-index', '-1'], ['width', '100px'], ['height', '40px'], ...more], attrs: { src, alt: '' }, children: [] })

test('贴边判定：更靠右（下）、离那条边不远、自己不占大半的才按 right（bottom）写', () => {
  const frame = { x: 0, y: 0, width: 750, height: 1000 }
  // 贴右的悬浮按钮：右边只剩 4
  assert.deepEqual(edgeAnchor({ x: 640, y: 496, width: 106, height: 94 }, frame), { left: 640, top: 496, right: 4, bottom: 410, byRight: true, byBottom: false })
  // 伸出右边 42、贴着底的装饰：right 是负数，bottom 的 0.1 是坐标的小数尾巴，归 0
  const corner = edgeAnchor({ x: 534, y: 764.1, width: 258.1, height: 235.8 }, frame)
  assert.equal(corner.byRight, true); assert.equal(corner.byBottom, true); assert.ok(Math.abs(corner.right + 42.1) < 0.01); assert.equal(corner.bottom, 0)
  // 占了容器大半的不换：它不是贴边的小件
  assert.equal(edgeAnchor({ x: 200, y: 0, width: 540, height: 80 }, frame).byRight, false)
  // 离右边还有一大截的不换
  assert.equal(edgeAnchor({ x: 420, y: 0, width: 100, height: 80 }, frame).byRight, false)
  // 容器这个方向的尺寸信不过（给 0）：不换
  const loose = edgeAnchor({ x: 640, y: 900, width: 106, height: 94 }, { ...frame, width: 0, height: 0 })
  assert.equal(loose.byRight, false); assert.equal(loose.byBottom, false)
})

test('页面边上的小悬浮件钉在边上，不排进文档流；位置按它贴的那条边写', () => {
  // 750 宽的页面：通栏头图、右边贴着一个 106×94 的悬浮入口、下面是内容卡片。
  const page = () => make('root', 'frame', [0, 0, 750, 1400], [
    make('banner', 'shape', [0, 0, 750, 360], undefined, { fill: '#D81E06' }),
    make('entry', 'frame', [640, 420, 106, 94], [text('entry-label', [652, 480, 82, 22], '规则')], { fill: '#FFFFFF' }),
    make('panel', 'frame', [20, 560, 710, 400], [text('panel-title', [60, 600, 300, 22], '奖品')], { fill: '#FFF3E5' }),
    make('list', 'frame', [20, 992, 710, 360], [text('list-title', [60, 1030, 300, 22], '榜单')], { fill: '#FFF3E5' }),
  ])
  const hint = inferLayout(linked(page()))!
  assert.deepEqual(hint.pinned, ['entry'])
  assert.ok(!(hint.flow as string[]).includes('entry'))
  const entry = find(build(page()), 'entry')!
  assert.equal(value(entry, 'position'), 'absolute'); assert.equal(value(entry, 'right'), '4px'); assert.equal(value(entry, 'top'), '420px')
  assert.equal(value(entry, 'left'), undefined); assert.equal(value(entry, 'margin-left'), undefined)
  // 钉住的小件不占位：两张卡片之间只有稿面的 32，不因为中间隔着它多出一段间距。
  const root = build(page())
  assert.equal(value(root, 'gap'), '32px'); assert.equal(value(root, 'padding-top'), '560px')
  assert.deepEqual(root.children.map(child => child.id), ['banner', 'panel', 'list', 'entry'])
  // 布局方案的文字说明与骨架是同一组边
  assert.match(layoutOutline(linked(page())), /〔钉住·绝对定位 right 4 top 420〕 entry/)
  assert.match(skeletonVue(build(page()), unit), /class="absolute right-\[4rpx\] top-\[420rpx\][^"]*" data-design="entry"/)
})

test('两条边都不贴的小件、文字、和旁边内容同一侧对齐的小块仍留在文档流里', () => {
  // 标题下面跟着一个靠左的小标签：它和下面的内容同一条左边，是内容的一部分。
  const root = linked(make('root', 'frame', [0, 0, 750, 900], [
    make('banner', 'shape', [0, 0, 750, 300], undefined, { fill: '#D81E06' }),
    make('tag', 'frame', [0, 320, 120, 48], [text('tag-label', [16, 332, 80, 22], '热卖')], { fill: '#FFFFFF' }),
    make('body', 'frame', [0, 400, 600, 300], [text('body-title', [24, 430, 300, 22], '内容')], { fill: '#FFF3E5' }),
  ]))
  assert.ok(!(inferLayout(root)?.pinned ?? []).includes('tag'))
})

test('缩放过的图形实例：里面只有一张图时，这张图就是整个实例，按外框摆', () => {
  // 页脚的品牌标放大到 196×49，设计数据里它的子层还是组件原来的 127×31；导出的图形文件是按放大后的尺寸出的。
  const logo = () => make('root', 'frame', [0, 0, 750, 200], [
    make('logo', 'instance', [277, 26, 195.9, 49.4], [make('logo/shape', 'vector', [277, 26, 127, 31.3])]),
    text('copy', [200, 120, 350, 22], '版权所有'),
  ])
  const drawn = find(build(logo(), [['logo/shape', 'export/logo.svg']]), 'logo')!
  assert.equal(drawn.tag, 'img'); assert.equal(drawn.attrs?.src, '/export/logo.svg')
  assert.equal(value(drawn, 'width'), '195.9px'); assert.equal(value(drawn, 'height'), '49.4px')
  assert.equal(drawn.children.length, 0)
  // 没缩放的实例照旧：盒子就是组件原来的尺寸
  const plain = find(build(make('root', 'frame', [0, 0, 750, 200], [make('logo', 'instance', [277, 26, 127, 31.3], [make('logo/shape', 'vector', [277, 26, 127, 31.3])]), text('copy', [200, 120, 350, 22], '版权所有')]), [['logo/shape', 'export/logo.svg']]), 'logo')!
  assert.equal(value(plain, 'width'), '127px'); assert.equal(value(plain, 'height'), '31.3px')
})

test('缩放过的图形实例里不止一层：照组件原来的尺寸排、整体用 CSS 缩放，里面的元素不带节点 ID', () => {
  const icon = make('root', 'frame', [0, 0, 400, 200], [
    make('icon', 'instance', [40, 40, 64, 64], [make('icon/plate', 'shape', [40, 40, 32, 32], undefined, { fill: '#FFAA00' }), make('icon/dot', 'shape', [52, 52, 8, 8], undefined, { fill: '#FFFFFF' })]),
    text('copy', [140, 60, 200, 22], '说明'),
  ])
  const drawn = find(build(icon), 'icon')!
  assert.equal(value(drawn, 'width'), '64px'); assert.equal(value(drawn, 'height'), '64px')
  const inner = drawn.children[0]!
  assert.equal(inner.id, undefined); assert.equal(value(inner, 'width'), '32px'); assert.equal(value(inner, 'transform'), 'scale(2, 2)'); assert.equal(value(inner, 'transform-origin'), '0 0')
  // 里面量出来是缩放后的尺寸，设计数据里却是组件原来的盒子：不带 ID，比对不逐个去判它们
  assert.deepEqual(inner.children.map(child => child.id), [undefined, undefined])
  assert.equal(value(inner.children[1]!, 'left'), '12px')
})

test('拿图片当蒙版、或者转过角度的蒙版，CSS 裁不出来：当成路径，等节点整图', () => {
  assert.equal(maskShape(make('m', 'image', [0, 0, 100, 60], undefined, { mask: 'alpha' })), 'path')
  assert.equal(maskShape(make('m', 'shape', [0, 0, 100, 60], undefined, { mask: 'outline', rotate: 30.1 })), 'path')
  // 没转、或者正好转了 90° 的矩形蒙版照旧
  assert.equal(maskShape(make('m', 'shape', [0, 0, 100, 60], undefined, { mask: 'outline' })), 'rect')
  assert.equal(maskShape(make('m', 'shape', [0, 0, 60, 100], undefined, { mask: 'outline', rotate: 90 })), 'rect')
})

test('文档流里两边留白一样的大块：写左右外边距、不写死宽度；小块居中', () => {
  const root = make('root', 'frame', [0, 0, 750, 1200], [
    make('banner', 'shape', [0, 0, 750, 300], undefined, { fill: '#D81E06' }),
    make('panel', 'frame', [20, 340, 710, 300], [text('panel-title', [60, 380, 300, 22], '奖品')], { fill: '#FFF3E5' }),
    make('badge', 'frame', [275, 680, 200, 60], [text('badge-label', [315, 699, 120, 22], '立即参与')], { fill: '#FFFFFF' }),
    make('note', 'frame', [20, 780, 400, 200], [text('note-title', [40, 800, 300, 22], '说明')], { fill: '#FFF3E5' }),
  ])
  const page = build(root)
  const panel = find(page, 'panel')!
  assert.equal(value(panel, 'margin-left'), '20px'); assert.equal(value(panel, 'margin-right'), '20px'); assert.equal(value(panel, 'width'), undefined)
  const badge = find(page, 'badge')!
  assert.equal(value(badge, 'align-self'), 'center'); assert.equal(value(badge, 'width'), '200px'); assert.equal(value(badge, 'margin-left'), undefined)
  // 靠左的照旧：左外边距加自己的宽
  const note = find(page, 'note')!
  assert.equal(value(note, 'margin-left'), '20px'); assert.equal(value(note, 'width'), '400px')
})

test('合成图按实际画出来的像素裁边，贴着容器两边的补齐到容器的边', () => {
  // 4×3 的截图（2 倍），只有中间一个像素有颜色；阴影最外面那圈几乎看不见的像素不算
  const data = new Uint8Array(4 * 3 * 4)
  data[(1 * 4 + 2) * 4 + 3] = 255; data[(0 * 4 + 0) * 4 + 3] = 6
  assert.deepEqual(inkBounds({ width: 4, height: 3, data }, 2), { left: 1, top: 0, right: 2, bottom: 1 })
  assert.equal(inkBounds({ width: 4, height: 3, data: new Uint8Array(48) }, 2), undefined)
  const frame = { x: 0, y: 1450, width: 750, height: 493 }
  // 横向离两边各 20（不到宽度的 6%）：补齐成整宽；纵向下面还空着 50：照量到的写
  const panel = settleBackdrop({ left: 20, top: 1502, right: 730, bottom: 1893 }, frame, false, false)
  assert.deepEqual(panel, { x: 0, y: 1502, width: 750, height: 391, inside: true, spanX: true, spanY: false })
  // 伸出容器的：不在里面，照量到的范围
  const corner = settleBackdrop({ left: 600, top: 1900, right: 792, bottom: 1960 }, frame, false, false)
  assert.equal(corner.inside, false); assert.equal(corner.spanX, false); assert.equal(corner.x, 600); assert.equal(corner.width, 192)
  // 容器有圆角又不裁切：背景会被圆角裁掉一块，不能写成背景
  assert.equal(settleBackdrop({ left: 20, top: 1502, right: 730, bottom: 1893 }, frame, false, true).inside, false)
  assert.equal(settleBackdrop({ left: 20, top: 1502, right: 730, bottom: 1893 }, frame, true, true).inside, true)
})

test('合成图写回骨架：铺满的方向写 100%，贴右下的按那条边写，容器原有的背景图一起合成', () => {
  const shot = (key: string, more: Partial<BackdropShot>): BackdropShot => ({ key, path: '.mastergo/export/backdrop/' + key + '.png', left: 0, top: 52, width: 750, height: 391, inside: true, frameWidth: 750, frameHeight: 493, ...more })
  const section = (background?: string) => el('section', [['position', 'relative'], ['isolation', 'isolate'], ...(background ? [['background', background] as [string, string]] : [])], [under('ribbon', '/export/ribbon.png'), under('star', '/export/star.svg'), el('title', [], [], { tag: 'span', text: '标题' })])
  // 横向铺满：位置 0、宽 100%，不留只在稿面宽度下成立的像素数
  const spanned = applyBackdrops(section(), new Map([['ribbon', shot('ribbon', { spanX: true })]]))
  assert.equal(value(spanned.page, 'background'), 'url(/.mastergo/export/backdrop/ribbon.png) 0px 52px / 100% 391px no-repeat')
  assert.match(skeletonVue(spanned.page, unit), /\[background:url\(\/\.mastergo\/export\/backdrop\/ribbon\.png\)_0_52rpx_\/_100%_391rpx_no-repeat\]/)
  // 容器原有的背景全是图片：一起画进合成图，原来的那几层拿掉
  const backed = section('url(/export/a.svg) 0px 0px / 750px 100px no-repeat, url(/export/b.svg) 0px 100px / 750px 100px no-repeat')
  assert.equal(backdropGroups(backed)[0]!.background, true)
  assert.equal(value(applyBackdrops(backed, new Map([['ribbon', shot('ribbon', { spanX: true, spanY: true, top: 0, height: 493 })]])).page, 'background'), 'url(/.mastergo/export/backdrop/ribbon.png) 0px 0px / 100% 100% no-repeat')
  // 原有的背景里有底色：不并进去，合成图叠在它上面
  const tinted = section('#FFF3E5')
  assert.equal(backdropGroups(tinted)[0]!.background, undefined)
  assert.match(value(applyBackdrops(tinted, new Map([['ribbon', shot('ribbon', {})]])).page, 'background')!, /no-repeat, #FFF3E5$/)
  // 贴着右下角的小合成图：背景位置按右、下两条边写
  const keyed = applyBackdrops(section(), new Map([['ribbon', shot('ribbon', { left: 630, top: 400, width: 110, height: 90 })]]))
  assert.equal(value(keyed.page, 'background'), 'url(/.mastergo/export/backdrop/ribbon.png) right 10px bottom 3px / 110px 90px no-repeat')
  // 伸出容器的：留一张定位的图，同样按它贴的边写
  const outside = applyBackdrops(section(), new Map([['ribbon', shot('ribbon', { left: 630, top: 400, width: 162, height: 97, inside: false })]]))
  const image = outside.page.children[0]!
  assert.equal(image.tag, 'img'); assert.equal(value(image, 'right'), '-42px'); assert.equal(value(image, 'bottom'), '-4px'); assert.equal(value(image, 'left'), undefined)
})

test('只垫着一张图的容器：图在容器里面就直接写成背景，用的是图层自己的文件', () => {
  const cell = () => el('cell', [['position', 'relative'], ['isolation', 'isolate'], ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center']], [under('art', '/export/whole/art.png'), el('label', [], [], { tag: 'span', text: '奖品' })])
  const group = backdropGroups(cell())[0]!
  assert.equal(group.single, true); assert.deepEqual(group.nodes, ['art'])
  // 只带回量到的范围，没有合成文件
  const inside = applyBackdrops(cell(), new Map([['art', { key: 'art', left: 6, top: 0, width: 246, height: 117, inside: true, frameWidth: 258, frameHeight: 118 }]]))
  assert.equal(value(inside.page, 'background'), 'url(/export/whole/art.png) 6px 0px / 246px 117px no-repeat')
  assert.deepEqual(inside.page.children.map(child => child.id), ['label']); assert.equal(value(inside.page, 'position'), undefined)
  assert.deepEqual(inside.merged, [{ image: 'export/whole/art.png', nodes: ['art'] }])
  // 伸出容器的单张图保持原样：背景画不到盒子外面
  const outside = applyBackdrops(cell(), new Map([['art', { key: 'art', left: 6, top: -5, width: 246, height: 117, inside: false, frameWidth: 258, frameHeight: 118 }]]))
  assert.deepEqual(outside.page.children.map(child => child.id), ['art', 'label']); assert.deepEqual(outside.merged, [])
  // 带着透明度、混合模式的图不算「单张图」：写成背景会丢效果
  assert.deepEqual(backdropGroups(el('cell', [], [under('art', '/export/art.png', [['opacity', '0.5']]), el('label', [], [], { tag: 'span', text: '奖品' })])), [])
})
