import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { regionColors, runCompare, type Image, type MeasureJob, type MeasureResult, type MeasuredNode } from '../studios/design/src/compare.ts'
import { flowGroups } from '../studios/design/src/layoutPlan.ts'

const tree = { id: '1:1', name: '页面', layout: { mode: 'stack', flow: ['1:2', '1:3'], gap: [0, 20], layers: ['1:9'] }, children: [
  { id: '1:9', name: '背景' },
  { id: '1:2', name: '卡片', alias: '内容区「规则」', flex: { flexDirection: 'column', gap: '16px' }, children: [{ id: '1:4', name: '标题' }, { id: '1:5', name: '正文' }] },
  { id: '1:3', name: '奖品', layout: { mode: 'overlay', layers: ['1:6'] }, children: [{ id: '1:6', name: '整图' }, { id: '1:7', name: '图里的字' }] },
] }

test('布局分组：稿面自动布局的子项是确定的，推断出的流式内容不是；整体叠放的容器不列', () => {
  assert.deepEqual(flowGroups(tree as never), [
    { parent: '1:1', name: '页面', ids: ['1:2', '1:3'], certain: false },
    { parent: '1:2', name: '内容区「规则」', ids: ['1:4', '1:5'], certain: true },
  ])
})

test('比对：文档流内容被写成绝对定位算失败；用整图实现的节点里的文字不要求标记', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'layout-mode-')))
  try {
    await mkdir(join(root, 'docs/design'), { recursive: true })
    await writeFile(join(root, 'docs/design/design-tree.json'), JSON.stringify({ schemaVersion: 1, root: tree }))
    const block = (nodeId: string, name: string, spec: object[]) => ({ nodeId, name, tag: 'div', depth: 1, index: 1, dir: '.mastergo/export/' + nodeId.replace(':', '-'), assets: [], status: 'ok', width: 700, height: 200, spec })
    const manifest = { schemaVersion: 1, generatedAt: '', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '页面', width: 750, height: 1000, html: '' }, selection: { rule: '', maxBlocks: 10 }, variables: { status: 'ok' }, pending: [], designTree: { path: 'docs/design/design-tree.json', nodes: 8 },
      blocks: [
        block('1:2', '卡片', [{ id: '1:2', name: '卡片', tag: 'div', width: 700, height: 200 }, { id: '1:4', name: '标题', tag: 'span', text: '标题', parent: '1:2' }, { id: '1:5', name: '正文', tag: 'span', text: '正文', parent: '1:2' }]),
        block('1:3', '奖品', [{ id: '1:3', name: '奖品', tag: 'div', width: 700, height: 200 }, { id: '1:7', name: '图里的字', tag: 'span', text: '88折', parent: '1:3' }]),
      ] }
    const node = (position: string, extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x: 0, y: 0, width: 700, height: 200 }, styles: { position }, ...extra })
    const measurer = (cardChild: string, whole: boolean) => async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map((item): MeasureResult['blocks'][number] => item.nodeId === '1:2'
      ? { nodeId: '1:2', nodes: { '1:2': node('absolute'), '1:4': node(cardChild, { text: '标题' }), '1:5': node(cardChild, { text: '正文' }) } }
      : { nodeId: '1:3', nodes: { '1:3': node('absolute', whole ? { wholeImage: true } : {}) } }) })
    const pinned = await runCompare({ root, manifest: manifest as never, url: 'http://localhost:3000/', measurer: measurer('absolute', true), round: 1, library: 'none' })
    const mode = pinned.differences.find(item => item.field === 'layout-mode')!
    assert.equal(mode.node, '1:2'); assert.equal(mode.level, 'fail'); assert.equal(mode.count, 2)
    assert.match(mode.expected, /「内容区「规则」」里的 2 项在稿面是自动布局（flex）的子项/)
    assert.match(mode.actual, /其中 2 项是绝对定位（1:4、1:5）。改法：去掉这些元素的 absolute 与 left \/ top/)
    // 页面根下的两个区块也被钉成了绝对定位：推断出的流式内容，算失败但不是「不能放行」的那一类
    const flow = pinned.differences.find(item => item.field === 'layout-flow')!
    assert.equal(flow.node, '1:1'); assert.deepEqual(flow.nodes, ['1:2', '1:3'])
    assert.deepEqual(pinned.summary.blocking, [{ field: 'layout-mode', count: 1 }])
    // 「奖品」是一张整图：图里的字没有标记不算失败
    assert.ok(!pinned.differences.some(item => item.field === 'data-design'), JSON.stringify(pinned.differences.filter(item => item.field === 'data-design')))
    // 同样的页面，奖品不是整图时，图里的字缺标记照旧算失败；卡片子项进了文档流就不再报布局方式
    const flowed = await runCompare({ root, manifest: manifest as never, url: 'http://localhost:3000/', measurer: measurer('static', false), round: 1, library: 'none' })
    assert.ok(flowed.differences.some(item => item.field === 'data-design' && item.node === '1:7'))
    assert.ok(!flowed.differences.some(item => item.field === 'layout-mode'))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('差异区域的主色：大面积底色不同时给出两边的平均色，只是细节不同时不给', () => {
  const fill = (width: number, height: number, color: [number, number, number]): Image => { const data = new Uint8Array(width * height * 4); for (let i = 0; i < width * height; i += 1) { data[i * 4] = color[0]; data[i * 4 + 1] = color[1]; data[i * 4 + 2] = color[2]; data[i * 4 + 3] = 255 } return { width, height, data } }
  const mask = new Uint8Array(40 * 40).fill(1)
  const box = { x: 0, y: 0, width: 40, height: 40 }
  assert.deepEqual(regionColors(mask, 40, 40, box, 1, fill(40, 40, [255, 243, 229]), fill(40, 40, [249, 132, 139])), { designColor: '#FFF3E5', actualColor: '#F9848B' })
  assert.deepEqual(regionColors(mask, 40, 40, box, 1, fill(40, 40, [255, 243, 229]), fill(40, 40, [250, 240, 228])), {})
  assert.deepEqual(regionColors(new Uint8Array(40 * 40), 40, 40, box, 1, fill(40, 40, [0, 0, 0]), fill(40, 40, [255, 255, 255])), {})
})
