/**
 * 每次还原完都要有对比效果图：画布的整页截图拿到了就用它，没拿到用工作室按设计数据渲染的参考页兜底。
 * 以及截图文件名带括号、空格时路径照样认得出来（「已在队伍（队长视角）」那次真实预读就是栽在这里）。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodePng, runCompare, type MeasureJob, type MeasureResult } from '../studios/design/src/compare.ts'
import { parseExportResult, parseScreenshotResult, type Manifest } from '../studios/design/src/reader.ts'
import { summarizeFidelity, type Fidelity } from '../studios/design/src/review.ts'

async function temporaryRoot(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'compare-reference-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
/** 纯色图，可以带一个别的颜色的矩形。 */
function solid(width: number, height: number, [r, g, b]: [number, number, number], patch?: { x: number; y: number; width: number; height: number; color: [number, number, number] }) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const inside = patch && x >= patch.x && x < patch.x + patch.width && y >= patch.y && y < patch.y + patch.height, color = inside ? patch!.color : [r, g, b], o = (y * width + x) * 4
    data[o] = color[0]!; data[o + 1] = color[1]!; data[o + 2] = color[2]!; data[o + 3] = 255
  }
  return { width, height, data }
}

test('画布截图的文件名带括号、空格时照样认出本地路径', () => {
  // 取自 get_screenshot 对「已在队伍（队长视角）」的返回：文件名是 {节点名}_{节点ID}.png
  const path = 'C:\\Users\\me\\.mgmcp\\resources\\screenshots\\207022731908890\\126-06078\\已在队伍（队长视角）_126-06078.png'
  const real = '✅ 成功获取并保存预览图（成功 1/1 张）\n- 保存规则: screenshots://{documentId}/{rootId}/{nodeName}_{nodeId}.{ext}\n- [126:06078] ' + path + '，约 3120.4 KB\n- 用途: 原生客户端可读取上述 Server 文件路径，Web 使用资源 URL。'
  assert.deepEqual(parseScreenshotResult(real), [path])
  assert.equal(parseExportResult(real).screenshotFailed, false)
  // 半角括号加空格、以及类 Unix 的路径
  const spaced = 'C:\\Users\\me\\.mgmcp\\resources\\screenshots\\1\\1-2\\Team rank (captain view)_1-2.png'
  assert.deepEqual(parseScreenshotResult('- [1:2] ' + spaced + '，约 12 KB'), [spaced])
  assert.deepEqual(parseScreenshotResult('- [1:2] /home/me/.mgmcp/screenshots/1/1-2/已在队伍（队长视角） 2_1-2.png (12 KB)'), ['/home/me/.mgmcp/screenshots/1/1-2/已在队伍（队长视角） 2_1-2.png'])
  // 资源地址里的也一样
  assert.deepEqual(parseScreenshotResult('- screenshots://1/1-2/已在队伍（队长视角）_1-2.png'), ['screenshots://1/1-2/已在队伍（队长视角）_1-2.png'])
})

const manifestOf = (screenshot: unknown, layoutPlan?: unknown) => ({
  schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '1:0', nodeId: '0:1' },
  root: { nodeId: '0:1', name: '已在队伍（队长视角）', width: 200, height: 300, html: '.mastergo/export/00-root/root.html', screenshot },
  selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 },
  blocks: [
    { nodeId: '1:1', name: '按钮', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 1, dir: '.mastergo/export/01', assets: [], status: 'ok', durationMs: 1, width: 80, height: 40, spec: [{ id: '1:1', tag: 'div', width: 80, height: 40, pageBox: [20, 100, 80, 40] }] },
    { nodeId: '1:2', name: '蒙版', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 2, dir: '.mastergo/export/02', assets: [], status: 'ok', durationMs: 1, width: 160, height: 30, spec: [{ id: '1:2', tag: 'div', width: 160, height: 30, pageBox: [20, 200, 160, 30] }] },
  ],
  ...(layoutPlan ? { layoutPlan } : {}),
  variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 }, signals: [], anomalies: [],
}) as unknown as Manifest

test('画布的整页截图没拿到：用按设计数据渲染的参考页兜底，照样出并排对比图，但相似度不参与放行', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  // 骨架里没有 1:2（它被写成了父容器的裁切），预览引用素材用的是以项目根为站点根的路径
  await writeFile(join(root, 'docs/design/layout-skeleton.vue'), '<template><main data-design="0:1"><button data-design="1:1">開啟</button></main></template>')
  await writeFile(join(root, 'docs/design/layout-skeleton.html'), '<!doctype html><html><body><main data-design="0:1" style="background:url(/.mastergo/export/00-root/bg.jpg) no-repeat"><img src="/.mastergo/export/whole/1-1.png" data-design="1:1"></main></body></html>')
  const plan = { path: 'docs/design/layout-plan.md', preview: 'docs/design/layout-plan.html', census: { flex: 1, stack: 0, row: 0, grid: 0, overlay: 0 }, skeleton: 'docs/design/layout-skeleton.vue', skeletonPreview: 'docs/design/layout-skeleton.html' }
  const jobs: MeasureJob[] = []
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => {
    jobs.push(job)
    return {
      warnings: [], blocks: [{ nodeId: '1:1', nodes: { '1:1': { rect: { x: 20, y: 100, width: 80, height: 40 } } } }, { nodeId: '1:2', nodes: {} }],
      ...(job.pageShot ? { pageShot: {
        image: encodePng(solid(200, 300, [250, 240, 230])), root: { x: 0, y: 0, width: 200, height: 300 },
        // 参考页上按钮是橙色的，页面上没画出来
        ...(job.pageShot.referenceHtml ? { reference: encodePng(solid(200, 300, [250, 240, 230], { x: 20, y: 100, width: 80, height: 40, color: [240, 120, 20] })) } : {}),
      } } : {}),
    }
  }
  const failed = manifestOf({ status: 'failed', note: '整页截图失败：截图没有返回本地文件' }, plan)
  const result = await runCompare({ root, manifest: failed, url: 'http://localhost:3000/', measurer, round: 1 })
  // 请求了兜底参考页：另存的那份把站点根路径换成了相对路径，浏览器能直接打开
  const referenceHtml = jobs[0]!.pageShot!.referenceHtml!
  assert.match(referenceHtml.replace(/\\/g, '/'), /docs\/design\/compare\/design-reference\.html$/)
  const saved = await readFile(referenceHtml, 'utf8')
  assert.match(saved, /url\(\.\.\/\.\.\/\.\.\/\.mastergo\/export\/00-root\/bg\.jpg\)/); assert.match(saved, /src="\.\.\/\.\.\/\.\.\/\.mastergo\/export\/whole\/1-1\.png"/)
  // 对比图照样出，并且写明左侧是什么
  assert.equal(result.page!.reference, 'skeleton')
  assert.ok((await readFile(join(root, result.page!.sideImage!))).length > 100)
  assert.ok(result.warnings.some(line => /画布的设计稿整页截图没有拿到/.test(line) && line.includes(result.page!.sideImage!)))
  assert.match(result.next, /并排对比图（左侧是工作室按设计数据渲染的参考页/); assert.match(result.next, /交付时把这张图给用户/)
  // 兜底参考页不是画布原图：不产生像素差异项，相似度不进汇总
  assert.ok(!result.differences.some(item => item.field === 'page-pixel'))
  assert.equal(result.summary.pageSimilarity, undefined)
  const fidelity = summarizeFidelity(result) as Extract<Fidelity, { status: 'compared' }>
  assert.equal(fidelity.pageSimilarity, undefined); assert.equal(fidelity.sideImage, result.page!.sideImage); assert.deepEqual(fidelity.regions, [])
  assert.match(fidelity.next, /并排对比图/)
  // 骨架里没有单独元素的区块不再报「没有区块根元素」
  assert.equal(result.blocks.find(block => block.nodeId === '1:2')!.status, 'folded')
  assert.ok(!result.issues.some(line => line.includes('1:2')))

  // 画布截图拿到了：照旧用它，不请求兜底参考页
  await mkdir(join(root, '.mastergo/export/00-root'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/00-root/page.png'), encodePng(solid(200, 300, [250, 240, 230], { x: 20, y: 100, width: 80, height: 40, color: [240, 120, 20] })))
  jobs.length = 0
  const canvas = await runCompare({ root, manifest: manifestOf({ path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' }, plan), url: 'http://localhost:3000/', measurer, round: 1 })
  assert.deepEqual(jobs[0]!.pageShot, { rootId: '0:1' })
  assert.equal(canvas.agentAction, 'repair')
  assert.equal(summarizeFidelity(canvas).agentAction, 'repair')
  assert.equal(canvas.page!.reference, 'canvas'); assert.equal(canvas.summary.pageSimilarity, canvas.page!.similarity)
  assert.ok(canvas.differences.some(item => item.field === 'page-pixel' && item.node === '1:1'))

  // 两样都没有：明说出不了对比图、该怎么办
  jobs.length = 0
  const none = await runCompare({ root, manifest: manifestOf({ status: 'failed', note: '整页截图失败：截图没有返回本地文件' }), url: 'http://localhost:3000/', measurer, round: 1 })
  assert.equal(jobs[0]!.pageShot, undefined); assert.equal(none.page, undefined)
  assert.ok(none.warnings.some(line => /出不了并排对比图/.test(line) && /重新读取/.test(line)))
})
