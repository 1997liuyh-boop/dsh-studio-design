import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodePng } from '../studios/design/src/compare.ts'
import type { RawDsl, RawNode } from '../studios/design/src/designDsl.ts'
import { designTree } from '../studios/design/src/designDsl.ts'
import { MagicCanvas, loadMagicDocument, type MagicSource } from '../studios/design/src/magicCanvas.ts'
import { documentDsl, geometryBox, graftMerged, hasMask, instanceScale, mergedVectorNodes, prepareDocument, synthesize } from '../studios/design/src/magicExport.ts'
import { downloadImage, fetchVectorSvgs, renderLayer, RenderUnavailable } from '../studios/design/src/magicGeometry.ts'
import { MANIFEST_PATH, preRead, reusableManifest } from '../studios/design/src/reader.ts'

const box = (x: number, y: number, width: number, height: number, extra: object = {}) => ({ width, height, relativeX: x, relativeY: y, ...extra })

/** 一张小设计稿：位图、带描边的色块、渐变字与纯色字、矩形蒙版组、缩放过的实例、自动布局、翻转的矢量蒙版组。 */
function sampleDsl(): RawDsl {
  const font = (family: string, size: number, lineHeight: string) => ({ value: { family, size, weight: '700', lineHeight, letterSpacing: 'auto', decoration: 'none', case: 'none' } })
  return {
    styles: {
      paint_bg: { value: ['#EF4629'] }, paint_red: { value: ['#EB4D34'] }, paint_cream: { value: ['#FCF7CF'] },
      paint_grad: { value: ['linear-gradient(180deg, #B55729 0%, #7B1010 100%)'] },
      paint_img: { value: [{ url: 'https://image-resource.mastergo.com/1/2/photo.png' }] },
      font_title: font('荆南波波黑', 36, 'auto'), font_body: font('PingFang HK', 26, '40'),
    },
    nodes: [{ id: '1:1', type: 'FRAME', name: '页面', layoutStyle: box(0, 0, 750, 1000), fill: 'paint_bg', children: [
      { id: '1:2', type: 'LAYER', name: '背景图', layoutStyle: box(10, 20, 300, 200, { rotate: 90 }), fill: 'paint_img', opacity: 0.5, blendMode: 'lighten' },
      { id: '1:3', type: 'LAYER', name: '色块', layoutStyle: box(4, 300, 272, 84), fill: 'paint_red', borderRadius: '20px', strokeColor: 'paint_cream', strokeWidth: '4px', strokeAlign: 'outside', strokeType: 'solid' },
      { id: '1:4', type: 'TEXT', name: '标题', layoutStyle: box(61, 318, 158, 47), text: [{ text: '開啟10次', font: 'font_title' }], textColor: [{ start: 0, end: 5, color: 'paint_grad' }], textAlign: 'center', textMode: 'single-line', strokeColor: 'paint_cream', strokeWidth: '3px', strokeAlign: 'outside' },
      { id: '1:5', type: 'TEXT', name: '正文', layoutStyle: box(20, 400, 602, 80), text: [{ text: '第一行\n第二行 <b>', font: 'font_body' }], textColor: [{ start: 0, end: 20, color: 'paint_bg' }], textAlign: 'left', textMode: 'auto-height', strokeColor: 'paint_cream', strokeWidth: '2px', strokeAlign: 'outside' },
      { id: '1:6', type: 'GROUP', name: '蒙版组', layoutStyle: box(500, 500, 280, 170), children: [
        { id: '1:7', type: 'LAYER', name: '蒙版', layoutStyle: box(0, 0, 100, 60), fill: 'paint_cream', borderRadius: '8px', mask: 'outline', maskVisible: true },
        { id: '1:8', type: 'LAYER', name: '图', layoutStyle: box(-20, -30, 300, 200), fill: 'paint_img' },
      ] },
      { id: '1:9', type: 'INSTANCE', name: '奖品图', componentId: '9:9', layoutStyle: box(48, 600, 114, 114), children: [
        { id: '1:9/2:1', type: 'LAYER', name: '底', layoutStyle: box(0, 0, 228, 228), fill: 'paint_cream', borderRadius: '16px' },
        { id: '1:9/2:2', type: 'TEXT', name: '数字', layoutStyle: box(20, 40, 74, 60), text: [{ text: '88', font: 'font_title' }], textColor: [{ start: 0, end: 2, color: 'paint_bg' }], textMode: 'single-line' },
      ] },
      { id: '1:10', type: 'FRAME', name: '胶囊', layoutStyle: box(20, 800, 300, 44), fill: 'paint_red', flexContainerInfo: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', mainSizing: 'fixed', crossSizing: 'auto', gap: '4px', padding: '5px 24px' }, children: [
        { id: '1:11', type: 'PATH', name: '图标', layoutStyle: box(24, 12, 20, 20), path: [{ fill: 'paint_cream', data: 'M26,14L42,14L42,30L26,30Z' }] },
        { id: '1:12', type: 'TEXT', name: '文案', layoutStyle: box(48, 5, 96, 34), text: [{ text: '活動週期', font: 'font_body' }], textColor: [{ start: 0, end: 4, color: 'paint_cream' }], textMode: 'single-line' },
      ] },
      { id: '1:13', type: 'GROUP', name: '翻转组', layoutStyle: box(600, 100, 55, 98, { rotate: 180, rotateX: 180 }), children: [
        { id: '1:14', type: 'PATH', name: '蒙版形状', layoutStyle: box(0, 0, 55, 98), mask: 'alpha', path: [{}] },
        { id: '1:15', type: 'SVG_ELLIPSE', name: '圆', layoutStyle: box(7, 3, 63, 81), strokeColor: 'paint_cream', strokeWidth: '3px', strokeAlign: 'center', strokeType: 'dashed' },
      ] },
    ] }],
  }
}
const sampleSvgs = () => new Map([
  // 路径节点：坐标在父节点的坐标系里；接口给的 width / height 不可信
  ['1:11', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="26 14 16 16" width="300" height="44"><path d="M26,14L42,14L42,30L26,30Z" fill="#FDF8D1"/></svg>'],
  ['1:14', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 55 98" width="55" height="98"><path d="M55,0L0,0L0,98L55,98Z" fill="#D8D8D8"/></svg>'],
  // 基础图形：坐标在节点自己的坐标系里，不带描边
  ['1:15', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 63 81" width="63" height="81"><path d="M63,40.5C63,62.8,48.9,81,31.5,81C14.1,81,0,62.8,0,40.5C0,18.1,14.1,0,31.5,0C48.9,0,63,18.1,63,40.5Z" fill="none"/></svg>'],
])
const styleOf = (html: string, id: string) => new RegExp('data-node-id="' + id.replace(/[/:]/g, '\\$&') + '"[^>]*style="([^"]*)"').exec(html)?.[1] ?? ''

test('路径实际画到的范围按 d 与各级变换算，不信接口给的 viewBox', () => {
  // 接口对带变换的路径把变换前后的范围并在一起：这里只认变换之后的
  assert.deepEqual(geometryBox('<path d="M50,30L66,30L66,46L50,46Z" fill="#fff" transform="matrix(-1,0,0,1,98,0)"/>'), { x: 32, y: 30, width: 16, height: 16 })
  assert.deepEqual(geometryBox('<g transform="translate(0 60) scale(1 -1)"><path d="M10,10L20,10L20,1e1Q20,20,10,20Z"/></g>'), { x: 10, y: 40, width: 10, height: 10 })
  assert.deepEqual(geometryBox('<defs><linearGradient id="a"><stop offset="0"/></linearGradient></defs><path d="M0,0H10V5Z"/>'), { x: 0, y: 0, width: 10, height: 5 })
  // 认不出的命令或变换：交回调用方用 viewBox
  assert.equal(geometryBox('<path d="M0,0A5,5,0,0,1,10,10Z"/>'), undefined)
  assert.equal(geometryBox('<path d="M0,0L1,1Z" transform="skewX(10)"/>'), undefined)
})

test('合成导出结构：每个节点都有位置，描边不占布局，文字描边、蒙版、原图的旋转都写在行内样式里', () => {
  const document = prepareDocument('1:1', sampleDsl(), { svgs: sampleSvgs(), props: new Map([['1:9', { 状态: '默认' }]]) })
  const root = synthesize(document, '1:1', { expand: false, standalone: false })!
  const html = root.html
  assert.match(styleOf(html, '1:1'), /width: 750px; height: 1000px; background: #EF4629; position: relative; overflow: hidden/)
  // 位图：图片填充的原图，旋转、不透明度与混合模式照写
  assert.match(html, /<img data-node-id="1:2"[^>]*src="\.\/asset\/images\/背景图-1-2\.png" \/>/)
  assert.match(styleOf(html, '1:2'), /position: absolute; left: 10px; top: 20px; z-index: 0; width: 300px; height: 200px; object-fit: cover; opacity: 0\.5; mix-blend-mode: lighten; transform: rotate\(90deg\)/)
  // 形状描边：outline，外描边不用偏移；绝不写成会占宽度的 border
  assert.match(styleOf(html, '1:3'), /background: #EB4D34; border-radius: 20px; outline: 4px solid #FCF7CF; position: absolute; left: 4px; top: 300px/)
  assert.doesNotMatch(html, /border-style|border-width|outline-offset/)
  // 渐变字的外描边：四个方向的 drop-shadow（渐变字的填充是透明的，-webkit-text-stroke 会吃掉字形）
  assert.match(styleOf(html, '1:4'), /background-clip: text.*font-size: 36px; font-family: 荆南波波黑; text-align: center; font-weight: 700; filter: drop-shadow\(3px 0 0 #FCF7CF\) drop-shadow\(-3px 0 0 #FCF7CF\) drop-shadow\(0 3px 0 #FCF7CF\) drop-shadow\(0 -3px 0 #FCF7CF\); white-space: nowrap; position: absolute; left: 61px; top: 318px/)
  assert.doesNotMatch(styleOf(html, '1:4'), /-webkit-text-stroke|width:/)
  // 纯色字的外描边：线宽写两倍加 paint-order；定宽文字写宽度，换行与尖括号原样保住
  assert.match(styleOf(html, '1:5'), /color: #EF4629; font-size: 26px; font-family: PingFang HK; text-align: left; font-weight: 700; line-height: 40px; -webkit-text-stroke: 4px #FCF7CF; paint-order: stroke fill; width: 602px/)
  assert.match(html, />第一行<br \/>第二行 &lt;b&gt;<\/span>/)
  // 矩形蒙版排第一位：编组的盒子按蒙版算，写 overflow: hidden 与蒙版的圆角；显示的蒙版自己也画出来
  assert.match(styleOf(html, '1:6'), /^width: 100px; height: 60px; position: absolute; left: 500px; top: 500px; z-index: 4; overflow: hidden; border-radius: 8px$/)
  assert.match(styleOf(html, '1:7'), /background: #FCF7CF/)
  assert.match(styleOf(html, '1:8'), /left: -20px; top: -30px; z-index: 1; width: 300px; height: 200px/)
  // 结构总览里实例不展开，但有位置与属性
  assert.match(html, /<ui-component data-node-id="1:9" data-name="奖品图" style="width: 114px; height: 114px; position: absolute; left: 48px; top: 600px; z-index: 5" name="奖品图" props='\{"状态":"默认"\}'><\/ui-component>/)
  // 自动布局：自适应的方向不写固定值，子项随文档流
  assert.match(styleOf(html, '1:10'), /^width: 300px; display: flex; flex-direction: row; justify-content: center; align-items: center; gap: 4px; padding: 5px 24px; background: #EB4D34; position: absolute; left: 20px; top: 800px; z-index: 6$/)
  assert.doesNotMatch(styleOf(html, '1:12'), /position|left|top/)
  // 随文档流的图形：占位按布局盒（20×20），实际画出来的 16×16 用外边距补齐
  assert.match(styleOf(html, '1:11'), /^width: 16px; height: 16px; margin: 2px 2px 2px 2px; flex: none$/)
  assert.deepEqual(root.counts, { images: 1, icons: 2, shapes: 0 })
  assert.deepEqual(root.assets.find(asset => asset.kind === 'image'), { path: 'asset/images/背景图-1-2.png', kind: 'image', url: 'https://image-resource.mastergo.com/1/2/photo.png' })
})

test('缩放过的组件实例：内部数值乘上缩放比例；区块导出展开实例并包成完整文档', () => {
  const document = prepareDocument('1:1', sampleDsl(), { svgs: sampleSvgs() })
  assert.equal(instanceScale(document.nodes.get('1:9')!.node, document.nodes), 0.5)
  assert.equal(document.scales.get('1:9/2:2'), 0.5)
  const block = synthesize(document, '1:9', { expand: true, standalone: true })!
  assert.match(block.html, /^<!DOCTYPE html>/)
  // 区块根是定位基准，不带它在父节点里的位置
  assert.match(styleOf(block.html, '1:9'), /^width: 114px; height: 114px; position: relative; overflow: hidden$/)
  assert.match(styleOf(block.html, '1:9/2:1'), /width: 114px; height: 114px; background: #FCF7CF; border-radius: 8px/)
  assert.match(styleOf(block.html, '1:9/2:2'), /font-size: 18px.*left: 10px; top: 20px/)
  // 母版在同一份数据里时直接比尺寸；两个方向比例不一致的不算整体缩放
  const master: RawNode = { id: '9:9', type: 'COMPONENT', layoutStyle: box(0, 0, 200, 100) }
  const nodes = new Map([['9:9', { node: master }]])
  assert.equal(instanceScale({ id: 'a', type: 'INSTANCE', componentId: '9:9', layoutStyle: box(0, 0, 100, 50) }, nodes), 0.5)
  assert.equal(instanceScale({ id: 'a', type: 'INSTANCE', componentId: '9:9', layoutStyle: box(0, 0, 100, 80) }, nodes), 1)
  assert.equal(instanceScale({ id: 'a', type: 'INSTANCE', componentId: '9:9', layoutStyle: box(0, 0, 202, 101) }, nodes), 1)
})

test('矢量编组拼成一张图：蒙版裁切、翻转、基础图形的描边都画进文件，盒子是实际画到的范围', () => {
  const document = prepareDocument('1:1', sampleDsl(), { svgs: sampleSvgs() })
  const file = document.vectors.get('1:13')!
  // 圆（含 1.5 的居中描边）在编组里占 5.5–71.5 × 1.5–85.5，被蒙版裁到 5.5–55；编组水平翻转后是 0–49.5，再放到 600,100
  assert.deepEqual(file.box, { x: 600, y: 101.5, width: 49.5, height: 84 })
  assert.match(file.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="600 101\.5 49\.5 84" width="49\.5" height="84">/)
  assert.match(file.svg, /<g transform="matrix\(-1 0 0 1 655 100\)">/)
  assert.match(file.svg, /<mask id="m\d+" style="mask-type: alpha">/)
  assert.match(file.svg, /stroke="#fcf7cf" stroke-width="3" stroke-dasharray="6 6"/)
  // 不显示的蒙版形状只出现在 mask 里，不会被画成一块灰
  assert.equal(file.svg.split('#D8D8D8').length - 1, 1)
  assert.match(file.svg, /<mask[^>]*>.*#D8D8D8.*<\/mask>/)
  const html = synthesize(document, '1:1', { expand: false, standalone: false })!.html
  assert.match(styleOf(html, '1:13'), /^position: absolute; left: 600px; top: 101\.5px; z-index: 7; width: 49\.5px; height: 84px$/)
  // 没拿到图形数据的矢量节点记下来，不编造
  const bare = prepareDocument('1:1', sampleDsl(), { svgs: new Map() })
  assert.deepEqual(bare.missing.sort(), ['1:11', '1:13'])
})

test('多段轮廓的路径补上奇偶填充，已有标记的不重复加', () => {
  const dsl: RawDsl = { styles: {}, nodes: [{ id: '1:1', type: 'FRAME', layoutStyle: box(0, 0, 100, 100), children: [{ id: '1:2', type: 'PATH', layoutStyle: box(0, 0, 100, 100), path: [{}, {}, {}] }, { id: '1:3', type: 'TEXT', layoutStyle: box(0, 0, 10, 10), text: [{ text: '字' }] }] }] }
  const ring = 'M0,0L100,0L100,100L0,100Z M10,10L90,10L90,90L10,90Z'
  const document = prepareDocument('1:1', dsl, { svgs: new Map([['1:2', '<svg viewBox="0 0 100 100"><path d="M0,0L100,0L100,100L0,100Z" fill="#f00"/><path d="' + ring + '" fill="#0f0"/><path fill-rule="evenodd" d="' + ring + '" fill="#00f"/></svg>']]) })
  const svg = document.vectors.get('1:2')!.svg
  assert.equal(svg.split('fill-rule="evenodd"').length - 1, 2)
  assert.match(svg, /<path d="M0,0L100,0L100,100L0,100Z" fill="#f00"\/><path fill-rule="evenodd" d="M0,0/)
})

test('服务端合并成一张图的蒙版组：单独读回子节点接上去，由工作室自己按蒙版拼', async () => {
  const merged = (): RawDsl => ({ styles: { paint_a: { value: ['#111111'] } }, nodes: [{ id: '1:1', type: 'FRAME', layoutStyle: box(0, 0, 300, 100), children: [
    { id: '5:1/7:7', type: 'GROUP', name: '蒙版组 2', layoutStyle: box(224, -4, 55, 98), path: [{}, {}], _mergedVector: true },
    { id: '1:3', type: 'GROUP', name: '组', layoutStyle: box(0, 0, 20, 20), path: [{}], _mergedVector: true },
    { id: '1:4', type: 'PATH', name: '路径', layoutStyle: box(0, 0, 10, 10), path: [{}], _mergedVector: true },
    // 有文字在，页面根就不是一整张矢量图
    { id: '1:5', type: 'TEXT', layoutStyle: box(0, 0, 10, 10), text: [{ text: '字' }] },
  ] }] })
  const raw = merged()
  assert.deepEqual(mergedVectorNodes(raw).map(node => node.id), ['5:1/7:7', '1:3'])
  const sub: RawDsl = { styles: { paint_b: { value: ['#222222'] }, paint_a: { value: ['#999999'] } }, nodes: [{ id: '7:7', type: 'GROUP', layoutStyle: box(0, 0, 55, 98), children: [
    { id: '7:8', type: 'PATH', layoutStyle: box(0, 0, 55, 98), mask: 'alpha', path: [{}] },
    { id: '7:9', type: 'SVG_ELLIPSE', layoutStyle: box(7, 3, 63, 81), strokeColor: 'paint_b', strokeWidth: '3px', strokeAlign: 'center' },
  ] }] }
  assert.equal(hasMask(sub.nodes[0]!), true)
  const svgs = new Map([['5:1/7:7', '<svg viewBox="0 0 70 98"><path d="M0,0L55,0L55,98L0,98Z" fill="#D8D8D8"/></svg>']])
  graftMerged(raw, svgs, raw.nodes[0]!.children![0]!, sub, new Map([['7:7', '<svg/>'], ['7:8', sampleSvgs().get('1:14')!], ['7:9', sampleSvgs().get('1:15')!]]))
  const target = raw.nodes[0]!.children![0]!
  assert.deepEqual(target.children!.map(node => node.id), ['5:1/7:7/7:8', '5:1/7:7/7:9'])
  assert.equal(target._mergedVector, undefined)
  assert.deepEqual([...svgs.keys()].sort(), ['5:1/7:7/7:8', '5:1/7:7/7:9'])
  // 样式表只补缺的，不覆盖已有的
  assert.deepEqual([raw.styles.paint_a?.value, raw.styles.paint_b?.value], [['#111111'], ['#222222']])
  // 读取时只对名字像蒙版组的合并编组单独读取，实例内部的节点按最后一段（母版节点）读
  const asked: string[] = []
  const source: MagicSource = {
    dsl: async layerId => { asked.push('dsl ' + layerId); return layerId === '1:1' ? merged() : layerId === '7:7' ? sub : undefined },
    vectors: async layerId => { asked.push('vec ' + layerId); return { svgs: layerId === '1:1' ? new Map(svgs) : new Map([['7:8', sampleSvgs().get('1:14')!], ['7:9', sampleSvgs().get('1:15')!]]), props: new Map(), sections: 1, unresolved: 0 } },
    image: async () => Buffer.alloc(0),
  }
  const loaded = await loadMagicDocument(source, '1:1')
  assert.deepEqual(asked.sort(), ['dsl 1:1', 'dsl 7:7', 'vec 1:1', 'vec 7:7'])
  assert.equal(loaded.expanded, 1)
  assert.ok(loaded.document.vectors.get('5:1/7:7')!.svg.includes('mask-type: alpha'))
  // 矢量图读不到不算失败：结构照常，原因带出来
  const partial = await loadMagicDocument({ ...source, vectors: async () => { throw new Error('矢量图接口返回 HTTP 500') } }, '1:1')
  assert.equal(partial.vectorIssue, '矢量图接口返回 HTTP 500')
  assert.equal(partial.document.vectors.size, 0)
  await assert.rejects(loadMagicDocument({ ...source, dsl: async () => undefined }, '1:1'), /没有返回这个图层的设计数据/)
})

test('给设计树的数据：矢量子树换成带真实盒子的一个节点，缩放实例里的盒子与字号换算好，蒙版组的盒子按蒙版算', () => {
  const document = prepareDocument('1:1', sampleDsl(), { svgs: sampleSvgs() })
  const tree = designTree(documentDsl(document, '1:1')!)
  assert.deepEqual([tree.nodes.get('1:13')!.kind, tree.nodes.get('1:13')!.box], ['vector', { x: 600, y: 101.5, width: 49.5, height: 84 }])
  assert.equal(tree.nodes.get('1:13')!.mirror, undefined)
  assert.deepEqual(tree.nodes.get('1:9/2:2')!.box, { x: 58, y: 620, width: 37, height: 30 })
  assert.equal(tree.nodes.get('1:9/2:2')!.runs![0]!.size, 18)
  assert.deepEqual(tree.nodes.get('1:6')!.box, { x: 500, y: 500, width: 100, height: 60 })
  assert.equal(documentDsl(document, '9:404'), undefined)
})

/** 按请求路径应答的接口替身。 */
function api(routes: (url: URL, init: RequestInit | undefined, count: number) => Response | undefined) {
  const calls: { url: URL; init?: RequestInit }[] = []
  const fetcher = (async (input: URL | string, init?: RequestInit) => { const url = new URL(String(input)); calls.push({ url, init }); return routes(url, init, calls.length) ?? new Response('{}', { status: 404 }) }) as unknown as typeof fetch
  return { calls, fetcher }
}
const json = (value: object, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers })

test('矢量图：逐个区块取数据，全部标记放进一次替换请求；令牌只进请求头', async () => {
  const { calls, fetcher } = api((url, init) => {
    if (url.pathname === '/mcp/design-sections' && !url.searchParams.has('sectionIndex')) return json({ totalSections: 2 })
    if (url.pathname === '/mcp/design-sections') return json({ dsl: { nodes: [url.searchParams.get('sectionIndex') === '0'
      ? { id: '1:2', type: 'PATH', svgShortKey: 'S0#0' }
      : { id: '1:9', type: 'INSTANCE', _variantProps: { 状态: '选中', 层: { x: 1 } }, children: [{ id: '1:9/2:3', type: 'PATH', svgShortKey: 'S1#0' }, { id: '1:9/2:4', svgShortKey: 'bad key"' }] }] } })
    if (url.pathname === '/mcp/apply-design') { const body = JSON.parse(String(init!.body)) as { code: string }; return json({ patchedCode: body.code.replace('@@SVG:S0#0@@', '<svg viewBox="0 0 1 1"><path d="M0,0Z"/></svg>'), report: {} }) }
    return undefined
  })
  const data = await fetchVectorSvgs({ fileId: '9', layerId: '1:1', token: 'mg_secret', fetcher })
  assert.deepEqual([...data.svgs], [['1:2', '<svg viewBox="0 0 1 1"><path d="M0,0Z"/></svg>']])
  assert.deepEqual([...data.props], [['1:9', { 状态: '选中' }]])
  assert.deepEqual([data.sections, data.unresolved, data.failed], [2, 1, undefined])
  const applies = calls.filter(call => call.url.pathname === '/mcp/apply-design')
  assert.equal(applies.length, 1)
  assert.deepEqual(JSON.parse(String(applies[0]!.init!.body)), { fileId: '9', layerId: '1:1', code: '<i data-k="S0#0">@@SVG:S0#0@@</i>\n<i data-k="S1#0">@@SVG:S1#0@@</i>', targetLang: 'html' })
  assert.ok(calls.every(call => !call.url.href.includes('mg_secret') && (call.init!.headers as Record<string, string>)['X-MG-UserAccessToken'] === 'mg_secret' && call.url.origin === 'https://mastergo.com'))
})

test('接口限流：按它给的秒数等过去再试；个别区块读不到补读一轮，仍读不到记下原因', async () => {
  const waits: number[] = []
  const sleep = async (ms: number) => { waits.push(ms) }
  let limited = 0, broken = 0
  const { fetcher } = api(url => {
    if (url.pathname === '/mcp/apply-design') return json({ patchedCode: '<i data-k="S0#0"><svg viewBox="0 0 1 1"/></i>' })
    if (!url.searchParams.has('sectionIndex')) return json({ totalSections: 3 })
    const index = url.searchParams.get('sectionIndex')
    if (index === '1' && limited++ === 0) return json({ code: '10001', message: '请求超限', retryAfter: 50 }, 429, { 'retry-after': '50' })
    if (index === '2') { broken += 1; return json({ code: '20003', message: 'DSL数据转换异常' }, 500) }
    return json({ dsl: { nodes: [{ id: '1:' + index, svgShortKey: 'S' + index + '#0' }] } })
  })
  const data = await fetchVectorSvgs({ fileId: '9', layerId: '1:1', token: 't', fetcher, sleep })
  assert.equal(waits.length >= 1 && waits.every(ms => ms > 49_000 && ms <= 50_500), true)
  assert.equal(broken, 2)
  assert.deepEqual([data.sections, data.failed, data.svgs.size], [2, 1, 1])
  assert.match(data.issues![0]!, /区块 2：HTTP 500 DSL数据转换异常/)
  // 一直限流：重试几次后把 429 交回去，不无限等
  const always = api(() => json({ code: '10001', retryAfter: 1 }, 429))
  await assert.rejects(fetchVectorSvgs({ fileId: '9', layerId: '1:1', token: 't', fetcher: always.fetcher, sleep }), /区块清单接口返回 HTTP 429/)
  assert.equal(always.calls.length, 4)
})

test('图层渲染没开通是明确的状态；原图只从 mastergo.com 下载且不带令牌', async () => {
  const closed = api(() => json({ code: '10020', message: '切图不可用（该账号未开放图层导出）' }, 403))
  await assert.rejects(renderLayer({ fileId: '9', layerId: '1:1', token: 't', fetcher: closed.fetcher }, '1:2'), error => error instanceof RenderUnavailable)
  assert.deepEqual(JSON.parse(String(closed.calls[0]!.init!.body)), { fileId: '9', layerId: '1:1', layerIds: ['1:2'], scale: 1 })
  const png = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 255) })
  const open = api(url => url.pathname === '/mcp/render-layers' ? json({ assets: [{ exportId: '1:2', layerId: '1:2', format: 'PNG' }], skipped: [] }) : url.pathname === '/mcp/export-asset' ? new Response(new Uint8Array(png)) : undefined)
  assert.deepEqual(await renderLayer({ fileId: '9', layerId: '1:1', token: 't', fetcher: open.fetcher }, '1:2', 2), png)
  assert.equal(open.calls[1]!.url.searchParams.get('exportId'), '1:2')
  const skipped = api(() => json({ assets: [], skipped: [{ layerId: '1:9/2:1', reason: '实例内部图层不能单独渲染' }] }))
  await assert.rejects(renderLayer({ fileId: '9', layerId: '1:1', token: 't', fetcher: skipped.fetcher }, '1:9/2:1'), /图层没有渲染出来：实例内部图层不能单独渲染/)
  const cdn = api(() => new Response(new Uint8Array(png)))
  assert.deepEqual(await downloadImage('https://image-resource.mastergo.com/1/2/a.png', { fetcher: cdn.fetcher }), png)
  assert.equal(cdn.calls[0]!.init!.headers, undefined)
  for (const address of ['http://image-resource.mastergo.com/a.png', 'https://mastergo.com.evil.test/a.png', 'https://example.com/a.png', 'file:///C:/a.png', 'nope']) await assert.rejects(downloadImage(address, { fetcher: cdn.fetcher }), /原图地址/)
  assert.equal(cdn.calls.length, 1)
})

test('Magic 预读走完整流程：虚拟画布合成导出、落盘素材，清单记下读取方式；没有截图也不影响其余', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'magic-preread-')))
  try {
    const png = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 255) })
    let renders = 0, images = 0
    const source: MagicSource = {
      dsl: async () => sampleDsl(),
      vectors: async () => ({ svgs: sampleSvgs(), props: new Map(), sections: 1, unresolved: 0 }),
      image: async () => { images += 1; return png },
      render: async () => { renders += 1; throw new RenderUnavailable('没有开通') },
    }
    const signal = new AbortController().signal
    const canvas = new MagicCanvas(source, signal)
    const target = { fileId: '9', pageId: '0:1', nodeId: '1:1' }
    const result = await preRead({ execute: canvas.execute, signal }, { root, target, readVariables: false, request: '还原这张页面', dsl: rootId => canvas.dsl(rootId), magic: () => canvas.summary() })
    assert.equal(result.ok, true)
    if (!result.ok) return
    const manifest = result.manifest
    assert.deepEqual(manifest.magic, { vectors: 2, missingVectors: 0, expandedMerged: 0, render: 'unavailable' })
    assert.deepEqual([manifest.root.width, manifest.root.height, manifest.geometry?.detail, manifest.variables.status], [750, 1000, 'dsl', 'skipped'])
    assert.equal(manifest.blocks.length, 8)
    assert.ok(manifest.blocks.every(block => block.status === 'ok' && block.html && block.screenshot?.status === 'failed'), JSON.stringify(manifest.blocks.map(block => [block.nodeId, block.status, block.error])))
    // 截图没开通：只问一次，后面的截图请求不再发；整页参考图记为没有拿到
    assert.equal(renders, 1)
    assert.equal(manifest.root.screenshot?.status, 'failed')
    assert.match(manifest.root.screenshot!.note!, /没有开通图层渲染/)
    // 同一张原图只下载一次，各区块各存一份
    assert.equal(images, 1)
    const image = manifest.blocks.find(block => block.nodeId === '1:2')!.assets[0]!
    assert.deepEqual([image.kind, image.width, image.cssWidth, image.clipped, image.partial, image.scaledByDesign], ['image', 2, 300, undefined, 0.01, true])
    assert.equal((await stat(join(root, image.path))).size, png.length)
    const icon = manifest.blocks.find(block => block.nodeId === '1:13')!
    assert.match(await readFile(join(root, icon.assets[0]!.path), 'utf8'), /^<svg /)
    // 合成的结构里位置、蒙版、文字描边都已经写好：这三类不再当数据异常列出，字体照常提醒
    const kinds = new Set(manifest.anomalies!.map(anomaly => anomaly.kind))
    assert.deepEqual([...kinds], ['custom-font'])
    // 设计树、规格表与导出结构说的是同一组数
    const instance = manifest.blocks.find(block => block.nodeId === '1:9')!
    assert.deepEqual(instance.spec!.find(node => node.id === '1:9/2:2')!.pageBox, [58, 620, 37, 30])
    assert.equal(instance.spec!.find(node => node.id === '1:9/2:2')!.fontSize, 18)
    assert.equal(manifest.blocks.find(block => block.nodeId === '1:5')!.spec![0]!.textStroke?.width, 2)
    assert.ok((await readFile(join(root, manifest.designTree!.path), 'utf8')).includes('"id":"1:13"'))
    assert.equal(JSON.parse(await readFile(join(root, MANIFEST_PATH), 'utf8')).magic.render, 'unavailable')
    // 换读取方式不复用清单
    assert.equal((await reusableManifest(root, '1:1', '还原这张页面', target, [], 'magic'))?.source.nodeId, '1:1')
    assert.equal(await reusableManifest(root, '1:1', '还原这张页面', target, []), null)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('虚拟画布：没有链接读不了当前选区；导出目录不能出项目；数据读不到时把原因带回去', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'magic-canvas-')))
  try {
    const source: MagicSource = { dsl: async layerId => { if (layerId === '4:04') throw new Error('令牌无效，或没有这个文件的权限（HTTP 403）'); return sampleDsl() }, vectors: async () => ({ svgs: sampleSvgs(), props: new Map(), sections: 1, unresolved: 0 }), image: async () => Buffer.from('x') }
    const canvas = new MagicCanvas(source)
    const call = (tool: string, args: object) => canvas.execute({ callId: 'c', name: 'mcp__design_mastergo__' + tool, arguments: { projectDir: root, ...args }, signal: new AbortController().signal })
    assert.match((await call('get_selection_node', {})).error!.message, /读不到「当前选区」/)
    assert.match((await call('get_selection_node', { targetNodeId: 'https://mastergo.com/goto?file=9&layer_id=4%3A04' })).error!.message, /令牌无效/)
    const selection = await call('get_selection_node', { targetNodeId: 'https://mastergo.com/goto?file=9&page_id=0%3A1&layer_id=1%3A1' })
    assert.match(selection.content![0]!.text!, /^- 节点: 页面 \(1:1\)\n代码内容：\n<div data-node-id="1:1"/)
    assert.match((await call('get_frontend_code', { targetNodeIds: ['1:3'], outDir: '../outside' })).error!.message, /导出目录不在项目目录内/)
    assert.match((await call('get_frontend_code', { targetNodeIds: ['1:3'], outDir: '.mastergo/export/01' })).content![0]!.text!, /^✅ 已导出 HTML（共 1 个文件）\n- \[1\] .*色块-1-3\.html（图片 0，图标 0，图形 0）$/)
    assert.match((await call('get_screenshot', { targetNodeId: '1:3', scale: 2 })).error!.message, /没有开通图层渲染/)
    assert.match((await call('get_variables', {})).error!.message, /没有这个画布工具/)
    // 调用方取消后不再等数据
    const stopped = new AbortController(); stopped.abort(new Error('timeout'))
    assert.equal((await canvas.execute({ callId: 'c', name: 'mcp__design_mastergo__get_selection_node', arguments: { targetNodeId: '1:1' }, signal: stopped.signal })).error!.message, 'timeout')
  } finally { await rm(root, { recursive: true, force: true }) }
})
