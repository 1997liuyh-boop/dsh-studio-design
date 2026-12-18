import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareNode, decodePng, designSize, diffImages, encodePng, gradientAngle, runCompare, sameShadows, type Difference, type Image, type MeasureJob, type MeasuredNode, type MeasureResult } from '../studios/design/src/compare.ts'
import { collapseOffsets, compareLayout, pageSkeleton } from '../studios/design/src/layout.ts'
import { diffRegions, nodesIn, sideBySide } from '../studios/design/src/regions.ts'
import { designRoot, parseNodeTree, type Manifest } from '../studios/design/src/reader.ts'
import { blockSpec, parseGradient, parseShadows, type NodeSpec } from '../studios/design/src/spec.ts'

const node = (x: number, y: number, width: number, height: number, extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x, y, width, height }, ...extra })
const base = { fontSize: '16px', lineHeight: '24px', fontWeight: '400', fontFamily: 'sans-serif', color: 'rgb(0, 0, 0)', backgroundColor: 'rgba(0, 0, 0, 0)', radius: ['0px', '0px', '0px', '0px'] as [string, string, string, string] }

/** 纯色图，可指定一块矩形为另一种颜色。 */
function solid(width: number, height: number, color: [number, number, number, number], patch?: { x: number; y: number; width: number; height: number; color: [number, number, number, number] }): Image {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const inside = patch && x >= patch.x && x < patch.x + patch.width && y >= patch.y && y < patch.y + patch.height
    data.set(inside ? patch.color : color, (y * width + x) * 4)
  }
  return { width, height, data }
}

test('规格抽取：阴影、渐变、不透明度与文字截断，稿面写法与浏览器计算值归一后可比', () => {
  assert.deepEqual(parseShadows('0px 4px 12px 0px rgba(0, 0, 0, 0.08)'), ['0 4 12 0 #00000014'])
  assert.deepEqual(parseShadows('rgba(0, 0, 0, 0.08) 0px 4px 12px 0px'), ['0 4 12 0 #00000014'], '浏览器计算值把颜色放在前面')
  assert.deepEqual(parseShadows('0 2px 4px #0000001A, inset 0 0 0 1px #DFE1E5'), ['0 2 4 0 #0000001a', 'inset 0 0 0 1 #dfe1e5'])
  assert.equal(parseShadows('none'), undefined)
  assert.equal(parseShadows('0px 0px 0px 0px rgba(0,0,0,0.2)'), undefined, '画不出东西的层不记录')
  assert.deepEqual(parseGradient('linear-gradient(90deg, #FF3D53 0%, #FF8A00 100%)'), { kind: 'linear', direction: '90deg', stops: ['#ff3d53', '#ff8a00'] })
  assert.deepEqual(parseGradient('linear-gradient(to right in oklab, rgb(255, 61, 83) 0%, rgb(255, 138, 0) 100%)'), { kind: 'linear', direction: 'to right', stops: ['#ff3d53', '#ff8a00'] })
  assert.deepEqual(parseGradient('radial-gradient(rgba(255,255,255,0.4), rgba(255,255,255,0))'), { kind: 'radial', stops: ['#ffffff66', '#ffffff00'] })
  assert.equal(parseGradient('url(a.png)'), undefined)
  assert.equal(gradientAngle({ kind: 'linear', direction: 'to right', stops: [] }), '90deg'); assert.equal(gradientAngle({ kind: 'linear', stops: [] }), '180deg'); assert.equal(gradientAngle({ kind: 'linear', direction: '-90deg', stops: [] }), '270deg')
  assert.equal(sameShadows(['0 4 12 0 #00000014'], ['0 4.4 12 0 #00000014']), true); assert.equal(sameShadows(['0 4 12 0 #00000014'], ['0 8 12 0 #00000014']), false); assert.equal(sameShadows(['0 4 12 0 #00000014'], undefined), false)
  const spec = blockSpec(parseNodeTree(`<div data-node-id="1:1" style="width: 300px; height: 120px; background: linear-gradient(180deg, #FFFFFF 0%, #F5F5F5 100%); box-shadow: 0px 8px 24px 0px rgba(0,0,0,0.12); opacity: 0.6">
    <span data-node-id="1:2" style="font-size: 14px; color: #111111; white-space: nowrap; text-overflow: ellipsis; overflow: hidden">很长的标题</span>
    <span data-node-id="1:3" style="font-size: 12px; color: #666666; -webkit-line-clamp: 2">两行说明</span>
    <div data-node-id="1:4" style="opacity: 1; box-shadow: none"></div></div>`))
  assert.deepEqual(spec.map(item => item.id), ['1:1', '1:2', '1:3'], '不透明度为 1、没有阴影的空容器不保留')
  assert.deepEqual([spec[0]!.opacity, spec[0]!.shadow, spec[0]!.gradient, spec[0]!.background], [0.6, ['0 8 24 0 #0000001f'], { kind: 'linear', direction: '180deg', stops: ['#ffffff', '#f5f5f5'] }, undefined])
  assert.deepEqual([spec[1]!.truncate, spec[2]!.truncate, spec[1]!.parent], [1, 2, '1:1'])
})

test('节点比对：不透明度、阴影、渐变、文字截断与 flex 间距', () => {
  const root = node(0, 0, 400, 200)
  const card: NodeSpec = { id: '1:1', tag: 'div', width: 300, height: 120, opacity: 0.6, shadow: ['0 8 24 0 #0000001f'], gradient: { kind: 'linear', direction: '90deg', stops: ['#ff3d53', '#ff8a00'] }, gap: 12 }
  const good = { ...base, opacity: '0.6', boxShadow: 'rgba(0, 0, 0, 0.12) 0px 8px 24px 0px', backgroundImage: 'linear-gradient(to right, rgb(255, 61, 83) 0%, rgb(255, 138, 0) 100%)', display: 'flex', flexDirection: 'row', columnGap: '12px', rowGap: '12px' }
  assert.deepEqual(compareNode('1:1', card, node(0, 0, 300, 120, { styles: good }), root, undefined, undefined), [])
  const wrong = compareNode('1:1', card, node(0, 0, 300, 120, { styles: { ...good, opacity: '1', boxShadow: 'none', backgroundImage: 'none', backgroundColor: 'rgb(255, 61, 83)', columnGap: '8px' } }), root, undefined, undefined)
  const byField = Object.fromEntries(wrong.map(item => [item.field, item]))
  assert.deepEqual(Object.keys(byField).sort(), ['gap', 'gradient', 'opacity', 'shadow'])
  assert.equal(byField.shadow!.actual, '没有阴影'); assert.match(byField.gradient!.actual, /不是渐变（#ff3d53）/); assert.equal(byField.gap!.expected, '12px'); assert.equal(byField.gap!.actual, '8px')
  assert.ok(byField.gradient!.weight > byField.gap!.weight && byField.gap!.weight > byField.opacity!.weight && byField.opacity!.weight > byField.shadow!.weight)
  // 颜色序列不同是差异；只有方向写法不同（角度不等）只提示。
  assert.equal(compareNode('1:1', card, node(0, 0, 300, 120, { styles: { ...good, backgroundImage: 'linear-gradient(90deg, rgb(255, 61, 83), rgb(0, 0, 0))' } }), root, undefined, undefined)[0]!.level, 'fail')
  assert.deepEqual(compareNode('1:1', card, node(0, 0, 300, 120, { styles: { ...good, backgroundImage: 'linear-gradient(rgb(255, 61, 83), rgb(255, 138, 0))' } }), root, undefined, undefined).map(item => item.field + ':' + item.level), ['gradient:hint'])
  // 用 margin 实现间距时（gap 为 normal）不在这里判，交给位置比对。
  assert.deepEqual(compareNode('1:1', card, node(0, 0, 300, 120, { styles: { ...good, columnGap: 'normal' } }), root, undefined, undefined), [])
  // 纵向容器看 row-gap。
  assert.deepEqual(compareNode('1:1', { id: '1:1', tag: 'div', gap: 16 }, node(0, 0, 300, 120, { styles: { ...base, display: 'flex', flexDirection: 'column', rowGap: '24px', columnGap: '16px' } }), root, undefined, undefined).map(item => item.field + ' ' + item.actual), ['gap 24px'])
  const title: NodeSpec = { id: '1:2', tag: 'span', text: '标题', textual: true, truncate: 1 }
  const text = { ...base, textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineClamp: 'none' }
  assert.deepEqual(compareNode('1:1', title, node(0, 0, 80, 24, { text: '标题', styles: text }), root, undefined, undefined), [])
  assert.match(compareNode('1:1', title, node(0, 0, 80, 24, { text: '标题', styles: { ...text, textOverflow: 'clip' } }), root, undefined, undefined)[0]!.actual, /没有截断/)
  assert.deepEqual(compareNode('1:1', { ...title, truncate: 2 }, node(0, 0, 80, 48, { text: '标题', styles: { ...text, lineClamp: '2', whiteSpace: 'normal' } }), root, undefined, undefined), [])
})

test('骨架页：容器保留布局样式，区块换成按实际尺寸定宽定高的空盒子', () => {
  const tree = designRoot(parseNodeTree(`<div data-node-id="1:1" data-name="首页" style="width: 1920px; display: flex; flex-direction: column; gap: 80px">
    <ui-component data-node-id="1:2" data-name="导航" style="height: 144px; align-self: stretch" props='{"a":"b"}'></ui-component>
    <div data-node-id="1:3" data-name="内容" style="display: flex; gap: 24px; padding-left: 240px"><div data-node-id="1:4" data-name="左" style="flex: 1"><span data-node-id="1:9">字</span></div><div data-node-id="1:5" data-name="右" style="width: 320px"></div></div>
  </div>`))!
  const html = pageSkeleton(tree, new Map([['1:2', { width: 1920, height: 144 }], ['1:4', { width: 1096, height: 600 }], ['1:5', { height: 480 }]]))
  assert.match(html, /^<!doctype html>.*box-sizing:border-box/)
  assert.ok(html.includes('<div data-node-id="1:1" style="width: 1920px; display: flex; flex-direction: column; gap: 80px">'), '容器样式原样保留')
  assert.ok(html.includes('<div data-node-id="1:2" style="height: 144px; align-self: stretch; width: 1920px; height: 144px; flex: none; padding: 0; overflow: hidden"></div>'), '实例也成了空盒子，属性不带进来')
  assert.ok(html.includes('<div data-node-id="1:4" style="flex: 1; width: 1096px; height: 600px; flex: none; padding: 0; overflow: hidden"></div>'), '区块的子节点不渲染')
  assert.ok(html.includes('<div data-node-id="1:5" style="width: 320px; height: 480px; flex: none; padding: 0; overflow: hidden"></div>'), '缺的一维保留导出样式')
  assert.ok(!html.includes('1:9') && !html.includes('props='))
  assert.deepEqual(designSize({ width: 1920 }, { width: 1960, height: 184 }, { width: 1920, height: 144 }), { width: 1920, height: 144, widthReliable: true }, '预览图四周各多一圈阴影时取渲染尺寸')
  assert.deepEqual(designSize({}, { width: 300, height: 80 }, { width: 420, height: 80 }), { width: 300, height: 80, widthReliable: true }, '没有显式尺寸时信预览图')
  assert.deepEqual(designSize({}, undefined, { width: 420, height: 80 }), { width: 420, height: 80, widthReliable: false })
})

test('整页位置：纵向按与上方区块的间距比，只在出问题的地方报一次；横向一致偏移合并', () => {
  const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
  // 稿面：导航 144，下面间距 24 接 banner 400，再间距 80 接两列（左 900、右 320）。
  // 页面：banner 高了 40（区块内部会报），banner 与两列之间的间距写成了 48；所有区块都被带偏，但只应报一处间距。
  const blocks = [
    { nodeId: 'nav', name: '导航', design: rect(0, 0, 1920, 144), actual: rect(0, 0, 1920, 144) },
    { nodeId: 'banner', name: 'banner', design: rect(240, 168, 1440, 400), actual: rect(240, 168, 1440, 440) },
    { nodeId: 'left', name: '左栏', design: rect(240, 648, 900, 600), actual: rect(240, 656, 900, 600) },
    { nodeId: 'right', name: '右栏', design: rect(1360, 648, 320, 600), actual: rect(1360, 656, 320, 600) },
    { nodeId: 'footer', name: '页脚', design: rect(0, 1328, 1920, 200), actual: rect(0, 1336, 1920, 200) },
  ]
  const outcome = compareLayout(blocks, { tolerance: 2, rootMeasured: true, rootId: 'root' })
  assert.deepEqual(outcome.differences.map(item => item.field + ':' + item.node + ':' + item.level), ['page-y:left:fail', 'page-y:right:fail'])
  assert.match(outcome.differences[0]!.expected, /与上方区块「banner」间距 80px/); assert.match(outcome.differences[0]!.actual, /^48px（少 32px/)
  assert.equal(outcome.compared, 5); assert.deepEqual(outcome.offset, { x: 0, y: 0 })
  // 页面根没有标记：最上方区块的偏移当作稿面之外的内容，只提示；其余按间距照常比。
  const shifted = blocks.map(block => ({ ...block, actual: { ...block.actual, y: block.actual.y + 64 } }))
  const unrooted = compareLayout(shifted, { tolerance: 2, rootMeasured: false, rootId: 'root' })
  assert.deepEqual(unrooted.differences.map(item => item.field + ':' + item.level), ['page-y:hint', 'page-y:fail', 'page-y:fail'])
  assert.equal(unrooted.offset.y, 64); assert.match(unrooted.differences[0]!.actual, /data-design="root"/)
  // 标记了页面根时同样的偏移是确定的差异（第一个区块上方多了 64px）。
  assert.match(compareLayout(shifted, { tolerance: 2, rootMeasured: true, rootId: 'root' }).differences[0]!.expected, /距页面顶部 0px/)
  // 横向：三个以上区块偏了同样的距离合并成一条，指向页面根；单个偏移单独报。
  const narrow = blocks.map(block => ({ ...block, actual: { ...block.design, x: block.design.x + (block.nodeId === 'nav' || block.nodeId === 'footer' ? 0 : 20) } }))
  narrow[4] = { ...narrow[4]!, actual: { ...narrow[4]!.design, x: 6 } }
  const horizontal = compareLayout(narrow, { tolerance: 2, rootMeasured: true, rootId: 'root' }).differences
  assert.deepEqual(horizontal.map(item => item.field + ':' + item.node + ':' + (item.count ?? 1)).sort(), ['page-x:footer:1', 'page-x:root:3'])
  assert.match(horizontal.find(item => item.count === 3)!.actual, /一致偏右 20px（banner、左栏、右栏/)
  assert.deepEqual(compareLayout([], { tolerance: 2, rootMeasured: true, rootId: 'root' }).differences, [])
})

test('一致的位置偏移归并到共同父容器；零散的偏移保持原样', () => {
  const specs: NodeSpec[] = [{ id: 'block', tag: 'div' }, { id: 'list', tag: 'div', name: '商品列表', parent: 'block' }, { id: 'a', tag: 'div', name: '卡片1', parent: 'list' }, { id: 'b', tag: 'div', name: '卡片2', parent: 'list' }, { id: 'c', tag: 'div', name: '卡片3', parent: 'list' }, { id: 't', tag: 'span', name: '标题', parent: 'block' }]
  const difference = (id: string, field: string, signed: number, level: Difference['level'] = 'fail'): Difference => ({ block: 'block', node: id, name: specs.find(spec => spec.id === id)?.name, field, expected: '0px', actual: signed + 'px', delta: Math.abs(signed), signed, level, weight: Math.abs(signed) })
  const collapsed = collapseOffsets([difference('a', 'x', 16), difference('b', 'x', 16.4), difference('c', 'x', 15.8), difference('t', 'x', -6), difference('a', 'y', 4), difference('b', 'y', 4), { ...difference('a', 'width', 0), signed: undefined }, difference('c', 'y', 16, 'hint')], 'block', specs)
  const merged = collapsed.find(item => item.count === 3)!
  assert.deepEqual([merged.node, merged.name, merged.field, merged.delta, merged.nodes], ['list', '商品列表', 'x', 16, ['a', 'b', 'c']])
  assert.match(merged.actual, /一致偏右 16px（卡片1、卡片2、卡片3：先查这个容器的 padding、gap、对齐方式/)
  assert.ok(merged.weight > 16, '合并项排在零散偏移前面')
  assert.deepEqual(collapsed.filter(item => !item.count).map(item => item.node + ':' + item.field + ':' + item.level).sort(), ['a:width:fail', 'a:y:fail', 'b:y:fail', 'c:y:hint', 't:x:fail'])
  // 旧清单没有 parent：归到区块根。
  assert.equal(collapseOffsets([difference('a', 'y', 8), difference('b', 'y', 8), difference('c', 'y', 8)], 'block', specs.map(({ parent, ...rest }) => rest))[0]!.node, 'block')
})

test('像素差异聚成热点并对应到节点；并排对照图三栏拼接', () => {
  const actual = solid(200, 120, [255, 255, 255, 255], { x: 40, y: 24, width: 48, height: 32, color: [255, 61, 83, 255] })
  const design = solid(200, 120, [255, 255, 255, 255], { x: 120, y: 64, width: 48, height: 32, color: [255, 61, 83, 255] })
  const diff = diffImages(actual, design)
  assert.equal(diff.mask.reduce((sum, value) => sum + value, 0), diff.mismatched)
  const regions = diffRegions(diff.mask, diff.width, diff.height)
  assert.deepEqual(regions.map(region => [region.x, region.y, region.width, region.height]).sort((a, b) => a[0]! - b[0]!), [[40, 24, 48, 32], [120, 64, 48, 32]])
  const nodes = new Map([['card', { x: 0, y: 0, width: 200, height: 120 }], ['badge', { x: 40, y: 24, width: 48, height: 32 }], ['far', { x: 0, y: 100, width: 20, height: 10 }]])
  assert.deepEqual(nodesIn({ x: 40, y: 24, width: 48, height: 32, mismatched: 1 }, nodes), ['badge', 'card'], '最具体的节点在前')
  assert.deepEqual(nodesIn({ x: 120, y: 64, width: 48, height: 32, mismatched: 1 }, nodes), ['card'])
  // 零星的抗锯齿差异不成片，不算热点。
  const speckled = new Uint8Array(200 * 120)
  for (let index = 0; index < speckled.length; index += 97) speckled[index] = 1
  assert.deepEqual(diffRegions(speckled, 200, 120), [])
  const side = sideBySide(design, actual, diff.diff)
  assert.deepEqual([side.width, side.height], [200 * 3 + 12 * 2, 120])
  assert.deepEqual([...side.data.subarray((70 * side.width + 130) * 4, (70 * side.width + 130) * 4 + 3)], [255, 61, 83], '左栏是稿面预览')
  assert.deepEqual([...side.data.subarray((30 * side.width + 212 + 50) * 4, (30 * side.width + 212 + 50) * 4 + 3)], [255, 61, 83], '中栏是页面实测')
  assert.deepEqual([...side.data.subarray((30 * side.width + 205) * 4, (30 * side.width + 205) * 4 + 3)], [255, 255, 255], '栏间留白')
})

async function project(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-layout-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  for (const dir of ['00-root', '01-顶部-3-2', '02-列表-3-5']) await mkdir(join(root, '.mastergo/export/' + dir), { recursive: true })
  await writeFile(join(root, '.mastergo/export/00-root/root.html'), '<div data-node-id="3:1" data-name="首页" style="width: 400px; display: flex; flex-direction: column; gap: 40px"><div data-node-id="3:2" data-name="顶部" style="height: 100px; align-self: stretch"></div><div data-node-id="3:5" data-name="列表" style="align-self: stretch"></div></div>')
  await writeFile(join(root, '.mastergo/export/01-顶部-3-2/顶部.html'), '<div data-node-id="3:2"></div>')
  await writeFile(join(root, '.mastergo/export/02-列表-3-5/列表.html'), '<div data-node-id="3:5"></div>')
  await writeFile(join(root, '.mastergo/export/02-列表-3-5/preview.png'), encodePng(solid(400, 100, [255, 255, 255, 255], { x: 16, y: 16, width: 80, height: 64, color: [37, 38, 38, 255] })))
  const manifest: Manifest = { schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: 'f', pageId: 'p', nodeId: '3:1' }, root: { nodeId: '3:1', name: '首页', width: 400, height: 800, html: '.mastergo/export/00-root/root.html' }, selection: { rule: 'r', maxBlocks: 40 }, variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 }, signals: [], blocks: [
    { index: 1, nodeId: '3:2', name: '顶部', tag: 'div', depth: 1, height: 100, descendants: 0, instances: 0, dir: '.mastergo/export/01-顶部-3-2', html: '.mastergo/export/01-顶部-3-2/顶部.html', screenshot: { status: 'missing' }, assets: [], status: 'ok', durationMs: 1, spec: [{ id: '3:2', name: '顶部', tag: 'div', height: 100 }] },
    { index: 2, nodeId: '3:5', name: '列表', tag: 'div', depth: 1, descendants: 3, instances: 0, dir: '.mastergo/export/02-列表-3-5', html: '.mastergo/export/02-列表-3-5/列表.html', screenshot: { path: '.mastergo/export/02-列表-3-5/preview.png', status: 'ok' }, assets: [], status: 'ok', durationMs: 1,
      spec: [{ id: '3:5', name: '列表', tag: 'div' }, { id: '3:6', name: '卡片1', tag: 'div', width: 80, height: 64, parent: '3:5' }, { id: '3:7', name: '卡片2', tag: 'div', width: 80, height: 64, parent: '3:5' }, { id: '3:8', name: '卡片3', tag: 'div', width: 80, height: 64, parent: '3:5' }, { id: '3:9', name: '角标', tag: 'span', text: '新', parent: '3:5' }] },
  ] }
  return { root, manifest }
}

test('完整审计：整页位置、合并后的偏移与像素热点一起进报告；只比部分区块时不做整页位置', async t => {
  const { root, manifest } = await project(t)
  const skeletons: string[] = []
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => {
    // 页面：两个区块之间的间距是 64（稿面 40）；列表里三张卡片一起偏右 12px；第一张卡片的位置画成了别的颜色（像素差异）。
    const screenshot = encodePng(solid(400, 100, [255, 255, 255, 255], { x: 28, y: 16, width: 80, height: 64, color: [255, 61, 83, 255] }))
    const blocks: MeasureResult['blocks'] = [
      { nodeId: '3:2', nodes: { '3:2': node(0, 0, 400, 100) }, design: { '3:2': node(0, 0, 400, 100) } },
      { nodeId: '3:5', screenshot, nodes: { '3:5': node(0, 164, 400, 100), '3:6': node(28, 180, 80, 64), '3:7': node(124, 180, 80, 64), '3:8': node(220, 180, 80, 64) },
        design: { '3:5': node(0, 0, 400, 100), '3:6': node(16, 16, 80, 64), '3:7': node(112, 16, 80, 64), '3:8': node(208, 16, 80, 64), '3:9': node(20, 20, 24, 16) } },
    ]
    if (!job.page) return { warnings: [], blocks }
    skeletons.push(job.page.build({ '3:2': { width: 400, height: 100 }, '3:5': { width: 400, height: 100 } }))
    return { warnings: [], blocks, page: { design: { '3:1': node(0, 0, 400, 240), '3:2': node(0, 0, 400, 100), '3:5': node(0, 140, 400, 100) }, root: node(0, 0, 400, 264) } }
  }
  const result = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 1 })
  assert.equal(skeletons.length, 1)
  assert.ok(skeletons[0]!.includes('<div data-node-id="3:5" style="align-self: stretch; width: 400px; height: 100px; flex: none; padding: 0; overflow: hidden"></div>'), '没有显式尺寸的区块用预览图尺寸')
  assert.deepEqual(result.layout, { compared: 2, rootMeasured: true, offset: { x: 0, y: 0 } })
  assert.deepEqual(result.differences.filter(item => item.level === 'fail').map(item => item.field + ':' + item.node + ':' + (item.count ?? 1)), ['page-y:3:5:1', 'x:3:5:3', 'data-design:3:9:1'], '整页位置排最前，其次是合并后的偏移')
  assert.match(result.differences[0]!.expected, /与上方区块「顶部」间距 40px/); assert.match(result.differences[0]!.actual, /^64px（多 24px/)
  assert.equal(result.summary.layoutFailures, 1); assert.equal(result.summary.failures, 3)
  const list = result.blocks[1]!
  assert.equal(list.failures, 3, '整页位置的差异记在对应区块上')
  assert.ok(list.pixel!.similarity < 0.9)
  assert.deepEqual(list.pixel!.hotspots!.map(spot => [spot.x, spot.y, spot.width, spot.height]), [[16, 16, 96, 64]])
  assert.deepEqual(list.pixel!.hotspots![0]!.nodes, ['3:6 卡片1']); assert.deepEqual(list.pixel!.hotspots![0]!.designOnly, ['3:9 角标'], '稿面这里有、页面上没标记的节点')
  assert.equal(list.pixel!.hotspots![0]!.share, 1)
  const side = decodePng(await readFile(join(root, list.pixel!.sideImage!)))
  assert.deepEqual([side.width, side.height], [400 * 3 + 24, 100])
  assert.match(result.next, /page-x \/ page-y/)
  const report = JSON.parse(await readFile(join(root, 'docs/design/compare-report.json'), 'utf8'))
  assert.equal(report.layout.compared, 2)
  // 只比部分区块：不做整页位置，并说明原因。
  const partial = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 2, only: ['3:5'] })
  assert.equal(partial.layout?.skipped, '本次只比对部分区块'); assert.equal(partial.summary.layoutFailures, 0)
})
