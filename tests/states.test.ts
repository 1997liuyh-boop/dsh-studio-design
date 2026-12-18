import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectStates, stateSection, stateTableText, type StateSource } from '../studios/design/src/states.ts'
import { compareFrames, designRoot, frameScope, manifestSummary, parseNodeTree, propState, type Manifest } from '../studios/design/src/reader.ts'
import { linkLabel, mastergoTargets } from '../studios/design/src/mastergo.ts'
import { blockSpec } from '../studios/design/src/spec.ts'

const tree = (html: string) => designRoot(parseNodeTree(html))!

test('状态样式表：同名实例的属性值不同时，只列出各状态之间真正不同的样式', () => {
  const source: StateSource = { blocks: [{
    nodeId: '3:1',
    components: [
      { nodeId: '3:10', name: 'btn-标签', props: { 状态: '选中', 尺寸: '中' } },
      { nodeId: '3:20', name: 'btn-标签', props: { 状态: '未选中', 尺寸: '中' } },
      { nodeId: '3:30', name: 'btn-标签', props: { 状态: '未选中', 尺寸: '中' } },
      { nodeId: '3:40', name: 'btn-主要', props: { 状态: '默认' } },
      { nodeId: '3:50', name: 'icon/搜索', props: {} },
    ],
    spec: [
      { id: '3:10', tag: 'ui-component', background: '#252626', radius: [20, 20, 20, 20], height: 40 },
      { id: '3:10/1:1', tag: 'span', name: '文案', text: '全部', color: '#ffffff', fontWeight: 600, fontSize: 14 },
      { id: '3:10/1:2', tag: 'img', name: '勾' },
      { id: '3:20', tag: 'ui-component', radius: [20, 20, 20, 20], height: 40, border: { width: 1, color: '#dfe1e5' } },
      { id: '3:20/1:1', tag: 'span', name: '文案', text: '手办', color: '#5c5f66', fontWeight: 400, fontSize: 14 },
      { id: '3:40', tag: 'ui-component', background: '#ff3d53' },
    ],
  }] }
  const { tables, single } = collectStates(source)
  assert.equal(tables.length, 1)
  const table = tables[0]!
  assert.deepEqual([table.source, table.name, table.axes], ['props', 'btn-标签', { 状态: ['选中', '未选中'] }], '取值一样的「尺寸」不是状态轴')
  assert.deepEqual(table.variants, [{ label: '选中', nodeIds: ['3:10'] }, { label: '未选中', nodeIds: ['3:20', '3:30'] }])
  const byKey = Object.fromEntries(table.differences.map(item => [item.target + item.field, item.values]))
  assert.deepEqual(byKey['自身底色'], { 选中: '#252626', 未选中: '—' })
  assert.deepEqual(byKey['自身描边'], { 选中: '—', 未选中: '1px #dfe1e5' })
  assert.deepEqual(byKey['文字文字颜色'], { 选中: '#ffffff', 未选中: '#5c5f66' })
  assert.deepEqual(byKey['文字字重'], { 选中: '600', 未选中: '400' })
  assert.deepEqual(byKey['图标有无'], { 选中: '有', 未选中: '—' }, '只在一个状态里出现的部位')
  assert.equal(byKey['自身圆角'], undefined, '两个状态相同的字段不列')
  assert.equal(byKey['文字字号'], undefined)
  assert.match(stateTableText(table), /^「btn-标签」：选中（3:10） ｜ 未选中（3:20、3:30） —— /)
  // 只出现一种状态的组件单独列出：其余状态没有设计依据。
  assert.deepEqual(single, [{ name: 'btn-主要', nodeIds: ['3:40'], axis: '状态', value: '默认' }])
  const section = stateSection({ tables, single })
  assert.match(section, /稿面里已经给出的状态/); assert.match(section, /「btn-主要」只有 状态=默认/)
  assert.equal(stateSection({ tables: [], single: [] }), '')
})

test('状态样式表：互斥选择组与展开收起列表按结构认出的状态', () => {
  const html = `<div data-node-id="5:1" data-name="分类" style="display: flex; flex-direction: column">
    <div data-node-id="5:2" data-name="项" style="display: flex; background: #f5f5f5; border-radius: 8px"><span data-node-id="5:3" data-name="标题" style="color: #111111; font-weight: 600">全部</span></div>
    <div data-node-id="5:4" data-name="项" style="display: flex; border-radius: 8px"><span data-node-id="5:5" data-name="标题" style="color: #666666; font-weight: 400">手办</span></div>
    <div data-node-id="5:6" data-name="项" style="display: flex; border-radius: 8px"><span data-node-id="5:7" data-name="标题" style="color: #666666; font-weight: 400">模型</span></div>
  </div>`
  const spec = blockSpec(parseNodeTree(html))
  assert.equal(spec.find(item => item.id === '5:3')!.parent, '5:2', '规格表记录父节点')
  const { tables } = collectStates({ blocks: [{ nodeId: '5:1', spec }], signals: [
    { kind: 'selection-list', nodeId: '5:1', name: '分类', evidence: '一列 3 个同款项', members: ['5:2', '5:4', '5:6'], facts: { selected: '5:2', members: 3 } },
    { kind: 'accordion', nodeId: '6:1', name: '问答', evidence: '3 行', members: ['6:2', '6:3'], facts: { expanded: '6:2', expandedIcon: 'asset/icons/minus.svg', collapsedIcon: 'asset/icons/plus.svg' } },
  ] })
  assert.deepEqual(tables.map(table => [table.source, table.name, table.nodeId]), [['selection', '分类', '5:1'], ['accordion', '问答', '6:1']])
  const selection = Object.fromEntries(tables[0]!.differences.map(item => [item.target + item.field, item.values]))
  assert.deepEqual(selection['自身底色'], { 选中: '#f5f5f5', 未选中: '—' })
  assert.deepEqual(selection['文字文字颜色'], { 选中: '#111111', 未选中: '#666666' })
  assert.deepEqual(tables[0]!.variants[1], { label: '未选中', nodeIds: ['5:4', '5:6'] })
  assert.deepEqual(tables[1]!.differences[0], { target: '图标', field: '素材', values: { 展开: 'asset/icons/minus.svg', 收起: 'asset/icons/plus.svg' } })
})

test('状态链接与默认态的关系：整页画板、某个节点的另一个状态、默认态里没有的新增内容', () => {
  const base = tree(`<div data-node-id="1:1" data-name="首页" style="width: 1920px; height: 3000px">
    <ui-component data-node-id="1:2" data-name="搜索框" style="width: 600px; height: 48px; background: #FFFFFF" props='{"状态":"默认"}'><span data-node-id="1:3" data-name="占位">搜索</span></ui-component>
    <ui-component data-node-id="1:4" data-name="搜索框" style="width: 320px; height: 40px" props='{"状态":"默认"}'></ui-component>
  </div>`)
  const page = tree('<div data-node-id="2:1" data-name="首页/搜索展开" style="width: 1920px; height: 3400px"></div>')
  assert.equal(frameScope(base, page).scope, 'frame', '同宽的画板是整页状态')
  const variant = tree(`<ui-component data-node-id="2:2" data-name="搜索框" style="width: 600px; height: 48px; background: #F5F5F5" props='{"状态":"聚焦"}'><span data-node-id="2:3" data-name="占位">输入关键字</span><div data-node-id="2:4" data-name="清除"></div></ui-component>`)
  const related = frameScope(base, variant)
  assert.deepEqual([related.scope, related.node?.id], ['node', '1:2'], '同名节点里尺寸最接近的那个')
  assert.equal(propState(variant.props), '聚焦'); assert.equal(propState({ 已登录: true }), '已登录'); assert.equal(propState({ 尺寸: '大' }), undefined)
  const deltas = compareFrames(related.node!, variant, '聚焦', '2:2', 400, { includeRoot: true })
  assert.deepEqual(deltas.map(delta => delta.kind + ':' + delta.name).sort(), ['added:清除', 'style:搜索框', 'text:占位', 'variant:搜索框'])
  assert.deepEqual(deltas.find(delta => delta.kind === 'variant'), { state: '聚焦', frame: '2:2', name: '搜索框', nodeId: '2:2', baseNodeId: '1:2', kind: 'variant', from: '{"状态":"默认"}', to: '{"状态":"聚焦"}' })
  // 不带 includeRoot（整页比较）时根节点自己的属性不算差异。
  assert.ok(!compareFrames(related.node!, variant, '聚焦', '2:2').some(delta => delta.kind === 'variant'))
  const overlay = tree('<div data-node-id="2:9" data-name="搜索建议面板" style="width: 600px; height: 320px"></div>')
  assert.equal(frameScope(base, overlay).scope, 'overlay')
})

test('链接旁的状态名：「状态 悬停：」「悬停态：」与括号后缀；普通句子不误认', () => {
  assert.equal(linkLabel('状态 悬停：', ''), '悬停')
  assert.equal(linkLabel('- 状态「搜索展开」: ', ''), '搜索展开')
  assert.equal(linkLabel('登录态：', ''), '登录')
  assert.equal(linkLabel('', '（禁用态）其余照旧'), '禁用')
  assert.equal(linkLabel('', ' (hover)'), 'hover')
  assert.equal(linkLabel('读取这个状态 ', ''), undefined)
  assert.equal(linkLabel('按这个链接还原：', ''), undefined)
  const request = '按链接还原 https://mastergo.com/file/1?page_id=2&layer_id=3%3A1\n状态 悬停：https://mastergo.com/file/1?page_id=2&layer_id=3%3A2\nhttps://mastergo.com/file/1?page_id=2&layer_id=3%3A3（搜索展开）'
  assert.deepEqual(mastergoTargets(request).map(target => [target.nodeId, target.label]), [['3:1', undefined], ['3:2', '悬停'], ['3:3', '搜索展开']])
})

test('预读摘要带上状态样式表；没有可列的状态时不出现该字段', () => {
  const manifest: Manifest = {
    schemaVersion: 1, generatedAt: '2026-11-30T00:00:00.000Z', source: { fileId: 'f', pageId: 'p', nodeId: '3:1' }, root: { nodeId: '3:1', name: '首页', html: 'root.html' }, selection: { rule: 'r', maxBlocks: 40 },
    variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 }, signals: [],
    blocks: [{ index: 1, nodeId: '3:2', name: '页签', tag: 'div', depth: 1, descendants: 4, instances: 2, dir: 'd', assets: [], status: 'ok', durationMs: 1,
      components: [{ nodeId: '3:10', name: 'tab', props: { 状态: '选中' } }, { nodeId: '3:20', name: 'tab', props: { 状态: '未选中' } }],
      spec: [{ id: '3:10', tag: 'ui-component', background: '#000000' }, { id: '3:20', tag: 'ui-component', background: '#ffffff' }] }],
  }
  const summary = manifestSummary(manifest) as { states?: { tables: { name: string }[] } }
  assert.deepEqual(summary.states?.tables.map(table => table.name), ['tab'])
  manifest.blocks[0]!.components = []
  assert.equal((manifestSummary(manifest) as { states?: object }).states, undefined)
})
