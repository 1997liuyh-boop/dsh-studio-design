import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { designTree, parseDsl } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, declClass, skeletonCensus, skeletonHtml, skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { Reviews, anomalyIssues } from '../studios/design/src/review.ts'
import type { MeasureJob, MeasureResult } from '../studios/design/src/compare.ts'
import { christmasDslText } from './christmas-fixture.ts'

const rpx = (value: number) => value + 'rpx'
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const has = (element: SkeletonElement, property: string, value?: string) => element.decls.some(([name, current]) => name === property && (value === undefined || current === value))

test('页面骨架：内容走文档流，文字不写宽高，随内容的容器不写高度；只有图层、悬浮件与叠放组定位（圣诞页真实数据）', () => {
  const { root } = designTree(parseDsl(christmasDslText)!)
  const page = buildSkeleton(root, { assets: new Map([['55:19635', '.mastergo/export/01-7/asset/images/7.jpg']]), whole: new Map() })
  // 页面根：居中、纵向 flex、不写死高度
  assert.equal(page.tag, 'main'); assert.ok(has(page, 'display', 'flex')); assert.ok(!has(page, 'height'))
  // 主视觉：定高的纵向 flex 盒子，主视觉图是它自己的背景，按图片自己的尺寸铺
  const stage = page.children.find(child => child.name === '主视觉')!
  assert.ok(has(stage, 'height', '1430px')); assert.ok(has(stage, 'flex-direction', 'column'))
  assert.match(stage.decls.find(([name]) => name === 'background')![1], /url\(\/\.mastergo\/export\/01-7\/asset\/images\/7\.jpg\) 0px 0px \/ 750px 1624px no-repeat/)
  // 操作区那一行贴底；里面的按钮不定位。只有贴右的悬浮按钮定位，并且写的是 right
  const row = stage.children.find(child => has(child, 'margin-top', 'auto'))!
  assert.ok(has(row, 'display', 'flex')); assert.ok(row.children.some(child => child.id === '49:3903' && !has(child, 'position', 'absolute')))
  const float = find(page, '53:9469')!
  assert.ok(has(float, 'position', 'absolute')); assert.ok(has(float, 'right', '0px')); assert.ok(!has(float, 'left'))
  // 文字：字号颜色照写，不写宽高；单行不折行
  const text = find(page, '53:7175')!
  assert.equal(text.text, '單筆訂單實付滿'); assert.ok(has(text, 'font-size')); assert.ok(!has(text, 'width') && !has(text, 'height')); assert.ok(has(text, 'white-space', 'nowrap'))
  // 优惠券：3 列 grid；规则区的内容栏是稿面的纵向 flex，保留宽度让文字折行、不写高度
  assert.ok(has(find(page, '55:2561')!, 'display', 'grid'))
  const column = find(page, '55:21735')!
  assert.ok(has(column, 'flex-direction', 'column')); assert.ok(!has(column, 'height'))
  // 图层压在内容下面：容器自成层叠上下文，图层用负层级
  const rules = find(page, '55:09477')!
  assert.ok(has(rules, 'isolation', 'isolate')); assert.ok(rules.children.some(child => has(child, 'z-index', '-1') && has(child, 'position', 'absolute')))
  // 概况：写了高度的非图片元素是少数，文字一个都不定宽高
  // 文字一个都不写高度，定位的只是少数（徽章、缩放实例里的字）；这份夹具没带素材与整图，图形组会逐层展开，所以不看总数
  const texts: SkeletonElement[] = []
  const collect = (element: SkeletonElement) => { if (element.text !== undefined && element.id) texts.push(element); element.children.forEach(collect) }
  collect(page)
  assert.ok(texts.length > 40); assert.ok(texts.every(item => !has(item, 'height')))
  assert.ok(skeletonCensus(page).text >= texts.length)
})

test('页面骨架的两种写法：预览是行内样式的 HTML，交给项目的是 Tailwind 类与任务单位的 Vue 模板', () => {
  const { root } = designTree(parseDsl(christmasDslText)!)
  const page = buildSkeleton(root, { assets: new Map(), whole: new Map() })
  const html = skeletonHtml(page), vue = skeletonVue(page, rpx)
  assert.match(html, /^<!doctype html>/); assert.match(html, /<main data-design="33:7714" style="margin-left:auto;margin-right:auto;/)
  assert.match(vue, /^<!--\n {2}页面骨架：设计工作室按布局方案生成/); assert.match(vue, /<main class="mx-auto [^"]*w-\[750rpx\] flex flex-col[^"]*" data-design="33:7714">/)
  // 原稿三项的左边界是 15、146、444，前两项宽 112、280，间距分别为 19、18。
  assert.match(vue, /class="mt-auto flex items-start[^"]*"/)
  assert.match(vue, /class="[^"]*ml-\[19rpx\][^"]*" data-design="53:3326"/)
  assert.match(vue, /class="[^"]*ml-\[18rpx\][^"]*" data-design="49:3903"/)
  assert.doesNotMatch(vue, /style="/); assert.doesNotMatch(vue, /\d+px/)
  // 单条声明的写法
  assert.equal(declClass(['font-size', '28px'], rpx), 'text-[length:28rpx]')
  assert.equal(declClass(['margin-top', '-2px'], rpx), '-mt-[2rpx]')
  assert.equal(declClass(['background', 'linear-gradient(180deg, #F6AD5E 0%, #EF4629 100%)'], rpx), 'bg-[linear-gradient(180deg,#F6AD5E_0%,#EF4629_100%)]')
  assert.equal(declClass(['outline', '2px solid #842521'], rpx), '[outline:2rpx_solid_#842521]')
  assert.equal(declClass(['grid-template-columns', 'repeat(3, 214px)'], rpx), 'grid-cols-[repeat(3,214rpx)]')
  assert.equal(declClass(['left', '0px'], rpx), 'left-[0]')
})

test('检查拒绝把导出 HTML 转写成页面；比对的差异带文件行号，还在进步时可以一直比下去', async () => {
  // 导出结构特有的 data-name 与满页的定位行内样式
  const ported = '<template><main data-design="1:1">' + Array.from({ length: 45 }, (_, index) => '<div data-design="1:' + (index + 2) + '" data-name="容器 ' + index + '" style="position: absolute; left: calc(' + index + ' * var(--rpx)); top: 0; width: calc(10 * var(--rpx)); height: calc(10 * var(--rpx))"></div>').join('') + '</main></template>'
  assert.match(anomalyIssues('app/pages/a.vue', ported, [], [])[0]!, /模板里有 45 个 data-name \/ data-type 属性、45 处写着定位的行内样式：这是把导出的 HTML.*转写成了页面.*docs\/design\/layout-skeleton\.vue/)
  assert.deepEqual(anomalyIssues('app/pages/a.vue', '<template><main class="flex flex-col" data-design="1:1"><p class="text-[length:28rpx]" data-design="1:2">文字</p></main></template>', [], []), [])

  const root = await realpath(await mkdtemp(join(tmpdir(), 'skeleton-')))
  try {
    await mkdir(join(root, 'app/pages'), { recursive: true }); await mkdir(join(root, 'docs/design'), { recursive: true })
    await writeFile(join(root, 'app/pages/a.vue'), '<template>\n  <section data-design="1:2">\n    <p data-design="1:4">标题</p>\n  </section>\n</template>\n')
    const manifest = { schemaVersion: 1, generatedAt: 'g', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '页面', width: 750, height: 1000, html: '' }, selection: { rule: '', maxBlocks: 10 }, variables: { status: 'ok' }, pending: [],
      blocks: [{ nodeId: '1:2', name: '卡片', tag: 'div', depth: 1, index: 1, dir: '.mastergo/export/1-2', assets: [], status: 'ok', width: 700, height: 200, spec: [{ id: '1:2', name: '卡片', tag: 'div', width: 700, height: 200 }, ...[4, 5, 6, 7, 8].map(n => ({ id: '1:' + n, name: '文字' + n, tag: 'span', text: '文字' + n, fontSize: 28, parent: '1:2' }))] }] }
    await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
    const { createServer } = await import('node:http')
    const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html></html>') })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const live = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/'
      // 每一轮字号离目标近一点、宽度问题少一个：一直在进步，第四、第五轮照样能比
      let call = 0
      const measurer = async (job: MeasureJob): Promise<MeasureResult> => { call += 1; return { warnings: [], blocks: job.blocks.map(item => ({ nodeId: item.nodeId, nodes: { '1:2': { rect: { x: 0, y: 0, width: 700, height: 200 }, styles: { position: 'static' } }, ...Object.fromEntries([4, 5, 6, 7, 8].map((n, order) => ['1:' + n, { rect: { x: 0, y: 0, width: 100, height: 40 }, text: '文字' + n, styles: { position: 'static', fontSize: order < call - 1 ? '28px' : '20px' } }])) } })) } }
      const reviews = new Reviews(undefined, undefined, () => 'none'), owner = {}
      const first = await reviews.compare(owner, root, { url: live }, { measurer })
      const size = first.differences.find(item => item.field === 'fontSize' && item.node === '1:4')!
      assert.equal(size.where, 'app/pages/a.vue:3')
      assert.match(first.next, /现在就按差异清单从上往下逐条定点修改（每条的 where 是它在实现文件里的位置），改完立即再次调用 design_review\(stage=compare\)，不要停下来等用户确认/)
      const failures = [first.summary.failures]
      for (const round of [2, 3, 4, 5]) { const result = await reviews.compare(owner, root, { url: live }, { measurer }); assert.equal(result.round, round); failures.push(result.summary.failures) }
      assert.ok(failures[4]! < failures[0]!, failures.join(','))
    } finally { server.close() }
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('不含文字的容器用普通布局：单个子项居中、并排的各分一份、铺满的是背景；自动布局的行超出容器时横向滚动', () => {
  type Node = Parameters<typeof buildSkeleton>[0]
  const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
  const card = (id: string, x: number) => make(id, 'frame', [x, 0, 255, 118], [make(id + '-bg', 'shape', [x, 0, 255, 118], undefined, { fill: '#FAE6CF' }), make(id + '-icon', 'image', [x + 105.5, 37, 44, 44])])
  const group = make('group', 'group', [0, 0, 526, 118], [card('a', 0), card('b', 271)])
  const page = buildSkeleton(make('root', 'frame', [0, 0, 526, 400], [group, make('label', 'text', [0, 200, 100, 30], undefined, { text: '说明', runs: [{ text: '说明', size: 24 }] })], { flex: { flexDirection: 'column', gap: '82px' } }), { assets: new Map([['a-icon', 'a.png'], ['b-icon', 'b.png']]), whole: new Map() })
  const row = find(page, 'group')!
  assert.ok(has(row, 'display', 'flex')); assert.ok(has(row, 'gap', '16px')); assert.ok(!has(row, 'position')); assert.ok(!has(row, 'height'))
  const first = find(page, 'a')!
  // 卡片：各分一份（不写宽度），底色是它自己的背景，图标用 flex 居中
  assert.ok(has(first, 'flex', '1')); assert.ok(!has(first, 'width')); assert.ok(has(first, 'background', '#FAE6CF'))
  assert.ok(has(first, 'align-items', 'center')); assert.ok(has(first, 'justify-content', 'center')); assert.ok(has(first, 'height', '118px'))
  const icon = find(page, 'a-icon')!
  assert.equal(icon.tag, 'img'); assert.ok(!has(icon, 'position')); assert.ok(!has(icon, 'left'))
  assert.equal(find(page, 'a-bg'), undefined)
  assert.doesNotMatch(skeletonVue(page, rpx), /absolute/)
  // 自动布局的一行，卡片排出了容器：横向滚动，负的间距写成后面各项的负外边距，不当成「缩放过的实例」
  const item = (id: string, x: number) => make(id, 'frame', [x, 0, 214, 260], [make(id + '-t', 'text', [x, 200, 100, 30], undefined, { text: id, runs: [{ text: id, size: 24 }] })])
  const list = make('list', 'frame', [0, 0, 639, 260], [item('c1', 0), item('c2', 191), item('c3', 382), item('c4', 573)], { flex: { flexDirection: 'row', mainSizing: 'fixed', gap: '-23px' } })
  const scroller = find(buildSkeleton(make('root2', 'frame', [0, 0, 750, 600], [list, make('note', 'text', [0, 300, 100, 30], undefined, { text: '注', runs: [{ text: '注', size: 24 }] })]), { assets: new Map(), whole: new Map() }), 'list')!
  assert.ok(has(scroller, 'overflow-x', 'auto')); assert.ok(!has(scroller, 'gap'))
  assert.ok(!has(scroller.children[0]!, 'margin-left')); assert.ok(has(scroller.children[1]!, 'margin-left', '-23px')); assert.ok(scroller.children.every(child => !has(child, 'position')))
})

test('页面骨架带上文字描边与渐变字：骨架是唯一的结构与样式来源，导出结构里没有的也要写上（圣诞页真实数据）', () => {
  const { root } = designTree(parseDsl(christmasDslText)!)
  const page = buildSkeleton(root, { assets: new Map(), whole: new Map() })
  // 3px 外描边：线宽写两倍，再让填充盖住内侧一半
  const outside = find(page, '55:03981')!
  assert.ok(has(outside, '-webkit-text-stroke', '6px #842521'), JSON.stringify(outside.decls)); assert.ok(has(outside, 'paint-order', 'stroke fill'))
  const vue = skeletonVue(page, rpx)
  assert.match(vue, /data-design="55:03981"[^>]*\[-webkit-text-stroke:6rpx_#842521\]|\[-webkit-text-stroke:6rpx_#842521\][^>]*data-design="55:03981"/)
  assert.match(vue, /\[paint-order:stroke_fill\]/)
  // 渐变字（若稿面有）：渐变写成背景并按文字裁切，文字透明；它的描边改用 drop-shadow
  const texts: SkeletonElement[] = []
  const walk = (element: SkeletonElement) => { if (has(element, 'font-size')) texts.push(element); element.children.forEach(walk) }
  walk(page)
  for (const text of texts.filter(item => item.decls.some(([name, value]) => name === 'background' && /gradient\(/.test(value)))) {
    assert.ok(has(text, 'background-clip', 'text') && has(text, 'color', 'transparent'), JSON.stringify(text.decls))
    assert.ok(!text.decls.some(([name]) => name === '-webkit-text-stroke'), '渐变字不能用 text-stroke：透明的填充盖不住内侧')
  }
  assert.ok(texts.every(item => !item.decls.some(([name, value]) => name === 'color' && /gradient\(/.test(value))), 'color 不能是渐变')
  // 类名：bg-clip-text 一份就够，-webkit- 前缀那条不重复输出
  assert.equal(declClass(['background-clip', 'text'], rpx), 'bg-clip-text'); assert.equal(declClass(['-webkit-background-clip', 'text'], rpx), '')
})
