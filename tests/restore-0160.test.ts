/**
 * 0.16.0 的回归：看图验收。
 * 整页比对之后，差异最集中的几个区域各出一张「左设计稿、右页面」的对照图，交给会话里的看图工具；
 * 视觉模型的结论接在对应区块的像素差异说明后面，不改实测的失败数。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyVisualAudit, decodePng, encodePng, runCompare, type CompareResult, type Image, type MeasureJob, type MeasureResult } from '../studios/design/src/compare.ts'
import { densestRows, describeVisualFindings, pairImage, parseVisualAnswer, pickVisualRegions, runVisualAudit, visualQuestion, type VisualFinding, type VisualTile } from '../studios/design/src/visualAudit.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import type { Manifest } from '../studios/design/src/reader.ts'

async function temporaryRoot(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'visual-audit-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
type Color = [number, number, number]
/** 纯色图，可以带几个别的颜色的矩形。 */
function solid(width: number, height: number, base: Color, patches: { x: number; y: number; width: number; height: number; color: Color }[] = []): Image {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const patch = patches.find(item => x >= item.x && x < item.x + item.width && y >= item.y && y < item.y + item.height), color = patch ? patch.color : base, o = (y * width + x) * 4
    data[o] = color[0]; data[o + 1] = color[1]; data[o + 2] = color[2]; data[o + 3] = 255
  }
  return { width, height, data }
}
const pixel = (image: Image, x: number, y: number) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)]

test('挑区域：不一致比例与面积够大的才看，按不一致的像素量排，父子重叠的不重复看，最多三块', () => {
  const region = (name: string, x: number, y: number, width: number, height: number, ratio: number) => ({ name, x, y, width, height, ratio })
  const picked = pickVisualRegions([
    region('小图标', 0, 0, 40, 40, 0.9),            // 面积不够
    region('轻微', 0, 100, 400, 400, 0.2),           // 比例不够
    region('卡片', 0, 600, 300, 200, 0.5),           // 30000
    region('卡片里的图', 20, 620, 200, 150, 0.9),    // 27000，和卡片大半重叠
    region('头图', 0, 0, 750, 400, 0.3),             // 90000
    region('按钮', 400, 900, 200, 80, 0.8),          // 12800
    region('页脚', 0, 1200, 750, 100, 0.26),         // 19500
  ])
  assert.deepEqual(picked.map(item => item.name), ['头图', '卡片', '页脚'])
  assert.deepEqual(pickVisualRegions([region('唯一', 0, 0, 100, 100, 0.5)]).map(item => item.name), ['唯一'])
})

test('区域太高时取差异最密的一段；对照图左设计稿右页面，中间一条竖线', () => {
  // 10 列 × 100 行，第 70–79 行整行不一致
  const mask = new Uint8Array(10 * 100); for (let row = 70; row < 80; row += 1) mask.fill(1, row * 10, row * 10 + 10)
  assert.equal(densestRows(mask, 10, 0, 0, 10, 100, 100), 0)
  const offset = densestRows(mask, 10, 0, 0, 10, 100, 30)
  assert.ok(offset >= 50 && offset <= 70, '取到的一段应当盖住第 70–79 行，实际从 ' + offset + ' 开始')
  const pair = pairImage(solid(20, 10, [255, 0, 0]), solid(20, 14, [0, 0, 255]))
  assert.deepEqual([pair.width, pair.height], [56, 14])
  assert.deepEqual(pixel(pair, 5, 5), [255, 0, 0]); assert.deepEqual(pixel(pair, 40, 5), [0, 0, 255])
  assert.deepEqual(pixel(pair, 27, 5), [40, 40, 40])          // 分隔线
  assert.deepEqual(pixel(pair, 5, 12), [255, 255, 255])       // 左半比右半矮，空处是白的
})

test('解析回答：套了代码块、前后带话都认；后端故障与格式不对分开', () => {
  const fenced = parseVisualAnswer('好的，对比如下：\n```json\n{"same": false, "differences": [{"kind": "missing", "what": "右上角的关闭按钮", "design": "白色叉号", "page": "空的"}, {"kind": "weird", "what": "标题"}, {"kind": "text", "what": ""}]}\n```')
  assert.deepEqual(fenced, { same: false, findings: [{ kind: 'missing', what: '右上角的关闭按钮', design: '白色叉号', page: '空的' }, { kind: 'other', what: '标题' }] })
  assert.deepEqual(parseVisualAnswer('{"same": true, "differences": []}'), { same: true, findings: [] })
  // 最多留六条
  const many = parseVisualAnswer(JSON.stringify({ same: false, differences: Array.from({ length: 9 }, (_, index) => ({ kind: 'color', what: '色块 ' + index })) }))
  assert.equal('findings' in many && many.findings.length, 6)
  // 看图工具自己的故障结果：后端的问题
  assert.deepEqual(parseVisualAnswer('{"ok": false, "code": "VISION_RATE_LIMITED", "message": "429"}'), { failed: 'VISION_RATE_LIMITED', backend: true })
  // 没按约定回答：只是这一块没看成
  const prose = parseVisualAnswer('两张图看起来差不多。')
  assert.ok('failed' in prose && !prose.backend && /不是约定的 JSON/.test(prose.failed))
  const other = parseVisualAnswer('{"summary": "差不多"}')
  assert.ok('failed' in other && !other.backend)
  assert.equal(describeVisualFindings([{ kind: 'missing', what: '关闭按钮', design: '白色叉号', page: '空的' }, { kind: 'image', what: '奖品图' }]), '1) 页面上缺少：关闭按钮（稿面 白色叉号；页面 空的）；2) 图片不是同一张：奖品图')
  assert.match(visualQuestion('奖品  区'), /同一个区域「奖品 区」/); assert.match(visualQuestion('x'), /只回一个 JSON 对象/)
})

test('逐块看图：图没变就沿用上一轮；后端故障后不再试后面的；回答格式不对只跳过那一块', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design/compare'), { recursive: true })
  const tiles: VisualTile[] = ['a', 'b', 'c'].map((id, index) => ({ nodeId: '1:' + id, name: '区块' + id, image: 'docs/design/compare/visual-' + id + '.png', ratio: 0.5 - index * 0.1 }))
  for (const [index, tile] of tiles.entries()) await writeFile(join(root, tile.image), encodePng(solid(8, 8, [index * 40, 0, 0])))
  const cache = new Map<string, { same: boolean; findings: VisualFinding[] }>()
  const asked: string[] = []
  const answer = (text: (image: string) => string) => async (image: string, question: string) => { asked.push(image.replace(/\\/g, '/').split('/').pop()!); assert.match(question, /左半是设计稿/); return text(image) }
  // 第一轮：a 有一处不同，b 没按约定回答，c 看不出不同
  const first = await runVisualAudit(root, tiles, answer(image => image.endsWith('visual-a.png') ? '{"same":false,"differences":[{"kind":"missing","what":"关闭按钮"}]}' : image.endsWith('visual-b.png') ? '看不清' : '{"same":true,"differences":[]}'), { cache })
  assert.equal(first.status, 'done'); assert.equal(first.backendDown, undefined)
  assert.deepEqual(first.tiles.map(tile => [tile.nodeId, tile.findings.length, tile.same, !!tile.error]), [['1:a', 1, false, false], ['1:b', 0, undefined, true], ['1:c', 0, true, false]])
  assert.match(first.note!, /看了 2 块差异最大的区域，指出 1 处不同/); assert.match(first.note!, /不是实测/)
  // 第二轮：a、c 的图没变，直接沿用，只重新问 b；这次后端限流
  asked.length = 0
  const second = await runVisualAudit(root, tiles, answer(() => '{"ok":false,"code":"VISION_RATE_LIMITED"}'), { cache })
  assert.deepEqual(asked, ['visual-b.png'])
  assert.deepEqual(second.tiles.map(tile => !!tile.cached), [true, false, true]); assert.equal(second.backendDown, 'VISION_RATE_LIMITED'); assert.equal(second.status, 'done')
  // 一块都没看成：说明原因，后面的不再尝试
  asked.length = 0
  const down = await runVisualAudit(root, tiles, async image => { asked.push(image); throw new Error('vision backends unavailable') }, { cache: new Map() })
  assert.equal(down.status, 'unavailable'); assert.equal(asked.length, 1); assert.equal(down.backendDown, 'vision backends unavailable')
  assert.match(down.note!, /看图验收没有做成：vision backends unavailable/)
  assert.deepEqual(down.tiles.map(tile => tile.error), ['vision backends unavailable', 'vision backends unavailable', 'vision backends unavailable'])
  // 时间用完：不再发起调用
  const late = await runVisualAudit(root, tiles, async () => '{"same":true,"differences":[]}', { cache: new Map(), budgetMs: 1000 })
  assert.equal(late.status, 'unavailable'); assert.match(late.tiles[0]!.error!, /看图时间用完了/)
})

const manifestOf = (screenshot: unknown) => ({
  schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '1:0', nodeId: '0:1' },
  root: { nodeId: '0:1', name: '活动页', width: 200, height: 300, html: '.mastergo/export/00-root/root.html', screenshot },
  selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 },
  blocks: [
    { nodeId: '1:1', name: '奖品卡', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 1, dir: '.mastergo/export/01', assets: [], status: 'ok', durationMs: 1, width: 120, height: 60, spec: [{ id: '1:1', tag: 'div', width: 120, height: 60, pageBox: [20, 100, 120, 60] }] },
    { nodeId: '1:2', name: '说明', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 2, dir: '.mastergo/export/02', assets: [], status: 'ok', durationMs: 1, width: 160, height: 30, spec: [{ id: '1:2', tag: 'div', width: 160, height: 30, pageBox: [20, 220, 160, 30] }] },
  ],
  variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 }, signals: [], anomalies: [],
}) as unknown as Manifest

test('整页比对：有画布原图时给差异集中的区块出对照图；看图结论接在像素差异后面，不改失败数', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, '.mastergo/export/00-root'), { recursive: true })
  // 稿面上奖品卡是橙色的，页面上没画出来；说明区两边一样
  await writeFile(join(root, '.mastergo/export/00-root/page.png'), encodePng(solid(200, 300, [250, 240, 230], [{ x: 20, y: 100, width: 120, height: 60, color: [240, 120, 20] }, { x: 20, y: 220, width: 160, height: 30, color: [30, 30, 30] }])))
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => ({
    warnings: [], blocks: [{ nodeId: '1:1', nodes: { '1:1': { rect: { x: 20, y: 100, width: 120, height: 60 } } } }, { nodeId: '1:2', nodes: { '1:2': { rect: { x: 20, y: 220, width: 160, height: 30 } } } }],
    ...(job.pageShot ? { pageShot: { image: encodePng(solid(200, 300, [250, 240, 230], [{ x: 20, y: 220, width: 160, height: 30, color: [30, 30, 30] }])), root: { x: 0, y: 0, width: 200, height: 300 } } } : {}),
  })
  const compare = () => runCompare({ root, manifest: manifestOf({ path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' }), url: 'http://localhost:3000/', measurer, round: 1 })
  const result = await compare()
  assert.deepEqual(result.page!.visualTiles, [{ nodeId: '1:1', name: '奖品卡', image: 'docs/design/compare/visual-1-1.png', ratio: 1 }])
  // 对照图：区域四周各留 8px，左半是稿面（橙色），右半是页面（底色）
  const tile = decodePng(await readFile(join(root, 'docs/design/compare/visual-1-1.png')))
  assert.deepEqual([tile.width, tile.height], [136 * 2 + 16, 76])
  assert.deepEqual(pixel(tile, 60, 40), [240, 120, 20]); assert.deepEqual(pixel(tile, 136 + 16 + 60, 40), [250, 240, 230])
  // 看图结论接在这一块的像素差异后面；级别与失败数不变
  const failures = result.summary.failures, before = result.differences.find(item => item.field === 'page-pixel' && item.node === '1:1')!.actual
  applyVisualAudit(result, { status: 'done', note: '看了 1 块', tiles: [{ ...result.page!.visualTiles![0]!, same: false, findings: [{ kind: 'missing', what: '橙色的奖品卡片', design: '橙色圆角卡片', page: '空白' }] }] })
  const after = result.differences.find(item => item.field === 'page-pixel' && item.node === '1:1')!
  assert.equal(after.actual, before + '。看图验收（视觉模型对照 docs/design/compare/visual-1-1.png 左右两半的判断，用来定位，不是实测）：1) 页面上缺少：橙色的奖品卡片（稿面 橙色圆角卡片；页面 空白）')
  assert.equal(after.level, 'fail'); assert.equal(result.summary.failures, failures); assert.equal(result.page!.visual!.status, 'done')
  assert.ok(!result.differences.some(item => item.field === 'visual'))
  // 视觉模型看不出不同：说明这一块的像素差多半是噪音，排后面
  const quiet = await compare()
  applyVisualAudit(quiet, { status: 'done', tiles: [{ ...quiet.page!.visualTiles![0]!, same: true, findings: [] }] })
  assert.match(quiet.differences.find(item => item.field === 'page-pixel' && item.node === '1:1')!.actual, /没有看出明显不同，这一块的像素差多半来自字体渲染或细小偏移，排在其他差异后面处理$/)
  // 没看成的那一块不留任何说法；对不上像素差异的结论单列成一条提示
  const failed = await compare(), untouched = failed.differences.find(item => item.field === 'page-pixel' && item.node === '1:1')!.actual
  applyVisualAudit(failed, { status: 'unavailable', note: '看图验收没有做成', tiles: [{ ...failed.page!.visualTiles![0]!, findings: [], error: '超时' }, { nodeId: '9:9', name: '别处', image: 'x.png', ratio: 0.3, findings: [{ kind: 'extra', what: '多了一条横线' }] }] })
  assert.equal(failed.differences.find(item => item.field === 'page-pixel' && item.node === '1:1')!.actual, untouched)
  const extra = failed.differences.find(item => item.field === 'visual')!
  assert.equal(extra.level, 'hint'); assert.equal(extra.node, '9:9'); assert.match(extra.actual, /页面上多出：多了一条横线/)
})

test('只比部分区块、或没有画布原图时不出对照图', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, '.mastergo/export/00-root'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/00-root/page.png'), encodePng(solid(200, 300, [250, 240, 230], [{ x: 20, y: 100, width: 120, height: 60, color: [240, 120, 20] }])))
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(block => ({ nodeId: block.nodeId, nodes: { [block.nodeId]: { rect: { x: 20, y: 100, width: 120, height: 60 } } } })), ...(job.pageShot ? { pageShot: { image: encodePng(solid(200, 300, [250, 240, 230])), root: { x: 0, y: 0, width: 200, height: 300 } } } : {}) })
  const partial: CompareResult = await runCompare({ root, manifest: manifestOf({ path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' }), url: 'http://localhost:3000/', measurer, round: 1, only: ['1:1'] })
  assert.equal(partial.page?.visualTiles, undefined)
  const none = await runCompare({ root, manifest: manifestOf({ status: 'failed', note: '截图失败' }), url: 'http://localhost:3000/', measurer, round: 1 })
  assert.equal(none.page?.visualTiles, undefined)
})

test('还原说明：交代看图验收的结论怎么用', () => {
  const brief = { layout: { skeleton: 'docs/design/layout-skeleton.vue', outline: [] }, slices: { path: 'docs/design/slices.md', pending: [], whole: 1, bitmap: 2, vector: 3 }, conventions: { framework: 'Nuxt 4', styles: 'Tailwind', components: '每个区块一个组件', unit: 'rpx' }, markdown: '' }
  const text = restorePrompt({ request: '还原', rootId: '1:1', brief: brief as never, unit: { unit: 'rpx' }, imageInput: 'unsupported', hasSkeleton: true })
  assert.match(text, /工作室会在比对后自己把差异最大的几块交给看图工具/); assert.match(text, /不用你再调看图工具看同一处/); assert.match(text, /page\.visual\.note/)
})
