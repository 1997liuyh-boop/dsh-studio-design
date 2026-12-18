/**
 * 0.13.2 的回归：不围着单张稿调，这里的每一条都是在六份真实设计稿的基准里反复出现的情形。
 * 设计数据的形状（实例里没重新排过的旧盒子、骑在容器边上的箭头、垫底的底纹、省略号文字）取自真实返回，尺寸做了缩减。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesignTreeNode } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { compareNode, type MeasuredNode } from '../studios/design/src/compare.ts'
import { wholeBleed } from '../studios/design/src/reader.ts'
import { assetTarget, placeSkeletonAssets } from '../studios/design/src/skeletonAssets.ts'
import { newestSource } from '../studios/design/src/preview.ts'
import type { NodeSpec } from '../studios/design/src/spec.ts'

type Node = DesignTreeNode
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
/** 给子节点补上 parent：骨架靠它找父容器。 */
const linked = (node: Node, parent?: string): Node => { if (parent) node.parent = parent; for (const child of node.children ?? []) linked(child, node.id); return node }
const text = (id: string, box: [number, number, number, number], content: string, extra: Partial<Node> = {}) => make(id, 'text', box, undefined, { text: content, runs: [{ text: content, size: 14, lineHeight: '22' }], ...extra })
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const has = (element: SkeletonElement, property: string, value?: string) => element.decls.some(([name, current]) => name === property && (value === undefined || current === value))
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const build = (root: Node) => buildSkeleton(linked(root), { assets: new Map(), whole: new Map() })

async function temporaryRoot(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'generalize-0132-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('实例里没重新排过的旧盒子：不照它推内边距、不照它写宽度', () => {
  // 卡片 220×142，内容正好是 图 80 + 间距 16 + 文字 46；但子项的盒子还是组件原来的：图在 24 之下、文字块宽 318 高 64。
  const card = make('card', 'instance', [0, 0, 220, 142], [
    make('pic', 'vector', [70, 24, 80, 80]),
    make('copy', 'frame', [0, 120, 318, 64], [
      text('title', [30, 120, 160, 24], '選擇站點搜尋心儀商品', { textAlign: 'center', textMode: 'single-line' }),
      text('note', [8, 148, 204, 18], '尋找喜愛的商品', { textAlign: 'center', textMode: 'auto-height' }),
    ], { flex: { flexDirection: 'column', alignItems: 'center', mainSizing: 'auto', crossSizing: 'fixed', gap: '4px' } }),
  ], { flex: { flexDirection: 'column', alignItems: 'center', mainSizing: 'auto', crossSizing: 'fixed', gap: '16px' } })
  const page = build(make('root', 'frame', [0, 0, 220, 142], [card], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' } }))
  const shell = find(page, 'card')!, copy = find(page, 'copy')!
  assert.ok(!has(shell, 'padding'), '子项排出了随内容的容器：它们的位置是旧的，不推成内边距')
  assert.ok(!has(copy, 'padding'), '伸出父容器的子项自己的高度也是旧的')
  assert.ok(!has(copy, 'width'), '比父容器还宽、内容却都在父容器里：不写 318 这个旧宽度')
  assert.ok(has(copy, 'align-self', 'stretch'), '居中对齐的父容器里要自己声明撑满')
})

test('盒子对得上的自动布局照旧：没写 padding 时按子项位置补内边距', () => {
  const box = make('box', 'frame', [0, 0, 200, 100], [text('a', [20, 20, 160, 22], '标题'), text('b', [20, 58, 160, 22], '说明')], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed', gap: '16px' } })
  const page = build(make('root', 'frame', [0, 0, 200, 100], [box], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' } }))
  assert.equal(value(find(page, 'box')!, 'padding'), '20px 0px 20px 0px')
})

test('横向定宽的容器：末尾没排满的空白不写成内边距', () => {
  const price = make('price', 'frame', [0, 0, 220, 30], [text('n', [0, 0, 63, 30], '12,550', { textMode: 'single-line' }), text('u', [67, 0, 24, 30], '日元', { textMode: 'single-line' })], { flex: { flexDirection: 'row', alignItems: 'center', mainSizing: 'fixed', crossSizing: 'auto', gap: '4px' } })
  const page = build(make('root', 'frame', [0, 0, 220, 30], [price], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' } }))
  assert.ok(!has(find(page, 'price')!, 'padding'), '以前会写 padding: 0 129px 0 0')
})

test('骑在容器边上的箭头不进排布；比容器大一圈的底纹垫在内容下面', () => {
  // 轮播：一行内容，左右两个箭头各有一半在容器外面、起点还在容器上边之外
  const row = make('row', 'frame', [20, 40, 400, 100], [text('t', [20, 40, 400, 22], '商品')], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'auto' } })
  const carousel = make('carousel', 'frame', [20, 40, 400, 100], [row, make('next', 'vector', [400, 20, 40, 40]), make('prev', 'vector', [0, 20, 40, 40])], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed', gap: '32px' } })
  // 卡片：底纹从容器外面把它整个盖住
  const panel = make('panel', 'frame', [24, 224, 392, 60], [make('shade', 'vector', [0, 200, 440, 108]), text('p', [24, 224, 392, 22], '優惠券'), text('q', [24, 262, 392, 22], '說明')], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed', gap: '16px' } })
  const page = build(make('root', 'frame', [0, 0, 440, 320], [carousel, panel]))
  const shell = find(page, 'carousel')!
  for (const id of ['next', 'prev']) assert.ok(has(find(page, id)!, 'position', 'absolute'), id + ' 是悬浮件')
  assert.ok(has(shell, 'position', 'relative') && !has(shell, 'padding'), '箭头不参与内边距的推断')
  const shade = find(page, 'shade')!
  assert.ok(has(shade, 'position', 'absolute') && has(shade, 'z-index', '-1'), '底纹垫在下面')
  assert.ok(has(find(page, 'panel')!, 'isolation', 'isolate'), '容器自成一层，底纹不会钻到页面背景后面')
  assert.ok(!has(find(page, 'p')!, 'position'), '文字照常排')
})

test('横向自动布局里比所在行还高的卡片（实例的旧盒子）不写高度', () => {
  const card = (id: string, x: number) => make(id, 'instance', [x, 0, 100, 150], [make(id + '-body', 'frame', [x, 0, 100, 100], [make(id + '-pic', 'vector', [x, 0, 100, 70]), text(id + '-t', [x, 78, 100, 22], '商品')], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed', gap: '8px' } })])
  const row = make('row', 'frame', [0, 0, 220, 100], [card('a', 0), card('b', 120)], { flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'auto', gap: '20px' } })
  const page = build(make('root', 'frame', [0, 0, 220, 100], [row], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' } }))
  assert.ok(!has(find(page, 'a')!, 'height'), '150 是组件原来的高度，这一行只有 100')
})

test('省略号文字：单行截断，多行按行数截断，行高以盒子为准', () => {
  const column = make('col', 'frame', [0, 0, 220, 100], [
    text('one', [0, 0, 220, 20], 'ちいかわ　ラメアクリルキーホルダー(古本屋)', { textMode: 'ellipsis' }),
    text('two', [0, 24, 220, 44], '很长很长的两行标题很长很长的两行标题很长很长的两行标题', { textMode: 'ellipsis' }),
  ], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed', gap: '4px' } })
  const page = build(make('root', 'frame', [0, 0, 220, 100], [column], { flex: { flexDirection: 'column', mainSizing: 'auto', crossSizing: 'fixed' } }))
  const one = find(page, 'one')!, two = find(page, 'two')!
  assert.ok(has(one, 'overflow', 'hidden') && has(one, 'text-overflow', 'ellipsis') && has(one, 'white-space', 'nowrap'))
  assert.equal(value(one, 'line-height'), '20px', '稿面标的行高 22 与一行高的盒子 20 对不上，以盒子为准')
  assert.ok(has(two, '-webkit-line-clamp', '2') && has(two, 'overflow', 'hidden') && !has(two, 'white-space', 'nowrap'))
  assert.match(skeletonVue(page, px => px + 'px'), /overflow-hidden text-ellipsis whitespace-nowrap/)
})

test('整图比节点盒子大一圈（光晕、投影）：算出盒子在图里的位置，骨架按盒子占位、图片外溢', () => {
  // 盒子 20×10，2 倍图 60×40：实心部分在 (10,10) 起 40×20，四周是半透明的光晕
  const image = { width: 60, height: 40, data: new Uint8Array(60 * 40 * 4) }
  for (let y = 0; y < 40; y += 1) for (let x = 0; x < 60; x += 1) image.data[(y * 60 + x) * 4 + 3] = x >= 10 && x < 50 && y >= 10 && y < 30 ? 255 : 40
  assert.deepEqual(wholeBleed(image, 20, 10), { left: 5, top: 5, right: 5, bottom: 5 })
  assert.equal(wholeBleed({ width: 40, height: 20, data: new Uint8Array(40 * 20 * 4).fill(255) }, 20, 10), undefined, '图和盒子一样大：没有外溢')
  const title = make('title', 'frame', [10, 10, 20, 10], [text('t', [10, 10, 20, 10], '標題')])
  const page = buildSkeleton(linked(make('root', 'frame', [0, 0, 40, 60], [title, text('body', [10, 30, 20, 22], '正文')])), { assets: new Map(), whole: new Map([['title', 'whole/title.png']]), bleed: new Map([['title', { left: 5, top: 5, right: 5, bottom: 5 }]]) })
  const shell = find(page, 'title')!
  assert.equal(value(shell, 'width'), '20px'); assert.equal(value(shell, 'height'), '10px')
  const picture = shell.children[0]!
  assert.equal(picture.tag, 'img'); assert.equal(value(picture, 'left'), '-5px'); assert.equal(value(picture, 'width'), '30px'); assert.equal(value(picture, 'height'), '20px')
})

test('比对：没变形的放大只提示分辨率不够，变形了才算拉伸；量的是图片自己而不是容器', () => {
  const root: MeasuredNode = { rect: { x: 0, y: 0, width: 750, height: 400 } }
  const spec: NodeSpec = { id: '1:2', name: '奖杯', tag: 'div', width: 300, height: 200 }
  const image = (width: number, height: number, own?: { width: number; height: number }): MeasuredNode => ({ rect: { x: 0, y: 0, width, height }, image: { src: 'http://127.0.0.1/a.png', naturalWidth: 150, naturalHeight: 100, objectFit: 'fill', ...own } })
  const fields = (node: MeasuredNode) => compareNode('1:1', spec, node, root, undefined, undefined).filter(item => item.field === 'stretch' || item.field === 'low-res').map(item => item.field + ':' + item.level)
  assert.deepEqual(fields(image(300, 200)), ['low-res:hint'], '等比放大到稿面尺寸：素材就这么大，不拦页面')
  assert.deepEqual(fields(image(300, 100)), ['stretch:fail'], '宽高比变了：页面写错')
  assert.deepEqual(fields(image(300, 200, { width: 150, height: 100 })), [], '节点是容器，里面的图按原尺寸画：不算放大')
})

test('比对：样式里写了稿面字体但本机没装，文字宽度差与连带的小幅横向偏移只作提示', () => {
  const root: MeasuredNode = { rect: { x: 0, y: 0, width: 750, height: 400 } }
  const styles = { fontSize: '26px', lineHeight: '34px', fontWeight: '400', fontFamily: 'OPPOSans, sans-serif', color: 'rgb(255, 255, 255)', backgroundColor: 'rgba(0, 0, 0, 0)', radius: ['0px', '0px', '0px', '0px'] as [string, string, string, string], borderWidth: '0px', borderStyle: 'none', borderColor: 'rgb(0, 0, 0)' }
  const label: NodeSpec = { id: '1:2', name: '队伍名', tag: 'span', text: 'U***19', textual: true, width: 84, height: 34, fontSize: 26, lineHeight: 34, fontWeight: 400, fontFamily: 'OPPOSans', color: '#FFFFFF' }
  const measured = (extra: Partial<MeasuredNode>): MeasuredNode => ({ rect: { x: 40, y: 20, width: 97, height: 34 }, text: 'U***19', styles, ...extra } as MeasuredNode)
  const levels = (found: ReturnType<typeof compareNode>) => found.filter(item => item.field === 'width' || item.field === 'x').map(item => item.field + ':' + item.level)
  assert.deepEqual(levels(compareNode('1:1', label, measured({}), root, undefined, undefined)), ['width:fail'], '字体可用时宽度差是页面的问题')
  assert.deepEqual(levels(compareNode('1:1', label, measured({ fontMissing: true }), root, undefined, undefined)), ['width:hint'])
  // 被这段文字挤开的同级：小幅偏移是提示，差得多就不是字体的事了
  const sibling: NodeSpec = { id: '1:3', name: '图标', tag: 'div', width: 24, height: 24 }
  const moved = (x: number): MeasuredNode => ({ rect: { x, y: 20, width: 24, height: 24 }, styles } as MeasuredNode)
  // 横向位置对的是设计稿渲染出来的盒子
  const drawn: MeasuredNode = { rect: { x: 132, y: 20, width: 24, height: 24 } }
  assert.deepEqual(levels(compareNode('1:1', sibling, moved(145), root, drawn, root, { fontShifted: true })), ['x:hint'])
  assert.deepEqual(levels(compareNode('1:1', sibling, moved(232), root, drawn, root, { fontShifted: true })), ['x:fail'])
  assert.deepEqual(levels(compareNode('1:1', sibling, moved(145), root, drawn, root)), ['x:fail'])
})

test('确认方案后切图由工作室放进项目：目录名去掉中文、文件名不动，骨架里的地址改好，重复调用不出错', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, '.mastergo/export/03-头图-227-3307/asset/icons'), { recursive: true })
  await mkdir(join(root, '.mastergo/export/whole'), { recursive: true })
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/03-头图-227-3307/asset/icons/svg_1.svg'), '<svg/>')
  await writeFile(join(root, '.mastergo/export/03-头图-227-3307/asset/纯徽章-拷贝.jpg'), 'jpg')
  await writeFile(join(root, '.mastergo/export/whole/227-3545.png'), 'png')
  const skeleton = 'docs/design/layout-skeleton.vue'
  await writeFile(join(root, skeleton), '<template>\n  <div class="bg-[url(/.mastergo/export/03-头图-227-3307/asset/纯徽章-拷贝.jpg)_0_0_/_750rpx_639rpx_no-repeat] flex">\n    <img src="/.mastergo/export/03-头图-227-3307/asset/icons/svg_1.svg">\n    <img src="/.mastergo/export/whole/227-3545.png">\n    <img src="/.mastergo/export/whole/missing.png">\n  </div>\n</template>\n')
  assert.equal(assetTarget('03-头图-227-3307/asset/纯徽章-拷贝.jpg'), '03-227-3307/asset/纯徽章-拷贝.jpg')
  const placed = await placeSkeletonAssets(root, 'web', '227:3303', skeleton)
  assert.deepEqual(placed, { dir: 'public/design/227-3303', base: '/design/227-3303', files: 3, missing: ['.mastergo/export/whole/missing.png'] })
  const written = await readFile(join(root, skeleton), 'utf8')
  assert.match(written, /bg-\[url\(\/design\/227-3303\/03-227-3307\/asset\/纯徽章-拷贝\.jpg\)_0_0/)
  assert.match(written, /src="\/design\/227-3303\/whole\/227-3545\.png"/)
  assert.match(written, /src="\/\.mastergo\/export\/whole\/missing\.png"/, '导出目录里没有的文件保持原样，由返回的 missing 点出来')
  assert.equal(await readFile(join(root, 'public/design/227-3303/03-227-3307/asset/icons/svg_1.svg'), 'utf8'), '<svg/>')
  // uni-app 项目放进 static
  await writeFile(join(root, skeleton), '<template><img src="/.mastergo/export/whole/227-3545.png"></template>')
  assert.deepEqual(await placeSkeletonAssets(root, 'uniapp', '227:3303', skeleton), { dir: 'static/design/227-3303', base: '/static/design/227-3303', files: 1, missing: [] })
  assert.deepEqual(await placeSkeletonAssets(root, 'uniapp', '227:3303', skeleton), { dir: 'static/design/227-3303', base: '/static/design/227-3303', files: 1, missing: [] }, '已经放好的再调一次：原样返回')
})

test('预览用的构建产物是否过期：只看项目源码，不看依赖、构建目录与设计数据', async t => {
  const root = await temporaryRoot(t)
  for (const dir of ['app/pages', 'node_modules/x', '.nuxt', 'docs/design', '.mastergo/export']) await mkdir(join(root, dir), { recursive: true })
  assert.equal(await newestSource(root), 0, '没有源码文件')
  await writeFile(join(root, 'app/pages/index.vue'), '<template />')
  const first = await newestSource(root)
  assert.ok(first > 0)
  await new Promise(resolve => setTimeout(resolve, 30))
  for (const file of ['node_modules/x/index.js', '.nuxt/app.js', 'docs/design/journal.md', '.mastergo/export/a.html']) await writeFile(join(root, file), 'x')
  assert.equal(await newestSource(root), first, '这些目录变了不需要重新构建')
})
