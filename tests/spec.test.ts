import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseNodeTree, parseSelectionResult, checklistSkeleton, type Manifest } from '../studios/design/src/reader.ts'
import { blockSpec, nodeSpec, normalizeColor, parseRadius, parseWeight, MAX_SPEC_NODES } from '../studios/design/src/spec.ts'

const rootText = await readFile(new URL('./fixtures/mastergo-selection-root.txt', import.meta.url), 'utf8')
const bannerHtml = await readFile(new URL('./fixtures/mastergo-export-banner.html', import.meta.url), 'utf8')

test('节点树记录元素的直接文字与完整内联样式，head 内的文本不算文案', () => {
  const tree = parseNodeTree('<html><head><title>Banner</title><style>p{margin:0}</style></head><body><div data-node-id="1:1" style="width: 10px"><span data-node-id="1:2" style="color: #252626; font-size: 16px">鬼滅之刃 &amp; 初音</span> 尾巴</div></body></html>')
  const body = tree.children[0]!.children[1]!, box = body.children[0]!, span = box.children[0]!
  assert.equal(body.text, undefined)
  assert.equal(box.text, '尾巴')
  assert.equal(span.text, '鬼滅之刃 & 初音')
  assert.equal(span.style, 'color: #252626; font-size: 16px')
})

test('颜色、圆角、字重归一化', () => {
  assert.equal(normalizeColor('#FF3D53'), '#ff3d53')
  assert.equal(normalizeColor('#fff'), '#ffffff')
  assert.equal(normalizeColor('#ff3d53ff'), '#ff3d53')
  assert.equal(normalizeColor('#ff3d5380'), '#ff3d5380')
  assert.equal(normalizeColor('rgb(255, 61, 83)'), '#ff3d53')
  assert.equal(normalizeColor('rgba(0, 0, 0, 0)'), '#00000000')
  assert.equal(normalizeColor('rgba(37, 38, 38, 0.5)'), '#25262680')
  assert.equal(normalizeColor('linear-gradient(#fff, #000)'), undefined)
  assert.deepEqual(parseRadius('12px'), [12, 12, 12, 12])
  assert.deepEqual(parseRadius('8px 0'), [8, 0, 8, 0])
  assert.deepEqual(parseRadius('1px 2px 3px'), [1, 2, 3, 2])
  assert.equal(parseRadius('50%'), undefined)
  assert.equal(parseWeight('600'), 600); assert.equal(parseWeight('bold'), 700); assert.equal(parseWeight('normal'), 400)
})

test('规格抽取：文字节点带字号颜色，容器只在有背景、描边、圆角或定位时保留', () => {
  const node = (style: string, text?: string, tag = 'div') => ({ tag, id: 'n', style, text, depth: 0, children: [], descendants: 0, instances: 0 })
  const span = nodeSpec(node('flex-shrink: 0; color: #252626; font-size: 20px; font-family: PingFang SC; font-weight: 600; line-height: 30px', '领券中心', 'span'))
  assert.deepEqual(span, { id: 'n', tag: 'span', text: '领券中心', fontSize: 20, lineHeight: 30, fontWeight: 600, fontFamily: 'PingFang SC', color: '#252626', sizing: { width: 'hug', height: 'hug' } })
  assert.equal(nodeSpec(node('display: flex')), undefined, '没有间距与内边距的纯布局容器不保留')
  assert.deepEqual(nodeSpec(node('display: flex; gap: 24px')), { id: 'n', tag: 'div', sizing: { width: 'hug', height: 'hug' }, gap: 24 }, '带间距的容器保留：间距要参与比对')
  assert.deepEqual(nodeSpec(node('width: 1920px; height: 472px; position: absolute; left: 0px; top: 0px')), { id: 'n', tag: 'div', width: 1920, height: 472, left: 0, top: 0, absolute: true })
  const pill = nodeSpec(node('padding-top: 8px; border-style: solid; border-color: #DFE1E5; border-width: 1px; border-radius: 238px'))
  assert.deepEqual(pill, { id: 'n', tag: 'div', radius: [238, 238, 238, 238], border: { width: 1, color: '#dfe1e5' } })
  assert.deepEqual(nodeSpec(node('border: 2px dashed rgb(255, 61, 83); background: #F7F7F9')), { id: 'n', tag: 'div', background: '#f7f7f9', border: { width: 2, color: '#ff3d53' } })
  assert.equal(nodeSpec(node('border: none; width: 10px')), undefined)
  assert.equal(nodeSpec({ ...node('color: #000', '文字'), id: undefined }), undefined, '没有节点 ID 不保留')
  // 容器上的字体字段不记录，根节点即使没有可见样式也保留。
  assert.deepEqual(nodeSpec(node('font-size: 14px; background: #fff')), { id: 'n', tag: 'div', background: '#ffffff' })
  assert.deepEqual(nodeSpec(node('display: flex'), true), { id: 'n', tag: 'div', sizing: { width: 'hug', height: 'hug' } })
})

test('区块规格表：先序排列、根在首位、图片与定位图标保留、文字子树标 textual', () => {
  const spec = blockSpec(parseNodeTree(bannerHtml))
  assert.equal(spec[0]!.id, '3:28799')
  assert.equal(spec[0]!.width, 1920)
  assert.equal(spec[0]!.textual, undefined)
  const images = spec.filter(node => node.tag === 'img')
  assert.equal(images.length, 5)
  assert.deepEqual(images[0], { id: '3:28806', name: '矩形 59067', tag: 'img', width: 480, height: 270, radius: [12, 12, 12, 12], bitmap: 'img', parent: '3:28801' })
  const arrow = spec.find(node => node.id === '3:41402')!
  assert.deepEqual(arrow, { id: '3:41402', name: 'icon/44/箭头', tag: 'div', left: 236, top: 120.9, absolute: true, z: 1, parent: '3:28799' })
  assert.deepEqual(spec.find(node => node.id === '3:28801'), { id: '3:28801', name: 'banner布局', tag: 'div', sizing: { width: 'hug', height: 'hug' }, gap: 24, parent: '3:28800' }, '带间距的 flex 容器进规格表，并记下父节点')
  const root = blockSpec(parseNodeTree(parseSelectionResult(rootText)))
  assert.ok(root.length <= MAX_SPEC_NODES)
  const title = root.find(node => node.id === '3:60443')!
  assert.equal(title.text, '如何使用 “樂淘一番”'); assert.equal(title.fontSize, 26); assert.equal(title.fontWeight, 600); assert.equal(title.lineHeight, 40); assert.equal(title.color, '#252626'); assert.equal(title.textual, true)
  const notice = root.find(node => node.id === '3:28841')!
  assert.equal(notice.text, '2026/03/25'); assert.equal(notice.color, '#888a8c')
  for (const node of root) assert.ok(node.id && (node.text || node.background || node.border || node.radius || node.tag === 'img' || node.left !== undefined || node.top !== undefined || node.padding || node.gap || node.bitmap || node.opacity !== undefined || node.shadow || node.gradient || node.absolute || node === root[0]), '只保留可测量的节点：' + node.id)
})

test('实现清单骨架含预览地址行与剩余差异段', () => {
  const manifest: Manifest = { schemaVersion: 1, generatedAt: '', source: { fileId: 'f', pageId: 'p', nodeId: '3:1' }, root: { nodeId: '3:1', name: '首页', width: 1920, height: 100, html: 'x' }, selection: { rule: 'r', maxBlocks: 40 }, blocks: [], variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 } }
  const skeleton = checklistSkeleton(manifest)
  assert.match(skeleton, /预览地址/)
  assert.match(skeleton, /四、剩余差异/)
})
