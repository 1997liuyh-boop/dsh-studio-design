/**
 * 0.18.0 的回归：拿同一张真实稿和「看截图写页面」的做法并排比出来的两类问题。
 * 一是骨架把稿面标着左对齐的多行文字写成了居中——容器左右留着一样的内边距、文字撑满中间，被当成了「居中」；
 * 二是看图验收只看「大半都不对的区块」，大区块里只错一处（首屏大标题错位）时轮不到它。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { designTree, parseDsl, type DesignTreeNode } from '../studios/design/src/designDsl.ts'
import { buildSkeleton, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { flexOf } from '../studios/design/src/layoutDocument.ts'
import { applyVisualAudit, decodePng, encodePng, runCompare, type Image, type MeasureJob, type MeasureResult } from '../studios/design/src/compare.ts'
import { hotBands } from '../studios/design/src/visualAudit.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import type { Manifest } from '../studios/design/src/reader.ts'

type Node = DesignTreeNode
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const linked = (node: Node, parent?: string): Node => { if (parent) node.parent = parent; for (const child of node.children ?? []) linked(child, node.id); return node }
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const paragraph = (id: string, box: [number, number, number, number], extra: Partial<Node> = {}) => make(id, 'text', box, undefined, { text: '活動結束後，將於 FB/IG 共抽選 20 位參與者，每人各發放 500 日元代購積分', runs: [{ text: '活動結束後，將於 FB/IG 共抽選 20 位參與者，每人各發放 500 日元代購積分', family: 'PingFang HK', size: 26, lineHeight: '40' }], textMode: 'auto-height', ...extra })

test('交叉轴对齐的推断从内边距里面算：左右留着一样的内边距、子项撑满中间，不是居中', () => {
  // 真实稿的形状：容器 602 宽、内边距 0 16，文字 570 宽撑满
  const padded = linked(make('box', 'frame', [0, 0, 602, 80], [paragraph('copy', [16, 0, 570, 80])], { flex: { flexDirection: 'column', padding: '0px 16px' } }))
  assert.equal(flexOf(padded).align, undefined)
  // 内边距之外还各空着一截、又正好在中间：这才是居中
  const centred = linked(make('box2', 'frame', [0, 0, 602, 80], [make('badge', 'frame', [201, 0, 200, 80])], { flex: { flexDirection: 'column', padding: '0px 16px' } }))
  assert.equal(flexOf(centred).align, 'center')
  // 没有内边距、子项居中：照旧
  const bare = linked(make('box3', 'frame', [0, 0, 602, 80], [make('badge3', 'frame', [201, 0, 200, 80])], { flex: { flexDirection: 'column' } }))
  assert.equal(flexOf(bare).align, 'center')
  // 横排容器看上下的内边距
  const row = linked(make('row', 'frame', [0, 0, 300, 60], [make('a', 'frame', [0, 10, 100, 40]), make('b', 'frame', [100, 10, 100, 40])], { flex: { flexDirection: 'row', padding: '10px 0px' } }))
  assert.equal(flexOf(row).align, undefined)
})

test('稿面标了左对齐的多行文字：容器把它居中摆放，行内仍然靠左', () => {
  // 设计数据里的 left 记成 textLeft，其余对齐方式照旧
  const raw = { styles: { font_a: { value: { family: 'PingFang HK', size: 26, style: '{"fontStyle":"Medium"}', decoration: 'none', case: 'none', lineHeight: '40', letterSpacing: 'auto' } } }, nodes: [{ type: 'FRAME', id: '1:1', name: '页面', layoutStyle: { width: 750, height: 300, relativeX: 0, relativeY: 0 }, children: [
    { type: 'TEXT', id: '1:2', name: '左', layoutStyle: { width: 570, height: 80, relativeX: 16, relativeY: 0 }, text: [{ text: '第一行第二行', font: 'font_a' }], textAlign: 'left', textMode: 'auto-height' },
    { type: 'TEXT', id: '1:3', name: '中', layoutStyle: { width: 570, height: 80, relativeX: 16, relativeY: 100 }, text: [{ text: '第一行第二行', font: 'font_a' }], textAlign: 'center', textMode: 'auto-height' },
  ] }] }
  const tree = designTree(parseDsl(JSON.stringify(raw))!)
  const byId = tree.nodes
  assert.equal(byId.get('1:2')!.textLeft, true); assert.equal(byId.get('1:2')!.textAlign, undefined)
  assert.equal(byId.get('1:3')!.textLeft, undefined); assert.equal(byId.get('1:3')!.textAlign, 'center')

  // 列容器写明了居中对齐，里面一段撑满的左对齐文字：不写 text-align，自己声明拉伸
  const column = (copy: Node) => buildSkeleton(linked(make('root', 'frame', [0, 0, 750, 400], [
    make('card', 'frame', [75, 0, 600, 200], [make('icon', 'frame', [325, 0, 100, 100], undefined, { fill: '#F00' }), copy], { flex: { flexDirection: 'column', alignItems: 'center', gap: '20px' } }),
  ], { flex: { flexDirection: 'column', alignItems: 'center' } })), { assets: new Map(), whole: new Map() })
  const left = find(column(paragraph('copy', [75, 120, 600, 80], { textLeft: true })), 'copy')!
  assert.equal(value(left, 'text-align'), undefined); assert.equal(value(left, 'align-self'), 'stretch')
  // 设计数据没标对齐方式的，仍按容器的居中推断
  const unknown = find(column(paragraph('copy', [75, 120, 600, 80])), 'copy')!
  assert.equal(value(unknown, 'text-align'), 'center')
  // 稿面标了居中的照写
  const stated = find(column(paragraph('copy', [75, 120, 600, 80], { textAlign: 'center' })), 'copy')!
  assert.equal(value(stated, 'text-align'), 'center')
})

async function temporaryRoot(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'visual-band-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
type Color = [number, number, number]
function solid(width: number, height: number, base: Color, patches: { x: number; y: number; width: number; height: number; color: Color }[] = []): Image {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const patch = patches.find(item => x >= item.x && x < item.x + item.width && y >= item.y && y < item.y + item.height), color = patch ? patch.color : base, o = (y * width + x) * 4
    data[o] = color[0]; data[o + 1] = color[1]; data[o + 2] = color[2]; data[o + 3] = 255
  }
  return { width, height, data }
}
const maskOf = (width: number, height: number, patches: { x: number; y: number; width: number; height: number }[]) => {
  const mask = new Uint8Array(width * height)
  for (const patch of patches) for (let y = patch.y; y < patch.y + patch.height; y += 1) for (let x = patch.x; x < patch.x + patch.width; x += 1) mask[y * width + x] = 1
  return mask
}

test('整页横段：按不一致的像素量挑最密的几段，已选区块里的不重复计，不够密的不要', () => {
  // 100×400 的页面：第 40–80 行错了一大片，第 300–320 行错了一小片
  const mask = maskOf(100, 400, [{ x: 10, y: 40, width: 80, height: 40 }, { x: 0, y: 300, width: 50, height: 20 }])
  const bands = hotBands(mask, 100, 400, 100, 3)
  assert.equal(bands.length, 2)
  assert.ok(bands[0]!.y <= 40 && bands[0]!.y + 100 >= 80); assert.equal(bands[0]!.mismatched, 3200); assert.equal(bands[0]!.ratio, 0.32)
  assert.ok(bands[1]!.y <= 300 && bands[1]!.y + 100 >= 320); assert.equal(bands[1]!.mismatched, 1000)
  // 第一片已经作为区块选中：只剩下面那一段
  const rest = hotBands(mask, 100, 400, 100, 3, [{ x: 10, y: 40, width: 80, height: 40 }])
  assert.equal(rest.length, 1); assert.equal(rest[0]!.mismatched, 1000)
  // 门槛：一段里不一致的像素不到 8% 的不看（零星的字体渲染差异）
  assert.deepEqual(hotBands(maskOf(100, 400, [{ x: 0, y: 10, width: 100, height: 7 }]), 100, 400, 100, 3), [])
  // 页面比一段矮：整页就是一段
  assert.deepEqual(hotBands(maskOf(100, 50, [{ x: 0, y: 0, width: 100, height: 25 }]), 100, 50, 100, 3), [{ y: 0, rows: 50, mismatched: 2500, ratio: 0.5 }])
  assert.deepEqual(hotBands(mask, 100, 400, 100, 0), [])
})

const manifestOf = (screenshot: unknown) => ({
  schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '1:0', nodeId: '0:1' },
  root: { nodeId: '0:1', name: '活动页', width: 200, height: 300, html: '.mastergo/export/00-root/root.html', screenshot },
  selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 },
  blocks: [
    { nodeId: '1:1', name: '首屏', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 1, dir: '.mastergo/export/01', assets: [], status: 'ok', durationMs: 1, width: 200, height: 200, spec: [{ id: '1:1', tag: 'div', width: 200, height: 200, pageBox: [0, 0, 200, 200] }] },
    { nodeId: '1:2', name: '角标', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 2, dir: '.mastergo/export/02', assets: [], status: 'ok', durationMs: 1, width: 80, height: 60, spec: [{ id: '1:2', tag: 'div', width: 80, height: 60, pageBox: [20, 230, 80, 60] }] },
  ],
  variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 }, signals: [], anomalies: [],
} as unknown as Manifest)

test('整页比对：大区块里只错一处也出对照图（整页横段），结论单列成一条', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, '.mastergo/export/00-root'), { recursive: true })
  // 稿面：首屏 200×200 里有一条深色标题（错位后两处加起来占首屏 15%，到不了四分之一）；下面的角标整块是橙色
  const title = { x: 20, y: 30, width: 100, height: 30, color: [60, 20, 10] as Color }, badge = { x: 20, y: 230, width: 80, height: 60, color: [240, 120, 20] as Color }
  await writeFile(join(root, '.mastergo/export/00-root/page.png'), encodePng(solid(200, 300, [250, 240, 230], [title, badge])))
  // 页面：标题画低了 60px，角标没画出来
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => ({
    warnings: [], blocks: [{ nodeId: '1:1', nodes: { '1:1': { rect: { x: 0, y: 0, width: 200, height: 200 } } } }, { nodeId: '1:2', nodes: { '1:2': { rect: { x: 20, y: 230, width: 80, height: 60 } } } }],
    ...(job.pageShot ? { pageShot: { image: encodePng(solid(200, 300, [250, 240, 230], [{ ...title, y: 90 }])), root: { x: 0, y: 0, width: 200, height: 300 } } } : {}),
  })
  const result = await runCompare({ root, manifest: manifestOf({ path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' }), url: 'http://localhost:3000/', measurer, round: 1 })
  const tiles = result.page!.visualTiles!
  // 角标：整块不对，照旧按区块出图；首屏：比例不够，靠整页横段被看到
  assert.deepEqual(tiles.map(tile => [tile.nodeId, tile.band ?? false]), [['1:2', false], ['1:1', true]])
  const band = tiles[1]!
  assert.equal(band.image, 'docs/design/compare/visual-band-1.png'); assert.match(band.name, /^页面第 0–300px 这一段（首屏 一带）$/)
  // 通栏的对照图：左右各是整页宽
  const image = decodePng(await readFile(join(root, band.image)))
  assert.deepEqual([image.width, image.height], [200 * 2 + 16, 300])
  // 结论单列成 field 为 visual 的一条，不计入失败数
  const failures = result.summary.failures
  applyVisualAudit(result, { status: 'done', tiles: [{ ...band, same: false, findings: [{ kind: 'position', what: '深色的标题条', design: '在上方', page: '低了一截' }] }] })
  const listed = result.differences.find(item => item.field === 'visual')!
  assert.equal(listed.node, '1:1'); assert.equal(listed.level, 'hint'); assert.match(listed.actual, /visual-band-1\.png.*位置不同：深色的标题条（稿面 在上方；页面 低了一截）/)
  assert.equal(result.summary.failures, failures)
  // 看不出不同的横段不留说法
  const quiet = await runCompare({ root, manifest: manifestOf({ path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' }), url: 'http://localhost:3000/', measurer, round: 2 })
  applyVisualAudit(quiet, { status: 'done', tiles: [{ ...quiet.page!.visualTiles![1]!, same: true, findings: [] }] })
  assert.ok(!quiet.differences.some(item => item.field === 'visual'))
})

test('还原说明：能看图的模型先看原尺寸的对照图；看图验收单列的结论要处理', () => {
  const brief = { layout: { skeleton: 'docs/design/layout-skeleton.vue', outline: [] }, slices: { path: 'docs/design/slices.md', pending: [], whole: 1, bitmap: 2, vector: 3 }, conventions: { framework: 'Nuxt 4', styles: 'Tailwind', components: '每个区块一个组件', unit: 'rpx' }, markdown: '' }
  const seeing = restorePrompt({ request: '还原', rootId: '1:1', brief: brief as never, unit: { unit: 'rpx' }, imageInput: 'supported', hasSkeleton: true })
  assert.match(seeing, /每轮先看图再改/); assert.match(seeing, /page\.visualTiles 列的对照图（原尺寸/)
  const blind = restorePrompt({ request: '还原', rootId: '1:1', brief: brief as never, unit: { unit: 'rpx' }, imageInput: 'unsupported', hasSkeleton: true })
  assert.match(blind, /你看不了图/); assert.match(blind, /整页里不一致像素最密的几段/); assert.match(blind, /field 为 visual 的是例外/)
})
