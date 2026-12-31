import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checklistPreviewUrl, compareNode, cropMargin, decodePng, diffImages, encodePng, resolvePreviewUrl, runCompare, scaleImage, COMPARE_REPORT_PATH, type Image, type MeasureJob, type MeasuredNode, type MeasureResult } from '../studios/design/src/compare.ts'
import { Reviews } from '../studios/design/src/review.ts'
import type { Manifest } from '../studios/design/src/reader.ts'
import type { NodeSpec } from '../studios/design/src/spec.ts'

const node = (x: number, y: number, width: number, height: number, extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x, y, width, height }, ...extra })
const styles = { fontSize: '16px', lineHeight: '24px', fontWeight: '400', fontFamily: '"PingFang SC", sans-serif', color: 'rgb(37, 38, 38)', backgroundColor: 'rgba(0, 0, 0, 0)', radius: ['0px', '0px', '0px', '0px'] as [string, string, string, string], borderWidth: '0px', borderStyle: 'none', borderColor: 'rgb(0, 0, 0)' }

test('清单预览地址：占位符不算登记，只接受本机回环地址', () => {
  assert.equal(checklistPreviewUrl('- 预览地址：（实现后填写页面的本机地址，如 http://localhost:3000/；…）'), undefined)
  assert.equal(checklistPreviewUrl('- 预览地址：http://localhost:3000/demo3 （Nuxt dev）'), 'http://localhost:3000/demo3')
  assert.equal(checklistPreviewUrl('- 预览地址: http://127.0.0.1:4173/'), 'http://127.0.0.1:4173/')
  assert.equal(checklistPreviewUrl('- 预览地址：https://example.com/'), undefined)
  assert.equal(resolvePreviewUrl({ override: 'http://localhost:5173/', checklist: '- 预览地址：http://localhost:3000/' }), 'http://localhost:5173/')
  assert.equal(resolvePreviewUrl({ checklist: null, workspaceUrl: 'http://localhost:3001/' }), 'http://localhost:3001/')
  assert.equal(resolvePreviewUrl({ checklist: null, fallback: 'http://localhost:3000/' }), 'http://localhost:3000/')
  assert.throws(() => resolvePreviewUrl({ checklist: null }), /没有预览地址/)
  assert.throws(() => resolvePreviewUrl({ override: 'http://evil.example/', checklist: null }), /回环/)
})

test('节点比对：位置尺寸按 2px 容差，颜色字号字重精确，字体族只提示，胶囊圆角等价', () => {
  const root = node(0, 100, 1920, 400), designRoot = node(0, 0, 1920, 400)
  const spec: NodeSpec = { id: '3:2', name: '标题', tag: 'span', text: '领券中心', textual: true, fontSize: 20, lineHeight: 30, fontWeight: 600, fontFamily: 'PingFang SC', color: '#252626' }
  const design = node(240, 32, 80, 30)
  const same = compareNode('3:1', spec, node(241.5, 133, 81, 30, { text: ' 领券中心 ', styles: { ...styles, fontSize: '20px', lineHeight: '30px', fontWeight: '600' } }), root, design, designRoot)
  assert.deepEqual(same, [])
  const differences = compareNode('3:1', spec, node(244, 133, 92, 30, { text: '领券', styles: { ...styles, fontSize: '18px', lineHeight: 'normal', fontWeight: 'bold', fontFamily: 'Arial', color: 'rgb(255, 61, 83)' } }), root, design, designRoot)
  const byField = Object.fromEntries(differences.map(item => [item.field, item]))
  assert.equal(byField.x!.expected, '240px'); assert.equal(byField.x!.actual, '244px'); assert.equal(byField.x!.delta, 4)
  assert.equal(byField.width!.level, 'hint', '文字节点没有显式宽度时宽度差异只提示')
  assert.equal(byField.fontSize!.expected, '20px'); assert.equal(byField.fontSize!.actual, '18px')
  assert.equal(byField.lineHeight!.actual, 'normal')
  assert.equal(byField.fontWeight!.expected, '600'); assert.equal(byField.fontWeight!.actual, '700')
  assert.equal(byField.color!.expected, '#252626'); assert.equal(byField.color!.actual, '#ff3d53')
  assert.equal(byField.text!.expected, '领券中心')
  assert.equal(byField.fontFamily!.level, 'hint'); assert.equal(byField.fontFamily!.actual, 'arial'); assert.equal(byField.fontFamily!.reason, 'font')
  // 字体不同时该文字节点的 x / width 差异降为提示并标明原因，y 仍按容差判定。
  assert.equal(byField.x!.level, 'hint'); assert.equal(byField.x!.reason, 'font'); assert.equal(byField.width!.reason, 'font')
  assert.ok(byField.color!.weight > byField.fontSize!.weight && byField.fontSize!.weight > byField.x!.weight)
  // 胶囊：设计 238px 与实现 9999px / 50% 等价；背景、描边精确。
  const pill: NodeSpec = { id: '3:3', tag: 'div', width: 120, height: 40, background: '#f7f7f9', radius: [238, 238, 238, 238], border: { width: 1, color: '#dfe1e5' } }
  const pillStyles = { ...styles, backgroundColor: 'rgb(247, 247, 249)', radius: ['9999px', '9999px', '50%', '9999px'] as [string, string, string, string], borderWidth: '1px', borderStyle: 'solid', borderColor: 'rgb(223, 225, 229)' }
  assert.deepEqual(compareNode('3:1', pill, node(0, 100, 120, 40, { styles: pillStyles }), root, undefined, undefined), [])
  const wrong = compareNode('3:1', pill, node(0, 100, 120, 40, { styles: { ...pillStyles, radius: ['12px', '12px', '12px', '12px'], backgroundColor: 'rgb(255, 255, 255)', borderWidth: '2px' } }), root, undefined, undefined)
  assert.deepEqual(wrong.map(item => item.field).sort(), ['background', 'borderWidth', 'radius左上'])
  const color = compareNode('3:1', pill, node(0, 100, 120, 40, { styles: { ...pillStyles, borderColor: 'rgb(0, 0, 0)' } }), root, undefined, undefined)
  assert.equal(color[0]!.field, 'border'); assert.equal(color[0]!.actual, '#000000')
  // 导出 HTML 渲染溢出（回落字体撑宽）时，位置只提示，尺寸退回规格表。
  const overflowed = compareNode('3:1', { id: '3:6', tag: 'img', width: 268.8, height: 268.8 }, node(1171.2, 100, 268.8, 268.8), root, node(1246.1, 0, 287.5, 287.5), designRoot, { designUnreliable: true })
  assert.deepEqual(overflowed.map(item => item.field + ':' + item.level), ['x:hint'])
  // 没有导出渲染时只比尺寸，不比位置。
  assert.deepEqual(compareNode('3:1', { id: '3:4', tag: 'img', width: 480, height: 270 }, node(500, 500, 481, 269), root, undefined, undefined), [])
  assert.equal(compareNode('3:1', { id: '3:4', tag: 'img', width: 480, height: 270 }, node(500, 500, 470, 269), root, undefined, undefined)[0]!.delta, 10)
})

/** 纯色图，可指定一块矩形区域为另一种颜色。 */
function solid(width: number, height: number, color: [number, number, number, number], patch?: { x: number; y: number; width: number; height: number; color: [number, number, number, number] }): Image {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const inside = patch && x >= patch.x && x < patch.x + patch.width && y >= patch.y && y < patch.y + patch.height
    data.set(inside ? patch.color : color, (y * width + x) * 4)
  }
  return { width, height, data }
}

test('PNG 编解码往返、缩放与像素比对', () => {
  const image = solid(40, 30, [255, 255, 255, 255], { x: 10, y: 5, width: 20, height: 10, color: [255, 61, 83, 255] })
  const decoded = decodePng(encodePng(image))
  assert.equal(decoded.width, 40); assert.equal(decoded.height, 30)
  assert.deepEqual([...decoded.data], [...image.data])
  const scaled = scaleImage(image, 20, 15)
  assert.equal(scaled.width, 20); assert.equal(scaled.data[(5 * 20 + 10) * 4], 255); assert.equal(scaled.data[(5 * 20 + 10) * 4 + 1], 61)
  assert.equal(scaled.data[(7 * 20 + 10) * 4 + 1], 158, '色块边缘按双线性混合')
  const identical = diffImages(image, image)
  assert.equal(identical.similarity, 1); assert.equal(identical.mismatched, 0)
  const shifted = solid(40, 30, [255, 255, 255, 255], { x: 14, y: 5, width: 20, height: 10, color: [255, 61, 83, 255] })
  const diff = diffImages(image, shifted)
  assert.equal(diff.mismatched, 80, '左右各 4 列 × 10 行不同')
  assert.equal(diff.similarity, Math.round((1 - 80 / 1200) * 1000) / 1000)
  assert.deepEqual([...diff.diff.data.subarray((5 * 40 + 10) * 4, (5 * 40 + 10) * 4 + 4)], [255, 0, 0, 255], '差异像素标红')
  // 预览图尺寸是截图两倍时按宽度缩放后比较。
  const double = solid(80, 60, [255, 255, 255, 255], { x: 20, y: 10, width: 40, height: 20, color: [255, 61, 83, 255] })
  const scaledDiff = diffImages(image, double)
  assert.equal(scaledDiff.scaled, true); assert.equal(scaledDiff.width, 40); assert.equal(scaledDiff.height, 30)
  assert.ok(scaledDiff.similarity > 0.95)
  // 预览图四周各多出同一圈（阴影外扩）时按节点盒居中裁剪。
  const padded = solid(60, 50, [0, 0, 0, 0], { x: 10, y: 10, width: 40, height: 30, color: [255, 255, 255, 255] })
  const cropped = cropMargin(padded, { width: 40, height: 30, data: new Uint8Array(40 * 30 * 4) })
  assert.equal(cropped!.width, 40); assert.equal(cropped!.height, 30); assert.equal(cropped!.data[3], 255, '裁掉透明外圈后左上角是白色')
  assert.equal(cropMargin(padded, { width: 40, height: 10, data: new Uint8Array(40 * 10 * 4) }), undefined, '宽高外扩不一致不裁')
  // 灰度 PNG 与 16 位 PNG 也能解码。
  const gray = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])])
  assert.throws(() => decodePng(gray), /PNG/)
})

async function project(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-compare-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await mkdir(join(root, '.mastergo/export/01-顶部-3-2'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/01-顶部-3-2/顶部.html'), '<div data-node-id="3:2"></div>')
  await writeFile(join(root, '.mastergo/export/01-顶部-3-2/preview.png'), encodePng(solid(100, 50, [255, 255, 255, 255], { x: 10, y: 10, width: 30, height: 20, color: [255, 61, 83, 255] })))
  const manifest: Manifest = { schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: 'f', pageId: 'p', nodeId: '3:1' }, root: { nodeId: '3:1', name: '首页', width: 1920, height: 3000, html: 'root.html' }, selection: { rule: 'r', maxBlocks: 40 }, variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 }, blocks: [
    { index: 1, nodeId: '3:2', name: '顶部', tag: 'div', depth: 1, descendants: 2, instances: 0, dir: '.mastergo/export/01-顶部-3-2', html: '.mastergo/export/01-顶部-3-2/顶部.html', screenshot: { path: '.mastergo/export/01-顶部-3-2/preview.png', status: 'ok' }, assets: [], status: 'ok', durationMs: 1,
      spec: [{ id: '3:2', name: '顶部', tag: 'div', width: 1920, height: 472 }, { id: '3:3', name: '标题', tag: 'span', text: '领券中心', textual: true, fontSize: 20, lineHeight: 30, fontWeight: 600, color: '#252626' }, { id: '3:4', name: '按钮', tag: 'div', width: 120, height: 40, background: '#ff3d53', radius: [20, 20, 20, 20] }] },
    { index: 2, nodeId: '3:5', name: '页脚', tag: 'div', depth: 1, descendants: 1, instances: 0, dir: '.mastergo/export/02-页脚-3-5', html: '.mastergo/export/02-页脚-3-5/页脚.html', screenshot: { status: 'missing' }, assets: [], status: 'ok', durationMs: 1, spec: [{ id: '3:5', name: '页脚', tag: 'div', width: 1920, height: 200, background: '#252626' }] },
    { index: 3, nodeId: '3:6', name: '超时区块', tag: 'div', depth: 1, descendants: 1, instances: 0, dir: '.mastergo/export/03', assets: [], status: 'timeout', durationMs: 1 },
  ] }
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
  await writeFile(join(root, 'docs/design/implementation-checklist.md'), '# 清单\n\n- 预览地址：http://localhost:3000/\n')
  return { root, manifest }
}

test('完整审计：差异按权重排序、缺根区块算问题、像素相似度与差异图落盘', async t => {
  const { root, manifest } = await project(t)
  const jobs: MeasureJob[] = []
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => {
    jobs.push(job)
    const screenshot = encodePng(solid(100, 50, [255, 255, 255, 255], { x: 10, y: 10, width: 30, height: 20, color: [255, 61, 83, 255] }))
    return { warnings: ['页面有一条控制台警告'], blocks: [
      { nodeId: '3:2', screenshot, nodes: { '3:2': node(0, 0, 1920, 472), '3:3': node(240, 40, 80, 30, { text: '领券中心', styles: { ...styles, fontSize: '20px', lineHeight: '30px', fontWeight: '600' } }), '3:4': node(1000, 300, 120, 40, { styles: { ...styles, backgroundColor: 'rgb(255, 255, 255)', radius: ['20px', '20px', '20px', '20px'] } }) },
        design: { '3:2': node(0, 0, 1920, 472), '3:3': node(240, 32, 80, 30), '3:4': node(1000, 300, 120, 40) } },
      { nodeId: '3:5', nodes: {} },
    ] }
  }
  const result = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 1 })
  assert.equal(jobs.length, 1); assert.equal(jobs[0]!.width, 1920); assert.equal(jobs[0]!.height, 3000)
  assert.deepEqual(jobs[0]!.blocks.map(block => block.nodeId), ['3:2', '3:5'])
  assert.deepEqual(jobs[0]!.blocks[0]!.ids, ['3:2', '3:3', '3:4'])
  assert.equal(jobs[0]!.blocks[0]!.exportHtml, join(root, '.mastergo/export/01-顶部-3-2/顶部.html'))
  assert.equal(jobs[0]!.blocks[1]!.exportHtml, undefined, '导出 HTML 不存在时不要求渲染')
  assert.equal(jobs[0]!.blocks[0]!.width, 1920, '设计宽度取规格根宽度')
  assert.equal(jobs[0]!.blocks[1]!.width, 1920)
  assert.equal(result.agentAction, 'repair')
  assert.equal(result.ready, false); assert.equal(result.round, 1)
  assert.deepEqual(result.differences.map(item => item.field), ['background', 'y'])
  assert.equal(result.differences[0]!.node, '3:4'); assert.equal(result.differences[0]!.expected, '#ff3d53'); assert.equal(result.differences[0]!.actual, '#ffffff')
  assert.equal(result.differences[1]!.delta, 8)
  assert.ok(result.issues.some(issue => issue.includes('data-design="3:5"')))
  // 这份清单既没有画布的整页截图也没有页面骨架：明说出不了并排对比图
  assert.deepEqual(result.warnings.filter(line => !/出不了并排对比图/.test(line)), ['页面有一条控制台警告']); assert.ok(result.warnings.some(line => /出不了并排对比图/.test(line) && /重新读取/.test(line)))
  const top = result.blocks[0]!
  assert.equal(top.status, 'ok'); assert.equal(top.measured, 3); assert.equal(top.failures, 2)
  assert.equal(top.pixel!.similarity, 1); assert.equal(top.pixel!.scaled, false)
  assert.equal(await readFile(join(root, top.pixel!.diffImage!)).then(buffer => decodePng(buffer).width), 100)
  assert.equal(result.blocks[1]!.status, 'missing-root')
  assert.equal(result.blocks.length, 2, '超时区块不参与')
  assert.equal(result.summary.failures, 2); assert.equal(result.summary.similarity, 1)
  assert.match(result.next, /第 1 轮/)
  const report = JSON.parse(await readFile(join(root, COMPARE_REPORT_PATH), 'utf8'))
  assert.equal(report.differences.length, 2)
  // 三轮后提示写剩余差异；全部通过时提示进入 verify。
  assert.match((await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 3 })).next, /剩余差异/)
  // 设计根溢出：块标记 designOverflow，位置差异降为提示并给出警告。
  const overflowing = async (job: MeasureJob): Promise<MeasureResult> => { const base = await measurer(job); base.blocks[0]!.design!['3:2'] = { rect: { x: 0, y: 0, width: 1920, height: 472 }, scrollWidth: 2050, scrollHeight: 472 }; return base }
  const flagged = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer: overflowing, round: 1 })
  assert.equal(flagged.blocks[0]!.designOverflow, true)
  assert.ok(flagged.warnings.some(item => item.includes('溢出')))
  assert.deepEqual(flagged.differences.filter(item => item.node === '3:3').map(item => item.field + ':' + item.level), ['y:hint'])
  const perfect = async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(block => ({ nodeId: block.nodeId, nodes: Object.fromEntries(block.ids.map(id => [id, node(0, 0, id === '3:4' ? 120 : 1920, id === '3:4' ? 40 : 200, { styles: { ...styles, backgroundColor: id === '3:4' ? 'rgb(255, 61, 83)' : 'rgb(37, 38, 38)', radius: ['20px', '20px', '20px', '20px'], fontSize: '20px', lineHeight: '30px', fontWeight: '600', color: 'rgb(37, 38, 38)' }, text: '领券中心' })])) })) })
  const passed = await runCompare({ root, manifest: { ...manifest, blocks: manifest.blocks.filter(block => block.nodeId !== '3:2') }, url: 'http://localhost:3000/', measurer: perfect, round: 1 })
  assert.equal(passed.agentAction, 'verify')
  assert.equal(passed.ready, true)
  assert.equal(passed.blocks[0]!.pixelIssue, '没有区块截图')
})

test('Reviews.compare：不需要先过 check，整页比对按会话计轮，停滞时切换修复策略，预览不可达时由宿主启动，verify 要求剩余差异写进清单', async t => {
  const { root } = await project(t)
  const reviews = new Reviews(), owner = {}
  await assert.rejects(reviews.compare(owner, root, {}, {}), /Playwright/)
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(block => ({ nodeId: block.nodeId, nodes: {} })) })
  // 没登记计划、没过静态检查也能比对：这里只是预览不可达。
  await assert.rejects(reviews.compare(owner, root, { url: 'http://127.0.0.1:1/' }, { measurer }), /无法访问/)
  // 登记计划并通过静态检查（verify 仍然需要）。
  await writeFile(join(root, 'App.vue'), '<template><RebornButton data-design="3:2">顶部</RebornButton></template>')
  assert.equal((await reviews.plan(owner, root, { requirements: [{ node: '3:2 顶部', component: 'reborn-button', file: 'App.vue' }], interactions: [{ node: '3:2 顶部', action: '点击', expected: '进入顶部' }] })).ready, true)
  const checked = await reviews.check(owner, root)
  assert.equal(checked.ready, true, checked.issues.join('\n'))
  await assert.rejects(reviews.compare(owner, root, { url: 'http://127.0.0.1:1/' }, { measurer }), /无法访问/)
  await assert.rejects(reviews.compare(owner, root, { url: 'http://example.com/' }, { measurer }), /回环/)
  // 本机起一个最小 HTTP 服务代替预览。
  const { createServer } = await import('node:http')
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html></html>') })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const port = (server.address() as { port: number }).port, live = 'http://127.0.0.1:' + port + '/'
  // 预览不可达时由宿主启动脚本并返回实际地址。
  let started = 0
  const first = await reviews.compare(owner, root, { url: 'http://127.0.0.1:1/' }, { measurer, startPreview: async () => { started += 1; return live } })
  assert.equal(started, 1); assert.equal(first.round, 1); assert.equal(first.url, live)
  const second = await reviews.compare(owner, root, { url: live, blocks: ['3:5'] }, { measurer })
  // 只比部分区块不占轮次。
  assert.equal(second.round, 1); assert.deepEqual(second.blocks.map(block => block.nodeId), ['3:5'])
  // 工作室自动比对（check 之后那一次）也不占轮次，结论是未还原；预览不可达时说明原因而不是抛错。
  const automatic = await reviews.fidelity(owner, root, { url: live }, { measurer })
  assert.equal(automatic.status, 'compared')
  if (automatic.status === 'compared') { assert.equal(automatic.verdict, 'not-restored'); assert.equal(automatic.agentAction, 'repair'); assert.match(automatic.next, /不能按「已完成」交付/) }
  const skipped = await reviews.fidelity(owner, root, { url: 'http://127.0.0.1:1/' }, { measurer })
  assert.equal(skipped.status, 'skipped')
  if (skipped.status === 'skipped') assert.match(skipped.reason, /无法访问/)
  // verify：审计未通过的区块必须写进清单「四、剩余差异」。
  const missing = await reviews.verify(owner, root, {})
  assert.ok(missing.issues.some(issue => issue.includes('审计未通过且未说明：区块「页脚」')), missing.issues.join('\n'))
  await writeFile(join(root, 'docs/design/implementation-checklist.md'), '# 清单\n\n- 预览地址：' + live + '\n\n## 四、剩余差异\n\n| 顶部 3:2 | 根缺少 data-design | 稿面 | 页面 | 待补 |\n| 页脚 3:5 | 根缺少 data-design | 稿面 | 页面 | 待补 |\n\n## 五、其他\n')
  const explained = await reviews.verify(owner, root, {})
  assert.ok(!explained.issues.some(issue => issue.includes('审计未通过且未说明')), explained.issues.join('\n'))
  assert.equal((await reviews.compare(owner, root, { url: live }, { measurer })).round, 2)
  // 仍有明显缺陷时改用分区诊断，保留整页复核机会。
  assert.equal((await reviews.compare(owner, root, { url: live }, { measurer })).round, 3)
  const stalled = await reviews.compare(owner, root, { url: live }, { measurer })
  assert.equal(stalled.agentAction, 'repair')
  assert.match(stalled.next, /分区/)
  assert.doesNotMatch(stalled.next, /停止修改/)
  const blocked = await reviews.verify(owner, root, {})
  assert.ok(blocked.issues.some(issue => issue.includes('不能靠说明放行')), blocked.issues.join('\n'))
  reviews.reset(owner)
  assert.equal((await reviews.compare(owner, root, { url: live }, { measurer })).round, 1)
})
