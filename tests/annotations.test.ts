import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOARD_PATH, PAGE_SHOT_PATH, annotationBrief, boardView, captureBoard, carryBoard, editBoard, nodeAt, nodeLabel, nodesIn, readBoard, resolveAnnotations, userEdits, type BoardNode, type PageSnapshot } from '../studios/design/src/annotations.ts'
import { decodePng, encodePng, runCompare, type Image, type MeasureJob, type MeasureResult, type MeasuredNode } from '../studios/design/src/compare.ts'
import { designTasks, workspaceInstructions } from '../studios/design/src/prompt.ts'

const workspace = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'annotations-')))
  await mkdir(join(root, 'app/pages'), { recursive: true })
  await mkdir(join(root, 'docs/design'), { recursive: true })
  return root
}
/** 一张纯色图，中间可以再涂一块别的颜色。 */
const flat = (width: number, height: number, color: [number, number, number], patch?: { x: number; y: number; width: number; height: number; color: [number, number, number] }): Image => {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const inPatch = patch && x >= patch.x && x < patch.x + patch.width && y >= patch.y && y < patch.y + patch.height
    data.set([...(inPatch ? patch.color : color), 255], (y * width + x) * 4)
  }
  return { width, height, data }
}
// 页面：根 400×600，里面一个卡片（标题 + 按钮）和一张图。
const nodes: BoardNode[] = [
  { id: '1:1', tag: 'main', box: { x: 0, y: 0, width: 400, height: 600 } },
  { id: '1:2', tag: 'section', box: { x: 20, y: 40, width: 360, height: 200 }, styles: 'padding 16px; flex column; gap 12px' },
  { id: '1:4', tag: 'p', text: '活动规则', box: { x: 36, y: 56, width: 120, height: 28 }, styles: 'font 20px/28px 600; color rgb(51, 51, 51)' },
  { id: '1:5', tag: 'button', text: '立即参与', box: { x: 36, y: 180, width: 160, height: 44 } },
  { id: '1:6', tag: 'img', box: { x: 20, y: 300, width: 360, height: 180 } },
]
const snapshot = (list: BoardNode[] = nodes): PageSnapshot => ({ image: encodePng(flat(400, 600, [255, 255, 255], { x: 36, y: 180, width: 160, height: 44, color: [232, 89, 12] })), width: 400, height: 600, nodes: list.map(node => ({ ...node, box: { ...node.box } })), warnings: [] })
const capture = (root: string, list?: BoardNode[], names?: Map<string, string>) => captureBoard(root, { rootId: '1:1', url: 'http://localhost:3000/activity', width: 400, capture: async () => snapshot(list), ...(names ? { names } : {}) })
const manifest = { schemaVersion: 1, generatedAt: '2026-12-14T00:00:00Z', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '活动页', width: 400, height: 600, html: '', screenshot: { status: 'ok', path: '.mastergo/export/root.png' } }, selection: { rule: '', maxBlocks: 10 }, variables: { status: 'ok' }, pending: [],
  layoutPlan: { skeleton: 'docs/design/layout-skeleton.vue' },
  blocks: [{ nodeId: '1:2', name: '卡片', tag: 'div', depth: 1, index: 1, dir: '.mastergo/export/1-2', assets: [], status: 'ok', width: 360, height: 200, spec: [{ id: '1:2', name: '卡片', tag: 'div', width: 360, height: 200, padding: [16, 16, 16, 16], gap: 12 }, { id: '1:4', name: '标题', tag: 'p', text: '活动规则', fontSize: 20, lineHeight: 28, color: '#333333', parent: '1:2' }, { id: '1:5', name: '参与按钮', tag: 'button', text: '立即参与', width: 160, height: 44, background: '#e8590c', radius: [22, 22, 22, 22], parent: '1:2' }] }] }

test('点选落在最里层的节点上，空白处落到外层容器；框选给出包住它的容器与圈住的节点', () => {
  assert.equal(nodeAt(nodes, 60, 70)?.id, '1:4')
  assert.equal(nodeAt(nodes, 300, 120)?.id, '1:2')
  assert.equal(nodeAt(nodes, 200, 560)?.id, '1:1')
  assert.equal(nodeAt(nodes, 500, 10), undefined)
  // 框住标题和按钮：容器是卡片，圈住的是标题与按钮（按从上到下排）
  const picked = nodesIn(nodes, { x: 30, y: 50, width: 180, height: 180 })
  assert.equal(picked.anchor?.id, '1:2')
  assert.deepEqual(picked.covers.map(node => node.id), ['1:4', '1:5'])
  // 框住整张卡片：卡片里的子节点不再单列
  assert.deepEqual(nodesIn(nodes, { x: 10, y: 30, width: 380, height: 220 }).covers.map(node => node.id), ['1:2'])
  assert.equal(nodeLabel({ id: '1:5', name: '参与按钮', text: '立即参与', tag: 'button' }), '参与按钮「立即参与」')
  assert.equal(nodeLabel({ id: '1:6', tag: 'img' }), '<img> 节点 1:6')
})

test('批注板：新增、改写、删除、重新打开，序号不复用；内容为空或过长会被拒绝', async () => {
  const root = await workspace()
  try {
    assert.equal(await readBoard(root), undefined)
    await editBoard(root, '1:1', { op: 'add', box: { x: 36, y: 56, width: 120, height: 28 }, kind: 'node', nodeId: '1:4', note: '  标题再大一号  ' })
    const second = await editBoard(root, '1:1', { op: 'add', box: { x: 30, y: 50, width: 180, height: 180 }, kind: 'region', nodeId: '1:2', note: '这一块上下太挤' })
    assert.deepEqual(second.items.map(item => [item.id, item.kind, item.note, item.status]), [[1, 'node', '标题再大一号', 'open'], [2, 'region', '这一块上下太挤', 'open']])
    await assert.rejects(editBoard(root, '1:1', { op: 'add', box: { x: 0, y: 0, width: 10, height: 10 }, note: '   ' }), /还没有写内容/)
    await assert.rejects(editBoard(root, '1:1', { op: 'add', box: { x: 0, y: 0, width: 10, height: 10 }, note: '字'.repeat(601) }), /最多 600 字/)
    await assert.rejects(editBoard(root, '1:1', { op: 'add', box: { x: 0, y: 0, width: 0, height: 10 }, note: '位置不对' }), /位置无效/)
    await assert.rejects(editBoard(root, '1:1', { op: 'edit', id: 9, note: '改' }), /找不到这条批注/)
    await editBoard(root, '1:1', { op: 'edit', id: 2, note: '这一块上下间距加到 24' })
    await editBoard(root, '1:1', { op: 'remove', id: 1 })
    const third = await editBoard(root, '1:1', { op: 'add', box: { x: 20, y: 300, width: 360, height: 180 }, kind: 'node', nodeId: '1:6', note: '图片换成圆角' })
    assert.deepEqual(third.items.map(item => item.id), [2, 3])
    // 模型登记处理结果；不存在的序号单独报出来
    const resolved = await resolveAnnotations(root, [{ id: 2, reply: 'app/pages/activity.vue:3 的 gap 从 12 改到 24' }, { id: 7, reply: '没有这一条' }])
    assert.deepEqual([resolved.marked, resolved.unknown], [[2], [7]])
    assert.equal(resolved.board.items[0]!.status, 'done')
    // 用户看了不满意：重新打开并改写，上一次的处理留着
    const reopened = await editBoard(root, '1:1', { op: 'reopen', id: 2, note: '还是挤，加到 32' })
    assert.deepEqual([reopened.items[0]!.status, reopened.items[0]!.reopened, reopened.items[0]!.note, reopened.items[0]!.doneAt], ['open', true, '还是挤，加到 32', undefined])
    assert.match(reopened.items[0]!.reply!, /gap 从 12 改到 24/)
    await resolveAnnotations(root, [{ id: 3, reply: '加了 rounded-[16rpx]' }])
    assert.deepEqual((await editBoard(root, '1:1', { op: 'clear-done' })).items.map(item => item.id), [2])
    // 换了一张设计稿：另起一份
    assert.deepEqual((await editBoard(root, '9:9', { op: 'add', box: { x: 0, y: 0, width: 10, height: 10 }, note: '新稿的批注' })).items.map(item => item.id), [1])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('重新截取页面：截图落盘，对着节点的批注跟着节点走，框选的留在原处；截图没换时面板不重复拿节点', async () => {
  const root = await workspace()
  try {
    await assert.rejects(captureBoard(root, { rootId: '1:1', url: 'http://localhost:3000/', width: 400, capture: async () => ({ ...snapshot(), nodes: [] }) }), /没有找到带 data-design 的元素/)
    const first = await capture(root, undefined, new Map([['1:5', '参与按钮']]))
    assert.equal(first.capture!.nodes.find(node => node.id === '1:5')!.name, '参与按钮')
    assert.equal(decodePng(await readFile(join(root, PAGE_SHOT_PATH))).width, 400)
    await editBoard(root, '1:1', { op: 'add', box: { x: 36, y: 180, width: 160, height: 44 }, kind: 'node', nodeId: '1:5', note: '按钮往下挪一点' })
    await editBoard(root, '1:1', { op: 'add', box: { x: 30, y: 50, width: 180, height: 180 }, kind: 'region', nodeId: '1:2', note: '这一块太挤' })
    // 页面改过：按钮下移了 16
    const moved = nodes.map(node => node.id === '1:5' ? { ...node, box: { ...node.box, y: 196 } } : node)
    const second = await capture(root, moved)
    assert.deepEqual(second.items.map(item => item.box.y), [196, 50])
    assert.equal(second.items.length, 2)
    const view = await boardView(root, second.capture!.at)
    assert.deepEqual([view.fresh, view.board!.capture!.nodes.length, view.board!.items.length], [false, 0, 2])
    assert.equal((await boardView(root, 'stale')).board!.capture!.nodes.length, 5)
    assert.equal((await boardView(root)).fresh, true)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('交给模型的清单：每条带节点、实现位置、骨架位置、稿面数值、页面实测与对照图；登记后只剩没处理的', async () => {
  const root = await workspace()
  try {
    await writeFile(join(root, 'app/pages/activity.vue'), ['<template>', '  <main data-design="1:1">', '    <section data-design="1:2" class="flex flex-col gap-[12rpx]">', '      <p data-design="1:4">活动规则</p>', '      <button data-design="1:5">立即参与</button>', '    </section>', '    <img data-design="1:6" src="/a.png">', '  </main>', '</template>'].join('\n'))
    await writeFile(join(root, 'docs/design/layout-skeleton.vue'), ['<template>', '<div data-design="1:1">', '<div data-design="1:2">', '<p data-design="1:4">活动规则</p>', '<div data-design="1:5">立即参与</div>', '</div>', '</div>', '</template>'].join('\n'))
    await mkdir(join(root, '.mastergo/export'), { recursive: true })
    // 设计稿参考图是 2 倍图
    await writeFile(join(root, '.mastergo/export/root.png'), encodePng(flat(800, 1200, [250, 250, 250])))
    // 没有批注时：告诉用户去面板里提
    const empty = await annotationBrief(root, manifest as never)
    assert.deepEqual([empty.open, empty.items.length], [0, 0]); assert.match(empty.next, /截取页面.*@设计工作室:按批注调整/)
    await capture(root)
    await editBoard(root, '1:1', { op: 'add', box: { x: 36, y: 180, width: 160, height: 44 }, kind: 'node', nodeId: '1:5', note: '按钮颜色淡一点，用 #ff8a3d' })
    await editBoard(root, '1:1', { op: 'add', box: { x: 30, y: 50, width: 180, height: 180 }, kind: 'region', nodeId: '1:2', note: '标题和按钮之间太挤' })
    await editBoard(root, '1:1', { op: 'add', box: { x: 300, y: 520, width: 60, height: 40 }, kind: 'region', note: '这里加一行版权说明' })
    const brief = await annotationBrief(root, manifest as never)
    assert.deepEqual([brief.open, brief.done, brief.capture?.url], [3, 0, 'http://localhost:3000/activity'])
    const [button, region, blank] = brief.items
    assert.deepEqual(button!.node, { id: '1:5', name: '参与按钮', text: '立即参与' })
    assert.equal(button!.where, 'app/pages/activity.vue:5'); assert.equal(button!.skeleton, 'docs/design/layout-skeleton.vue:5')
    assert.deepEqual(button!.design, { width: 160, height: 44, background: '#e8590c', radius: [22, 22, 22, 22], text: '立即参与' })
    assert.deepEqual(button!.page!.box, { x: 36, y: 180, width: 160, height: 44 })
    // 对照图：按钮四周各带 48px（左边到页面边缘为止，所以一侧宽 244；高度不足 240 的补到 240），左稿面、右页面，中间隔 16
    const pair = decodePng(await readFile(join(root, button!.image!)))
    assert.equal(button!.image, 'docs/design/annotations/note-1.png'); assert.deepEqual([pair.width, pair.height], [244 * 2 + 16, 240])
    // 页面一侧在批注的框外面画了红框
    let red = 0
    for (let index = 0; index < pair.data.length; index += 4) if (pair.data[index] === 230 && pair.data[index + 1] === 40 && pair.data[index + 2] === 40) red += 1
    assert.ok(red > 400, '红框像素 ' + red)
    // 框选：容器的位置与数值，加上圈住的节点各自的位置
    assert.equal(region!.where, 'app/pages/activity.vue:3'); assert.deepEqual(region!.design, { width: 360, height: 200, padding: [16, 16, 16, 16], gap: 12 })
    assert.deepEqual(region!.covers, [{ id: '1:4', name: '标题', text: '活动规则', where: 'app/pages/activity.vue:4' }, { id: '1:5', name: '参与按钮', text: '立即参与', where: 'app/pages/activity.vue:5' }])
    assert.equal(region!.page!.styles, 'padding 16px; flex column; gap 12px')
    // 空白处的框选：没有节点，只有位置和对照图
    assert.deepEqual([blank!.node, blank!.where, !!blank!.image], [undefined, undefined, true])
    assert.match(brief.next, /用户的要求优先于设计稿/); assert.match(brief.next, /有 1 条没有找到实现位置/); assert.match(brief.next, /resolved=\[\{ id, reply \}\]/)
    assert.ok(!brief.next.includes('截图之后页面又改过'))
    // 截图之后页面又改过：提醒位置是旧画面上的
    const later = new Date(Date.now() + 60_000)
    await utimes(join(root, 'app/pages/activity.vue'), later, later)
    const stale = await annotationBrief(root, manifest as never)
    assert.equal(stale.capture?.stale, true); assert.match(stale.next, /截图之后页面又改过/)
    // 登记两条：返回里只剩一条，带着登记结果
    const marked = await resolveAnnotations(root, [{ id: 1, reply: '按钮底色 #e8590c → #ff8a3d' }, { id: 2, reply: 'gap 12 → 24' }])
    const rest = await annotationBrief(root, manifest as never, { marked: marked.marked, unknown: marked.unknown })
    assert.deepEqual([rest.open, rest.done, rest.marked, rest.items.map(item => item.id)], [1, 2, [1, 2], [3]])
    // 用户重新打开第 1 条：清单里带上一次的处理
    await editBoard(root, '1:1', { op: 'reopen', id: 1, note: '还是太深' })
    const again = await annotationBrief(root, manifest as never)
    assert.equal(again.items.find(item => item.id === 1)!.previous, '按钮底色 #e8590c → #ff8a3d'); assert.match(again.next, /带 previous 的是用户重新打开的批注/)
    // 全部登记完：提示去比对、让用户重新截取
    await resolveAnnotations(root, [{ id: 1, reply: '改成 #ffa366' }, { id: 3, reply: '加了版权说明' }])
    const done = await annotationBrief(root, manifest as never, { marked: [1, 3] })
    assert.equal(done.open, 0); assert.match(done.next, /已登记 2 条.*stage=compare.*重新截取页面/)
    // 没有预读清单也能用：只是没有稿面数值
    await editBoard(root, '1:1', { op: 'reopen', id: 2 })
    const bare = await annotationBrief(root, undefined)
    assert.deepEqual([bare.items[0]!.node, bare.items[0]!.design, bare.items[0]!.where], [{ id: '1:2' }, undefined, 'app/pages/activity.vue:3'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('按批注改过的节点：比对把它的差异降为提示并写明是哪条批注；整页重做后已处理的批注改回待处理', async () => {
  const root = await workspace()
  try {
    await writeFile(join(root, 'app/pages/activity.vue'), '<template><section data-design="1:2"><p data-design="1:4">活动规则</p></section></template>')
    await capture(root)
    await editBoard(root, '1:1', { op: 'add', box: { x: 20, y: 40, width: 360, height: 200 }, kind: 'node', nodeId: '1:2', note: '卡片收窄一点，两边多留白' })
    await editBoard(root, '1:1', { op: 'add', box: { x: 36, y: 56, width: 120, height: 28 }, kind: 'node', nodeId: '1:4', note: '标题加粗' })
    // 还没处理的批注不算改过
    assert.equal((await userEdits(root, '1:1')).size, 0)
    await resolveAnnotations(root, [{ id: 1, reply: '宽度 360 → 320' }])
    const edits = await userEdits(root, '1:1')
    assert.deepEqual([...edits], [['1:2', '#1「卡片收窄一点，两边多留白」']])
    assert.equal((await userEdits(root, '9:9')).size, 0)
    const design = { ...manifest, root: { nodeId: '1:1', name: '活动页', width: 400, height: 600, html: '' }, blocks: [{ ...manifest.blocks[0]!, spec: [{ id: '1:2', name: '卡片', tag: 'div', width: 360, height: 200 }] }] }
    const node = (width: number): MeasuredNode => ({ rect: { x: 0, y: 0, width, height: 200 }, styles: { position: 'static' } })
    const measurer = async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(item => ({ nodeId: item.nodeId, nodes: { '1:2': node(320) } })) })
    const plain = await runCompare({ root, manifest: design as never, url: 'http://localhost:3000/', measurer, round: 1, library: 'none', only: ['1:2'] })
    const width = plain.differences.find(item => item.node === '1:2' && item.level === 'fail')
    assert.ok(width, '没有批注时宽度不一致算失败')
    const edited = await runCompare({ root, manifest: design as never, url: 'http://localhost:3000/', measurer, round: 1, library: 'none', only: ['1:2'], userEdits: edits })
    assert.equal(edited.summary.failures, plain.summary.failures - plain.differences.filter(item => item.node === '1:2' && item.level === 'fail').length)
    const hint = edited.differences.find(item => item.node === '1:2' && item.field === width!.field)!
    assert.deepEqual([hint.level, hint.reason], ['hint', 'annotation']); assert.match(hint.actual, /按用户批注 #1「卡片收窄一点，两边多留白」 调整过/)
    assert.match(edited.next, /有 1 个节点按用户批注调整过/)
    // 整页重做：截图作废，已处理的改回待处理并标上「重做之前提的」
    assert.equal(await carryBoard(root), 1)
    const carried = (await readBoard(root))!
    assert.equal(carried.capture, undefined); await assert.rejects(stat(join(root, PAGE_SHOT_PATH)))
    assert.deepEqual(carried.items.map(item => [item.id, item.status, item.carried]), [[1, 'open', true], [2, 'open', undefined]])
    assert.match((await annotationBrief(root, design as never)).next, /带 carried 的批注是整页重做之前提的/)
    assert.equal(await carryBoard(join(root, 'nowhere')), 0)
    assert.ok(JSON.parse(await readFile(join(root, BOARD_PATH), 'utf8')).version === 1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('快捷任务里有「按批注调整」，会话指引说明什么时候取批注', () => {
  const task = designTasks().find(item => item.id === 'revise')!
  assert.equal(task.label, '按批注调整'); assert.match(task.text, /^【任务类型：按批注调整】调用 design_review（stage=annotations）/)
  assert.match(workspaceInstructions, /用户说「按批注调整」.*design_review\(stage=annotations\)/)
})
