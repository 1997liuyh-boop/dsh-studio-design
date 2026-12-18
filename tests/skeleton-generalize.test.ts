/**
 * 页面骨架在第二份真实设计稿（组队冲榜，126:06078）上暴露的问题的回归：
 * 设计数据的形状（类型名、蒙版、描边、字体样式）取自那次真实返回，尺寸与文字做了缩减。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designTree, parseDsl, type DesignTreeNode } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, skeletonHtml, skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'

const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const has = (element: SkeletonElement, property: string, value?: string) => element.decls.some(([name, current]) => name === property && (value === undefined || current === value))
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const node = (root: DesignTreeNode, id: string): DesignTreeNode | undefined => root.id === id ? root : (root.children ?? []).map(child => node(child, id)).find(Boolean)
const font = (size: number, lineHeight: string) => ({ value: { family: 'PingFang SC', size, style: '{"fontStyle":"中粗体","opsz":"auto"}', decoration: 'none', case: 'none', lineHeight, letterSpacing: 'auto', weight: '600' } })
const box = (width: number, height: number, x: number, y: number) => ({ width, height, relativeX: x, relativeY: y })

const dsl = {
  styles: {
    'paint_w': { value: ['#FFFFFF'] }, 'paint_b': { value: ['#1B50A4'] }, 'paint_g': { value: ['#65A9CB'] },
    'font_ok': font(24, '46'), 'font_huge': font(22, '185.775390625'), 'font_neg': font(20, '-1'), 'font_body': font(28, '40'),
  },
  nodes: [{
    type: 'FRAME', id: '1:1', name: '已在队伍（队长视角）', layoutStyle: box(750, 900, 0, 0), fill: 'paint_b',
    children: [
      // 状态栏的时间：组里只有一个蒙版图层，没有被它裁的内容
      { type: 'FRAME', id: '1:2', name: 'Time Style', layoutStyle: box(108, 34, 20, 10), children: [{ type: 'LAYER', id: '1:3', name: 'Clip', layoutStyle: box(108, 34, 0, 0), mask: 'outline', fill: 'paint_w' }] },
      // 竖排的「規則」：单行模式的文字里带换行，字体样式里的行高和盒子对不上
      { type: 'TEXT', id: '1:4', name: '输入文本', layoutStyle: box(24, 68, 700, 120), fill: 'paint_w', text: [{ text: '規\n則', font: 'font_ok' }], textAlign: 'left', textMode: 'single-line' },
      // 设计数据里的行高是坏的：比字号大好几倍、或者是 -1
      { type: 'TEXT', id: '1:5', name: '队伍名', layoutStyle: box(120, 29, 40, 200), fill: 'paint_w', text: [{ text: '隊伍 #122', font: 'font_huge' }], textAlign: 'left', textMode: 'single-line' },
      { type: 'TEXT', id: '1:6', name: '乐力值', layoutStyle: box(90, 26, 40, 240), fill: 'paint_w', text: [{ text: '589,100', font: 'font_neg' }], textAlign: 'left', textMode: 'single-line' },
      // 圆头像：椭圆蒙版带一圈向内的描边，裁着里面的图片
      { type: 'GROUP', id: '1:7', name: '頭像', layoutStyle: box(136, 136, 40, 300), children: [
        { type: 'SVG_ELLIPSE', id: '1:8', name: '椭圆 12', layoutStyle: box(136, 136, 0, 0), mask: 'outline', maskVisible: true, fill: 'paint_g', strokeColor: 'paint_w', strokeType: 'solid', strokeAlign: 'inside', strokeWidth: '4px' },
        { type: 'LAYER', id: '1:9', name: '头像图', layoutStyle: box(160, 160, -12, -12), fill: 'paint_g' },
      ] },
      // 宽度为 0 的分隔线：导出的图形文件画不出来
      { type: 'PATH', id: '1:10', name: '路径 1448', layoutStyle: box(0, 17, 400, 300), path: [{ fill: 'paint_w', data: 'M0.5,0L0.5,17L-0.5,17L-0.5,0Z' }] },
      // 正圆色块
      { type: 'SVG_ELLIPSE', id: '1:11', name: '圆形 735', layoutStyle: box(48, 48, 500, 300), fill: 'paint_g' },
      // 居中的纵向自动布局里有一个铺满宽度的子项
      { type: 'FRAME', id: '1:12', name: '榜单', layoutStyle: box(690, 200, 30, 500), flexContainerInfo: { flexDirection: 'column', alignItems: 'center', gap: '16px' }, children: [
        { type: 'TEXT', id: '1:13', name: '标题', layoutStyle: box(112, 40, 289, 0), fill: 'paint_w', text: [{ text: '排行榜', font: 'font_body' }], textAlign: 'center', textMode: 'single-line' },
        { type: 'FRAME', id: '1:14', name: '行', layoutStyle: box(690, 100, 0, 56), fill: 'paint_g', borderRadius: '8px', children: [{ type: 'TEXT', id: '1:15', name: '名次', layoutStyle: box(28, 40, 30, 30), fill: 'paint_w', text: [{ text: '4', font: 'font_body' }], textAlign: 'left', textMode: 'single-line' }] },
      ] },
    ],
  }],
}
const tree = () => designTree(parseDsl(JSON.stringify(dsl))!)

test('设计树：坏行高在源头丢掉，椭圆与单条路径的颜色带进节点', () => {
  const { root } = tree()
  // 185.78 的行高配 22 号字、盒子只有 29 高：不是设计师写的值；-1 也不是
  assert.equal(node(root, '1:5')!.runs![0]!.lineHeight, undefined)
  assert.equal(node(root, '1:6')!.runs![0]!.lineHeight, undefined)
  // 正常的行高照旧保留
  assert.match(String(node(root, '1:13')!.runs![0]!.lineHeight), /^40/)
  assert.equal(node(root, '1:11')!.ellipse, true)
  assert.equal(node(root, '1:10')!.ink, '#FFFFFF')
})

test('页面骨架：只有蒙版的组不画底色，椭圆蒙版是圆的并把描边压在内容上面', () => {
  const page = buildSkeleton(tree().root, { assets: new Map(), whole: new Map() })
  // 「19:40」那一格：组里只有蒙版，画成白底会把时间盖住
  const time = find(page, '1:2')
  assert.ok(!time || (!has(time, 'background') && !has(time, 'overflow', 'hidden')))
  assert.doesNotMatch(skeletonHtml(page), /data-design="1:3"/)
  // 圆头像：裁切、50% 圆角，描边写成向内偏移的 outline（内阴影会被图片挡住）
  const make = (id: string, kind: DesignTreeNode['kind'], area: [number, number, number, number], extra: Partial<DesignTreeNode> = {}): DesignTreeNode => ({ id, name: id, kind, box: { x: area[0], y: area[1], width: area[2], height: area[3] }, ...extra })
  const group = make('avatar', 'group', [40, 40, 136, 136], { children: [make('ring', 'shape', [40, 40, 136, 136], { mask: 'outline', ellipse: true, fill: '#65A9CB', stroke: { color: '#FFFFFF', width: 4, align: 'inside' } as DesignTreeNode['stroke'] }), make('photo', 'image', [28, 28, 160, 160])] })
  const masked = buildSkeleton(make('root', 'frame', [0, 0, 750, 400], { children: [group, make('name', 'text', [40, 200, 100, 30], { text: '隊長', runs: [{ text: '隊長', size: 24 }] })] }), { assets: new Map([['photo', 'photo.png']]), whole: new Map() })
  const avatar = find(masked, 'avatar')!
  assert.ok(has(avatar, 'overflow', 'hidden')); assert.ok(has(avatar, 'border-radius', '50%'))
  assert.equal(value(avatar, 'outline'), '4px solid #FFFFFF'); assert.equal(value(avatar, 'outline-offset'), '-4px')
  // 蒙版自己不再另画一层
  assert.equal(find(masked, 'ring'), undefined); assert.equal(find(masked, 'photo')!.tag, 'img')
  // 正圆色块
  assert.ok(has(find(page, '1:11')!, 'border-radius', '50%'))
})

test('页面骨架：带换行的单行文字保留换行并按盒子算行高；画不出来的细线改画色条', () => {
  const page = buildSkeleton(tree().root, { assets: new Map(), whole: new Map() })
  const rule = find(page, '1:4')!
  assert.equal(rule.text, '規\n則'); assert.ok(has(rule, 'white-space', 'pre-line'))
  // 两行占 68 高：行高是 34，不是字体样式里写的 46
  assert.equal(value(rule, 'line-height'), '34px')
  assert.match(skeletonVue(page, amount => amount + 'rpx'), /whitespace-pre-line/)
  // 坏行高的文字不写出离谱的行高
  for (const id of ['1:5', '1:6']) { const height = parseFloat(value(find(page, id)!, 'line-height') ?? '0'); assert.ok(height === 0 || (height > 0 && height < 60), id + ' 的行高 ' + height) }
  // 分隔线：色条而不是一张画不出来的图
  const line = find(page, '1:10')!
  assert.notEqual(line.tag, 'img'); assert.ok(has(line, 'background', '#FFFFFF')); assert.equal(value(line, 'width'), '1px'); assert.equal(value(line, 'height'), '17px')
})

test('页面骨架：居中对齐的纵向自动布局里，铺满宽度的子项自己拉伸，不会缩成内容宽', () => {
  const page = buildSkeleton(tree().root, { assets: new Map(), whole: new Map() })
  const list = find(page, '1:12')!
  assert.ok(has(list, 'flex-direction', 'column')); assert.ok(has(list, 'align-items', 'center'))
  const row = find(page, '1:14')!
  assert.ok(has(row, 'align-self', 'stretch')); assert.ok(!has(row, 'width'))
  assert.match(skeletonVue(page, amount => amount + 'rpx'), /self-stretch/)
  // 标题是内容宽，不拉伸
  assert.ok(!has(find(page, '1:13')!, 'align-self'))
})

test('页面骨架：画不出来的节点报给预读去补整图，拿到整图后就是一张图', () => {
  type Node = Parameters<typeof buildSkeleton>[0]
  const make = (id: string, kind: Node['kind'], area: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: area[0], y: area[1], width: area[2], height: area[3] }, ...(children ? { children } : {}), ...extra })
  // 一个没有导出文件、也不是单色的矢量图标
  const root = () => make('root', 'frame', [0, 0, 750, 400], [make('icon', 'vector', [40, 40, 48, 48]), make('label', 'text', [40, 120, 100, 30], undefined, { text: '入隊申請', runs: [{ text: '入隊申請', size: 24 }] })])
  const undrawn: [string, string][] = []
  buildSkeleton(root(), { assets: new Map(), whole: new Map(), undrawn: (item, reason) => undrawn.push([item.id, reason]) })
  assert.deepEqual(undrawn, [['icon', 'no-file']])
  const again: string[] = []
  const page = buildSkeleton(root(), { assets: new Map(), whole: new Map([['icon', '.mastergo/export/whole/icon.png']]), undrawn: item => again.push(item.id) })
  assert.deepEqual(again, [])
  const icon = find(page, 'icon')!
  assert.equal(icon.tag, 'img'); assert.equal(icon.attrs!.src, '/.mastergo/export/whole/icon.png')
})
