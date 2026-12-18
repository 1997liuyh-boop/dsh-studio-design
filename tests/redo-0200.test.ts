/**
 * 重新生成一张以前还原过的稿：旧页面让位、整图上不再叠内容、拿骨架画面当基线、多行文字在 Vue 模板里不丢换行、
 * 压在面板上的同级内容归进面板的文档流。每一条都来自真实的一次重新生成：新骨架被并进旧页面，
 * 切图上的字又写了一遍、旧的定位图层和新的排布叠在一起，十一轮比对停在 86%，而骨架自己有 93%。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesignTreeNode } from '../studios/design/src/designDsl.ts'
import { encodePng, runCompare, type MeasureJob, type MeasureResult, type MeasuredNode } from '../studios/design/src/compare.ts'
import { adoptOverlays, inferLayout } from '../studios/design/src/layoutPlan.ts'
import { buildSkeleton, skeletonHtml, skeletonVue, vueText } from '../studios/design/src/layoutSkeleton.ts'
import { renderSkeleton, stackOf } from '../studios/design/src/skeletonStack.ts'
import { backupDir, pageExists, pagePathOf, previousRestore, retireFiles, writeSkeletonPage } from '../studios/design/src/skeletonAssets.ts'
import { HISTORY_PATH, ROUNDS_DIR, resetRounds } from '../studios/design/src/rounds.ts'
import type { Manifest } from '../studios/design/src/reader.ts'
import { restoreBrief } from '../studios/design/src/brief.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import { workspaceInstructions } from '../studios/design/src/prompt.ts'

type Node = DesignTreeNode
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const linked = (node: Node, parent?: string): Node => { if (parent) node.parent = parent; for (const child of node.children ?? []) linked(child, node.id); return node }
const text = (id: string, box: [number, number, number, number], content: string, extra: Partial<Node> = {}) => make(id, 'text', box, undefined, { text: content, runs: [{ text: content, size: 24, lineHeight: '40' }], ...extra })
const exists = (path: string) => stat(path).then(() => true, () => false)

async function temporaryRoot(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'redo-0200-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const put = async (root: string, path: string, content: string) => { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), content) }

test('找出上一次还原留下的文件：页面、从它拆出去的组件，别处还在用的不算', async t => {
  const root = await temporaryRoot(t), ids = new Set(['1:1', '1:2', '1:3', '1:4', '1:5', '1:6'])
  await put(root, 'app/pages/christmas.vue', '<template><main data-design="1:1"><ChristmasHero /><ChristmasShare /><LazyChristmasTabs /></main></template>')
  await put(root, 'app/components/christmas/Hero.vue', '<template><section data-design="1:2"><h1 data-design="1:3">标题</h1><ChristmasBadge /></section></template>')
  await put(root, 'app/components/christmas/Share.vue', '<template><section data-design="1:4"></section></template>')
  await put(root, 'app/components/christmas/Tabs.vue', '<template><nav data-design="1:5"></nav></template>')
  // 徽章只被 Hero 用：Hero 走了它也走
  await put(root, 'app/components/christmas/Badge.vue', '<template><i data-design="1:6"></i></template>')
  // 别的稿的页面与组件、没有标记的通用组件：都不相干
  await put(root, 'app/pages/index.vue', '<template><main data-design="9:1"><UTabs /><BaseHero /></main></template>')
  await put(root, 'app/components/base/Hero.vue', '<template><header data-design="9:2"></header></template>')
  await put(root, 'app/components/AppFooter.vue', '<template><footer /></template>')
  const found = await previousRestore(root, '1:1', ids)
  assert.equal(found.page, 'app/pages/christmas.vue')
  assert.deepEqual([...found.parts].sort(), ['app/components/christmas/Badge.vue', 'app/components/christmas/Hero.vue', 'app/components/christmas/Share.vue', 'app/components/christmas/Tabs.vue'])
  assert.deepEqual(found.shared, [])
  // 另一张页面也用了分享模块（Nuxt 按目录起的名字）：它不动；它里面引用的也跟着不动
  await put(root, 'app/pages/newyear.vue', '<template><main data-design="8:1"><christmas-share /></main></template>')
  await put(root, 'app/components/christmas/Share.vue', '<template><section data-design="1:4"><ChristmasTabs /></section></template>')
  const again = await previousRestore(root, '1:1', ids)
  assert.deepEqual([...again.parts].sort(), ['app/components/christmas/Badge.vue', 'app/components/christmas/Hero.vue'])
  assert.deepEqual([...again.shared].sort(), ['app/components/christmas/Share.vue', 'app/components/christmas/Tabs.vue'])
  // 这张稿没有还原过
  assert.deepEqual(await previousRestore(root, '7:1', new Set(['7:1', '7:2'])), { parts: [], shared: [] })
})

test('整页重做：旧页面与旧组件先备份再让位，新骨架写成页面；轮次记录从头开始', async t => {
  const root = await temporaryRoot(t)
  await put(root, 'docs/design/layout-skeleton.vue', '<!-- 页面骨架 -->\n<template>\n  <main data-design="1:1" class="flex flex-col"><img data-design="1:2" src="/design/1-1/whole/1-2.png"></main>\n</template>\n')
  await put(root, 'app/pages/christmas.vue', '旧页面')
  await put(root, 'app/components/christmas/Hero.vue', '旧组件')
  await put(root, HISTORY_PATH, '{}'); await put(root, ROUNDS_DIR + '/1/app/pages/christmas.vue', '第一轮的快照')
  assert.equal(pagePathOf('.\\app\\pages\\christmas.vue'), 'app/pages/christmas.vue')
  assert.equal(await pageExists(root, './app/pages/christmas.vue'), true); assert.equal(await pageExists(root, 'app/pages/other.vue'), false)
  // 不给备份目录：照旧不覆盖
  assert.deepEqual(await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', 'app/pages/christmas.vue', '圣诞', '1:1'), { path: 'app/pages/christmas.vue', written: false, reason: 'exists' })
  const stamp = backupDir(new Date(2026, 11, 10, 9, 5, 7))
  assert.equal(stamp, 'docs/design/backup/20261210-090507')
  const written = await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', 'app/pages/christmas.vue', '圣诞', '1:1', { backup: stamp })
  assert.deepEqual(written, { path: 'app/pages/christmas.vue', written: true, replaced: stamp + '/app/pages/christmas.vue' })
  assert.equal(await readFile(join(root, stamp, 'app/pages/christmas.vue'), 'utf8'), '旧页面')
  assert.match(await readFile(join(root, 'app/pages/christmas.vue'), 'utf8'), /<img data-design="1:2" src="\/design\/1-1\/whole\/1-2\.png">/)
  // 旧组件移走：原处没有了，备份里原样在；项目外面的、不存在的不动
  assert.deepEqual(await retireFiles(root, ['app/components/christmas/Hero.vue', '../outside.vue', 'app/components/missing.vue'], stamp), ['app/components/christmas/Hero.vue'])
  assert.equal(await exists(join(root, 'app/components/christmas/Hero.vue')), false)
  assert.equal(await readFile(join(root, stamp, 'app/components/christmas/Hero.vue'), 'utf8'), '旧组件')
  await resetRounds(root)
  assert.equal(await exists(join(root, HISTORY_PATH)), false); assert.equal(await exists(join(root, ROUNDS_DIR)), false)
})

test('Vue 模板里的多行文字写成字符串表达式：模板编译会把换行并成空格', () => {
  assert.equal(vueText('普通文字 <b> & 符号'), '普通文字 &lt;b&gt; &amp; 符号')
  assert.equal(vueText('第一行\n第二行'), '{{ "第一行\\n第二行" }}')
  // 尖括号、& 与右花括号写成转义：不会被当成标签，也不会提前结束插值
  assert.equal(vueText('a<b>{{x}}&\n"c"'), '{{ "a\\u003cb\\u003e{{x\\u007d\\u007d\\u0026\\n\\"c\\"" }}')
  assert.equal(vueText('价格 {{ price }}'), '{{ "价格 {{ price \\u007d\\u007d" }}')
  const page = buildSkeleton(linked(make('root', 'frame', [0, 0, 750, 400], [text('note', [40, 40, 600, 80], '活動期間於站內下單\n即可參與抽獎', { textMode: 'auto-height' }), text('plain', [40, 160, 200, 40], '單行')])), { assets: new Map(), whole: new Map() })
  const vue = skeletonVue(page, px => px + 'px')
  assert.match(vue, /whitespace-pre-line[^>]*data-design="note">\{\{ "活動期間於站內下單\\n即可參與抽獎" \}\}</)
  assert.match(vue, /data-design="plain">單行</)
  // 直接交给浏览器的预览页与单页 HTML 不经过模板编译：照旧是原样的换行
  assert.match(skeletonHtml(page), /活動期間於站內下單\n即可參與抽獎/)
  const css = renderSkeleton(page, stackOf('vue-css')!, px => px + 'px').main
  const uni = renderSkeleton(page, stackOf('uniapp-css')!, px => px + 'px').main
  assert.match(uni, /data-design="note">\{\{ "活動期間於站內下單\\n即可參與抽獎" \}\}</)
  assert.match(css, /data-design="note">\{\{ "活動期間於站內下單\\n即可參與抽獎" \}\}</)
  const html = renderSkeleton(page, stackOf('html-css')!, px => px + 'px').main
  assert.match(html, /data-design="note">活動期間於站內下單\n即可參與抽獎</)
})

test('压在面板上的同级内容归进面板的文档流：说明文字、并排的卡片；伸出面板的角标照旧钉住', () => {
  // 模块 750 宽：面板里只有标题和底部一排卡片，中间空着一截；说明文字是面板的同级，摆在那截空白上；角标伸出面板左边
  const panel = () => make('panel', 'group', [28, 0, 694, 630], [
    make('bg', 'vector', [28, 0, 694, 630]),
    text('title', [250, 20, 250, 60], '活動說明'),
    make('cards', 'frame', [60, 330, 630, 256], [text('card-a', [0, 0, 300, 40], '一等獎'), text('card-b', [330, 0, 300, 40], '二等獎')].map((item, order) => ({ ...item, box: { ...item.box, x: 60 + order * 330, y: 330 } })), { flex: { flexDirection: 'row', gap: 30 } as never }),
  ])
  const note = () => text('note', [66, 166, 603, 120], '活動期間於站內下單，即可參與抽獎。\n活動結束後隨機抽出', { textMode: 'auto-height' })
  const tag = () => make('tag', 'group', [15, 105, 135, 54], [make('tag-bg', 'vector', [15, 105, 135, 54]), text('tag-text', [30, 115, 100, 34], '說明')])
  const root = linked(make('root', 'frame', [0, 0, 750, 700], [make('module', 'group', [0, 0, 750, 650], [panel(), tag(), note()])]))
  const module = root.children![0]!
  assert.deepEqual(inferLayout(module)!.pinned, ['tag', 'note'])
  assert.deepEqual(inferLayout(module.children![0]!)!.gap, [20, 250])
  assert.deepEqual(adoptOverlays(root), [{ node: 'note', from: 'module', into: 'panel' }])
  assert.deepEqual(module.children!.map(child => child.id), ['panel', 'tag'])
  const host = module.children![0]!
  assert.equal(host.children!.at(-1)!.id, 'note'); assert.equal(host.children!.at(-1)!.parent, 'panel')
  // 面板里现在是标题、说明、卡片三项，间距各是各的：不再用一大段间距给文字留位置
  assert.deepEqual(inferLayout(host)!.flow, ['title', 'note', 'cards']); assert.deepEqual(inferLayout(host)!.gap, [20, 86, 44])
  assert.deepEqual(inferLayout(module)!.pinned, ['tag'])
  // 骨架里说明文字不再是定位
  const page = buildSkeleton(root, { assets: new Map(), whole: new Map() })
  const find = (element: typeof page, id: string): typeof page | undefined => element.id === id ? element : element.children.map(child => find(child, id)).find(Boolean)
  assert.ok(!find(page, 'note')!.decls.some(([property, value]) => property === 'position' && value === 'absolute'))
  assert.ok(find(page, 'tag')!.decls.some(([property, value]) => property === 'position' && value === 'absolute'))
  // 再跑一遍不再动
  assert.deepEqual(adoptOverlays(root), [])

  // 面板整个是一张节点整图：里面不排版，不往里挂
  const whole = linked(make('root', 'frame', [0, 0, 750, 700], [make('module', 'group', [0, 0, 750, 650], [panel(), tag(), note()])]))
  assert.deepEqual(adoptOverlays(whole, new Set(['panel'])), [])

  // 并排的两张卡都是面板的同级：一起归进去成一行
  const board = () => make('board', 'group', [0, 0, 702, 729], [make('board-bg', 'vector', [0, 0, 702, 729]), text('heading', [182, 10, 338, 60], '獎品')])
  const card = (id: string, x: number) => make(id, 'frame', [x, 435, 269, 239], [text(id + '-text', [x + 20, 455, 200, 40], id)])
  const top = make('top', 'frame', [75, 95, 552, 300], [text('top-text', [95, 115, 300, 40], 'TOP 1')])
  const pair = linked(make('root', 'frame', [0, 0, 750, 800], [make('module', 'group', [0, 0, 702, 729], [board(), top, card('left', 75), card('right', 390)])]))
  assert.deepEqual(adoptOverlays(pair).map(item => item.node), ['top', 'left', 'right'])
  const flow = inferLayout(pair.children![0]!.children![0]!)!.flow!
  assert.deepEqual(flow.map(item => typeof item === 'string' ? item : 'row' in item ? item.row : 'pile'), ['heading', 'top', ['left', 'right']])
  // 其中一张伸出了面板：这一排都不动，不把一行拆散
  const split = linked(make('root', 'frame', [0, 0, 750, 800], [make('module', 'group', [0, 0, 750, 729], [board(), card('left', 75), card('right', 470)])]))
  assert.deepEqual(adoptOverlays(split), [])
})

/** 纯色图，可以带几块别的颜色。 */
const solid = (width: number, height: number, color: [number, number, number], ...patches: { x: number; y: number; width: number; height: number; color: [number, number, number] }[]) => {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) { data[i * 4] = color[0]; data[i * 4 + 1] = color[1]; data[i * 4 + 2] = color[2]; data[i * 4 + 3] = 255 }
  for (const patch of patches) for (let y = patch.y; y < patch.y + patch.height; y += 1) for (let x = patch.x; x < patch.x + patch.width; x += 1) { const i = (y * width + x) * 4; data[i] = patch.color[0]; data[i + 1] = patch.color[1]; data[i + 2] = patch.color[2] }
  return { width, height, data }
}

test('比对：骨架里是一张节点整图的节点，页面上又往里叠了文字或图层的算失败', async t => {
  const root = await temporaryRoot(t)
  await put(root, 'docs/design/layout-skeleton.vue', '<template>\n  <main data-design="1:1">\n    <img data-design="1:2" class="w-[340px]" src="/design/1-1/whole/1-2.png">\n    <div data-design="1:5"><img data-design="1:6" src="/design/1-1/1-6.png"><span data-design="1:7">說明</span></div>\n  </main>\n</template>')
  const spec = [
    { id: '1:2', name: '按钮', tag: 'div', width: 340, height: 96 },
    { id: '1:3', name: '按钮文字', tag: 'span', text: '開啟1次', parent: '1:2' },
    { id: '1:5', name: '图文', tag: 'div' }, { id: '1:6', name: '图', tag: 'img', bitmap: 'image', parent: '1:5' }, { id: '1:7', name: '說明', tag: 'span', text: '說明', parent: '1:5' },
  ]
  const manifest = { schemaVersion: 1, generatedAt: '', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '页面', width: 750, height: 1000, html: '' }, selection: { rule: '', maxBlocks: 10 }, variables: { status: 'ok' }, pending: [],
    wholeImages: [{ nodeId: '1:2', name: '按钮', status: 'ok', image: '.mastergo/export/whole/1-2.png', reason: 'recommended' }],
    layoutPlan: { path: 'docs/design/layout-plan.md', preview: '', census: { flex: 1, stack: 0, row: 0, grid: 0, overlay: 0 }, skeleton: 'docs/design/layout-skeleton.vue' },
    blocks: [{ nodeId: '1:2', name: '按钮', tag: 'div', depth: 1, index: 1, dir: '.mastergo/export/1-2', assets: [], status: 'ok', width: 340, height: 96, spec }] } as unknown as Manifest
  const node = (extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x: 0, y: 0, width: 340, height: 96 }, styles: { position: 'static' }, ...extra })
  const picture = { src: 'http://localhost:3000/design/1-1/whole/1-2.png', naturalWidth: 680, naturalHeight: 192, objectFit: 'fill' }
  const others = { '1:5': node({ around: { images: ['1-6.png'], text: '說明', marked: 2 } }), '1:6': node({ wholeImage: true }), '1:7': node({ text: '說明' }) }
  const run = (button: MeasuredNode) => runCompare({ root, manifest, url: 'http://localhost:3000/', measurer: async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(item => ({ nodeId: item.nodeId, nodes: { '1:2': button, ...others } })) }), round: 1, library: 'none' })
  const stacked = (result: Awaited<ReturnType<typeof run>>) => result.differences.filter(item => item.field === 'whole-image')
  // 照骨架写：一张图，没有别的
  assert.deepEqual(stacked(await run(node({ wholeImage: true, image: picture }))), [])
  // 包进了 button、读屏文字在 aria-label 里：元素里仍然只有这张图
  assert.deepEqual(stacked(await run(node({ image: picture, wholeImage: true }))), [])
  // 并进旧页面：图还在，旧写法里的文字和图标也在
  const doubled = await run(node({ image: picture, text: '開啟1次', around: { images: ['1-2.png', 'icon.png'], text: '開啟1次', marked: 2 } }))
  assert.equal(stacked(doubled).length, 1)
  const item = stacked(doubled)[0]!
  assert.equal(item.node, '1:2'); assert.equal(item.level, 'fail')
  assert.match(item.expected, /节点整图（1-2\.png）/); assert.match(item.actual, /又叠着文字「開啟1次」和 2 个带 data-design 的子元素/); assert.match(item.actual, /只留那张图/)
  assert.deepEqual(doubled.summary.blocking, [{ field: 'whole-image', count: 1 }])
  assert.equal(doubled.ready, false)
  // 普通的图文容器（骨架里不是整图）带着文字：不相干
  assert.ok(!stacked(doubled).some(entry => entry.node === '1:5'))
  // 没用那张整图、整个照别的写法做的：这一项不管，交给像素与逐项比对
  assert.deepEqual(stacked(await run(node({ text: '開啟1次', around: { images: ['icon.png'], text: '開啟1次', marked: 1 } }))), [])
})

test('比对：拿骨架的画面当基线，页面上比骨架差得多的区块点名、让它从骨架搬回来', async t => {
  const root = await temporaryRoot(t)
  const paper: [number, number, number] = [250, 240, 230], orange: [number, number, number] = [240, 120, 20], blue: [number, number, number] = [20, 60, 200]
  // 设计稿：两个色块；骨架把第一块画对了、第二块没画出来；页面把第一块改坏了，第二块同样没有
  const design = solid(200, 300, paper, { x: 20, y: 40, width: 160, height: 80, color: orange }, { x: 20, y: 180, width: 160, height: 80, color: blue })
  await mkdir(join(root, '.mastergo/export/00-root'), { recursive: true }); await mkdir(join(root, 'docs/design/self-check'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/00-root/page.png'), encodePng(design))
  await writeFile(join(root, 'docs/design/self-check/skeleton.png'), encodePng(solid(200, 300, paper, { x: 20, y: 40, width: 160, height: 80, color: orange })))
  await put(root, 'docs/design/layout-skeleton.vue', '<template>\n  <main data-design="0:1">\n    <section data-design="1:1"></section>\n    <section data-design="1:2"></section>\n  </main>\n</template>')
  const block = (nodeId: string, name: string, y: number) => ({ nodeId, name, tag: 'div', depth: 1, descendants: 0, instances: 0, index: 1, dir: '.mastergo/export/' + nodeId.replace(':', '-'), assets: [], status: 'ok', durationMs: 1, width: 160, height: 80, spec: [{ id: nodeId, tag: 'div', width: 160, height: 80, pageBox: [20, y, 160, 80] }] })
  const manifest = (selfCheck: boolean) => ({ schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '1:0', nodeId: '0:1' },
    root: { nodeId: '0:1', name: '主会场', width: 200, height: 300, html: '.mastergo/export/00-root/root.html', screenshot: { path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' } },
    selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 }, blocks: [block('1:1', '獎品', 40), block('1:2', '分享', 180)],
    layoutPlan: { path: 'docs/design/layout-plan.md', preview: '', census: { flex: 1, stack: 0, row: 0, grid: 0, overlay: 0 }, skeleton: 'docs/design/layout-skeleton.vue', ...(selfCheck ? { selfCheck: { status: 'ok', similarity: 0.9, checked: 2, image: 'docs/design/self-check/skeleton.png' } } : {}) },
    variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 }, signals: [], anomalies: [] }) as unknown as Manifest
  const measurer = (page: ReturnType<typeof solid>) => async (job: MeasureJob): Promise<MeasureResult> => ({
    warnings: [], blocks: [{ nodeId: '1:1', nodes: { '1:1': { rect: { x: 20, y: 40, width: 160, height: 80 } } } }, { nodeId: '1:2', nodes: { '1:2': { rect: { x: 20, y: 180, width: 160, height: 80 } } } }],
    ...(job.pageShot ? { pageShot: { image: encodePng(page), root: { x: 0, y: 0, width: 200, height: 300 } } } : {}),
  })
  const broken = solid(200, 300, paper)
  const result = await runCompare({ root, manifest: manifest(true), url: 'http://localhost:3000/', measurer: measurer(broken), round: 1, library: 'none' })
  assert.equal(result.page!.baseline!.similarity, Math.round((1 - 12800 / 60000) * 1000) / 1000)
  // 只点第一块：第二块骨架自己也没画对，不是改坏的
  assert.deepEqual(result.page!.baseline!.regressed.map(item => [item.nodeId, item.skeleton, item.page]), [['1:1', 0, 1]])
  const regress = result.differences.filter(item => item.field === 'skeleton-regress')
  assert.deepEqual(regress.map(item => item.node), ['1:1'])
  assert.equal(regress[0]!.level, 'fail')
  assert.match(regress[0]!.actual, /把页面骨架 docs\/design\/layout-skeleton\.vue:3 里 data-design="1:1" 这一整段原样搬回来/)
  assert.match(regress[0]!.actual, /对照图 docs\/design\/compare\/baseline-1-1\.png/)
  assert.ok((await readFile(join(root, result.page!.baseline!.regressed[0]!.image!))).length > 100)
  assert.match(result.next, /页面骨架对着同一张设计稿的相似度是 0\.787，页面现在是 0\.573：页面比它的起点还差/)
  assert.match(result.next, /獎品（1:1，骨架 0% → 页面 100%）/)
  // 页面和骨架一样好：不提基线
  const same = await runCompare({ root, manifest: manifest(true), url: 'http://localhost:3000/', measurer: measurer(solid(200, 300, paper, { x: 20, y: 40, width: 160, height: 80, color: orange })), round: 2, library: 'none' })
  assert.deepEqual(same.page!.baseline!.regressed, []); assert.ok(!same.differences.some(item => item.field === 'skeleton-regress')); assert.doesNotMatch(same.next, /页面比它的起点还差/)
  // 预读没有做骨架自检：没有基线，其余照常
  const none = await runCompare({ root, manifest: manifest(false), url: 'http://localhost:3000/', measurer: measurer(broken), round: 3, library: 'none' })
  assert.equal(none.page!.baseline, undefined); assert.ok(none.differences.some(item => item.field === 'page-pixel'))
})

test('还原方案交代已有页面；还原说明交代旧文件去了哪、整图节点里不要再叠东西', () => {
  const manifest = { schemaVersion: 1, generatedAt: '2026-12-10T00:00:00.000Z', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '圣诞活动', width: 375, height: 4091, html: '' }, blocks: [], pending: [],
    layoutPlan: { path: 'docs/design/layout-plan.md', preview: 'docs/design/layout-plan.html', census: { flex: 12, stack: 3, row: 4, grid: 1, overlay: 2 }, skeleton: 'docs/design/layout-skeleton.vue', outline: ['- 页面「圣诞活动」'] } } as unknown as Manifest
  const project = { framework: 'Nuxt', dependencies: { nuxt: '^4.0.0', '@nuxtjs/tailwindcss': '^6.0.0' } }
  const unit = { unit: 'rpx', factor: 2, designWidth: 375, proposed: false } as const
  const fresh = restoreBrief({ manifest, project, unit, plain: true }).markdown
  assert.doesNotMatch(fresh, /已有页面/)
  const again = restoreBrief({ manifest, project, unit, plain: true, previous: { page: 'app/pages/christmas.vue', parts: ['app/components/christmas/Hero.vue', 'app/components/christmas/Tabs.vue'], shared: ['app/components/christmas/Share.vue'] } }).markdown
  assert.match(again, /### 四、已有页面/)
  assert.match(again, /页面 `app\/pages\/christmas\.vue`，另有 2 个从它拆出去的文件/)
  assert.match(again, /按\*\*整页重做\*\*处理/); assert.match(again, /备份到 `docs\/design\/backup\/` 下/); assert.match(again, /不在旧页面上修补/)
  assert.match(again, /有 1 个带这张稿节点标记的文件还被别的文件引用着（`app\/components\/christmas\/Share\.vue`）：不动它们/)
  assert.match(again, /回复「保留旧页面」/)
  assert.ok(again.indexOf('### 四、已有页面') < again.indexOf('以上没有问题请回复「确认」'))
  assert.match(workspaceInstructions, /overwrite=false/); assert.match(workspaceInstructions, /needs=overwrite/)

  const brief = { layout: { skeleton: 'docs/design/layout-skeleton.vue', outline: [] }, slices: { path: 'docs/design/slices.md', pending: [], whole: 1, bitmap: 2, vector: 3 }, conventions: { framework: 'Nuxt 4', styles: 'Tailwind', components: '每个区块一个组件', unit: 'rpx（稿面 1px = 2rpx）' }, markdown: '' }
  const input = { request: '还原', rootId: '1:1', brief: brief as never, unit: { unit: 'rpx' }, imageInput: 'unsupported' as const, hasSkeleton: true, placed: { dir: 'public/design/1-1', base: '/design/1-1', files: 6, missing: [] } }
  const redone = restorePrompt({ ...input, page: { path: 'app/pages/christmas.vue', written: true, replaced: 'docs/design/backup/20261210-090507/app/pages/christmas.vue' }, retired: { backup: 'docs/design/backup/20261210-090507', files: ['app/pages/christmas.vue', 'app/components/christmas/Hero.vue'], shared: ['app/components/christmas/Share.vue'] } })
  assert.match(redone, /1\. 页面已经由工作室重新写好：app\/pages\/christmas\.vue/)
  assert.match(redone, /上次还原的 2 个文件（app\/pages\/christmas\.vue、app\/components\/christmas\/Hero\.vue）已经备份到 docs\/design\/backup\/20261210-090507\//)
  assert.match(redone, /不要把里面的模板、样式搬回新页面/)
  assert.match(redone, /app\/components\/christmas\/Share\.vue 也带着这张稿的节点标记，但别的文件还在引用，工作室没有动/)
  // 整图节点：每一份还原说明里都有，uni-app 没有 button / a
  assert.match(redone, /不要再往里叠文字或图层（切图上的字会出现两遍）/); assert.match(redone, /整个包进 button \/ a/)
  const first = restorePrompt({ ...input, page: { path: 'app/pages/christmas.vue', written: true } })
  assert.match(first, /1\. 页面已经由工作室写好：/); assert.doesNotMatch(first, /整页重做/)
  // 用户选了保留旧页面：整段替换，同一个节点只留一种写法
  const kept = restorePrompt({ ...input, page: { path: 'app/pages/christmas.vue', written: false, reason: 'exists' } })
  assert.match(kept, /这次保留它、在它上面修改/); assert.match(kept, /同一个节点只留一种写法，不要新旧各留一半/); assert.match(kept, /带 overwrite=true，不要自己覆盖/)
})
