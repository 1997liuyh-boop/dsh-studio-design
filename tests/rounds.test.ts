import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCompare, type MeasureJob, type MeasureResult, type MeasuredNode } from '../studios/design/src/compare.ts'
import { HISTORY_PATH, ROUNDS_DIR, implementationFiles, restoreRound, trackRound } from '../studios/design/src/rounds.ts'

const workspace = async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rounds-')))
  await mkdir(join(root, 'app/components'), { recursive: true })
  await mkdir(join(root, 'docs/design'), { recursive: true })
  return root
}

test('轮次记录：被删掉的节点、被改坏的区块都指回好的那一轮；实现文件按轮存快照', async () => {
  const root = await workspace()
  try {
    await writeFile(join(root, 'app/components/Card.vue'), '<template><section data-design="1:2"><p data-design="1:4">标题</p><p data-design="1:5">正文</p></section></template>')
    await writeFile(join(root, 'app/components/Other.vue'), '<template><div data-design="9:9"></div></template>')
    assert.deepEqual(await implementationFiles(root, ['1:1', '1:2']), ['app/components/Card.vue'])
    const expected = new Map([['1:2', { block: '1:2', name: '卡片' }], ['1:4', { block: '1:2', name: '文字「标题」' }], ['1:5', { block: '1:2', name: '文字「正文」' }]])
    const base = { design: 'd1', blockNames: { '1:2': '卡片' }, expected, ids: ['1:1', '1:2'] }
    const first = await trackRound(root, { ...base, pageSimilarity: 0.9, failures: 3, blocks: { '1:2': 0.95 }, measured: ['1:2', '1:4', '1:5'] })
    assert.equal(first.round, 1); assert.deepEqual(first.regressions, []); assert.equal(first.best, undefined)
    assert.match(await readFile(join(root, ROUNDS_DIR, '1/app/components/Card.vue'), 'utf8'), /data-design="1:5"/)
    // 第二轮：整段重写，正文没了，区块相似度从 0.95 掉到 0.7
    await writeFile(join(root, 'app/components/Card.vue'), '<template><section data-design="1:2"><p data-design="1:4">标题</p></section></template>')
    const second = await trackRound(root, { ...base, pageSimilarity: 0.8, failures: 2, blocks: { '1:2': 0.7 }, measured: ['1:2', '1:4'] })
    assert.equal(second.round, 2); assert.deepEqual(second.best, { round: 1, pageSimilarity: 0.9 })
    const removed = second.regressions.find(item => item.kind === 'removed')!
    assert.deepEqual(removed.nodes, ['1:5']); assert.equal(removed.round, 1)
    assert.match(removed.expected, /第 1 轮页面上有这 1 个节点（文字「正文」）/)
    assert.match(removed.actual, /这一轮找不到了.*docs\/design\/compare\/rounds\/1\/ 的文件快照.*不要整段重写组件/)
    const regressed = second.regressions.find(item => item.kind === 'regressed')!
    assert.equal(regressed.block, '1:2'); assert.match(regressed.expected, /第 1 轮这个区块与设计稿的相似度 0\.95/); assert.match(regressed.actual, /这一轮降到 0\.7/)
    // 第一轮的快照还在：里面是被删掉的那段
    assert.match(await readFile(join(root, ROUNDS_DIR, '1/app/components/Card.vue'), 'utf8'), /正文/)
    // 小幅波动不算改坏；重新预读（另一份设计数据）后从头记
    const third = await trackRound(root, { ...base, pageSimilarity: 0.81, failures: 2, blocks: { '1:2': 0.9 }, measured: ['1:2', '1:4'] })
    assert.deepEqual(third.regressions, [])
    const fresh = await trackRound(root, { ...base, design: 'd2', pageSimilarity: 0.5, failures: 9, blocks: { '1:2': 0.4 }, measured: ['1:2'] })
    assert.equal(fresh.round, 1); assert.deepEqual(fresh.regressions, [])
    assert.equal(JSON.parse(await readFile(join(root, HISTORY_PATH), 'utf8')).design, 'd2')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('比对：上一轮量得到、这一轮被删掉的节点报 removed，排在最前面且不能靠说明放行；只比部分区块不记轮次', async () => {
  const root = await workspace()
  try {
    await writeFile(join(root, 'app/components/Card.vue'), '<template><section data-design="1:2"></section></template>')
    const manifest = { schemaVersion: 1, generatedAt: '2026-12-02T00:00:00Z', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '页面', width: 750, height: 1000, html: '' }, selection: { rule: '', maxBlocks: 10 }, variables: { status: 'ok' }, pending: [],
      blocks: [{ nodeId: '1:2', name: '卡片', tag: 'div', depth: 1, index: 1, dir: '.mastergo/export/1-2', assets: [], status: 'ok', width: 700, height: 200, spec: [{ id: '1:2', name: '卡片', tag: 'div', width: 700, height: 200 }, { id: '1:4', name: '标题', tag: 'span', text: '标题', parent: '1:2' }, { id: '1:5', name: '正文', tag: 'span', text: '正文', parent: '1:2' }] }] }
    const node = (extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x: 0, y: 0, width: 700, height: 200 }, styles: { position: 'static' }, ...extra })
    const measurer = (ids: string[]) => async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(item => ({ nodeId: item.nodeId, nodes: Object.fromEntries(ids.map(id => [id, node(id === '1:4' ? { text: '标题' } : id === '1:5' ? { text: '正文' } : {})])) })) })
    const run = (ids: string[], only?: string[]) => runCompare({ root, manifest: manifest as never, url: 'http://localhost:3000/', measurer: measurer(ids), round: 1, library: 'none', ...(only ? { only } : {}) })
    const first = await run(['1:2', '1:4', '1:5'])
    assert.equal(first.history!.round, 1); assert.ok(!first.differences.some(item => item.field === 'removed'))
    // 只比部分区块：不记轮次
    assert.equal((await run(['1:2', '1:4'], ['1:2'])).history, undefined)
    const second = await run(['1:2', '1:4'])
    assert.equal(second.history!.round, 2)
    assert.equal(second.differences[0]!.field, 'removed'); assert.deepEqual(second.differences[0]!.nodes, ['1:5'])
    assert.ok(second.summary.blocking!.some(item => item.field === 'removed'))
    assert.match(second.next, /^这一轮的修改有退步：1 处以前还原出来的内容被删掉、0 个区块被改坏.*各轮的实现文件快照在 docs\/design\/compare\/rounds\/<轮次>\//)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('比最好的一轮差得多时，把实现文件恢复成那一轮的版本；这一轮的版本留在快照里', async () => {
  const root = await workspace()
  try {
    const file = join(root, 'app/components/Card.vue')
    const good = '<template><section data-design="1:2"><p data-design="1:4">标题</p><p data-design="1:5">正文</p></section></template>'
    const bad = '<template><section data-design="1:2"><p data-design="1:4">改坏了</p></section></template>'
    const base = { design: 'd1', blockNames: { '1:2': '卡片' }, expected: new Map([['1:2', { block: '1:2' }]]), ids: ['1:1', '1:2'], failures: 1, blocks: {}, measured: ['1:2'] }
    await writeFile(file, good)
    await trackRound(root, { ...base, pageSimilarity: 0.9 })
    await writeFile(file, bad)
    const second = await trackRound(root, { ...base, pageSimilarity: 0.7 })
    assert.deepEqual(second.best, { round: 1, pageSimilarity: 0.9 })
    assert.deepEqual(await restoreRound(root, 'd1', 1), ['app/components/Card.vue'])
    assert.equal(await readFile(file, 'utf8'), good)
    // 被换下来的那一版还在第二轮的快照里
    assert.equal(await readFile(join(root, ROUNDS_DIR, '2/app/components/Card.vue'), 'utf8'), bad)
    // 没有快照的轮次、另一份设计数据：什么都不动
    assert.deepEqual(await restoreRound(root, 'd1', 9), []); assert.deepEqual(await restoreRound(root, 'other', 1), [])
  } finally { await rm(root, { recursive: true, force: true }) }
})
