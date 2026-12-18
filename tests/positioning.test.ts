import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artboardCollection, checklistSkeleton, designRoot, manifestSummary, parseNodeTree, preRead, reusableManifest } from '../studios/design/src/reader.ts'
import { blockSpec, lengthValue, type NodeSpec } from '../studios/design/src/spec.ts'
import { compareNode, type MeasuredNode } from '../studios/design/src/compare.ts'
import { designPrompt } from '../studios/design/src/prompt.ts'
import type { ToolCallInput, ToolCallOutcome } from '../studios/design/src/host.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'

const node = (x: number, y: number, width: number, height: number, extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x, y, width, height }, ...extra })
const tree = (html: string) => designRoot(parseNodeTree(html))!

test('规格抽取：绝对定位的约束（贴右、贴底、百分比、calc）换算成相对父节点的 left / top，并保留原始写法', () => {
  assert.equal(lengthValue('calc(100% - 750px + 0px)', 750), 0); assert.equal(lengthValue('10%', 750), 75); assert.equal(lengthValue('calc(50% - 100px + 12px)', undefined), undefined)
  const spec = blockSpec(parseNodeTree(`<div data-node-id="1:1" data-name="头图" style="width: 750px; height: 400px; position: relative">
    <div data-node-id="1:2" data-name="右上角" style="width: 100px; height: 40px; position: absolute; right: 12px; top: 8px; z-index: 3"></div>
    <div data-node-id="1:3" data-name="居中按钮" style="width: 200px; height: 50px; position: absolute; left: calc(50% - 100px + 0px); bottom: 20px"></div>
    <div data-node-id="1:4" data-name="铺满" style="position: absolute; left: 10%; right: 10%; top: 25%; bottom: 25%"></div>
    <img data-node-id="1:5" data-name="星星" style="width: 60px; height: 60px; position: absolute; left: 30px; top: 40px; transform: rotate(-15deg)" src="./asset/icons/star.svg" />
    <div data-node-id="1:6" data-name="流式容器" style="display: flex"><span data-node-id="1:7" data-name="无父尺寸" style="position: absolute; right: 0px; top: 0px">角</span></div>
  </div>`))
  const byId = Object.fromEntries(spec.map(item => [item.id, item]))
  assert.deepEqual([byId['1:2']!.absolute, byId['1:2']!.left, byId['1:2']!.top, byId['1:2']!.anchor, byId['1:2']!.z], [true, 638, 8, 'top: 8px; right: 12px', 3], '贴右：left = 父宽 − right − 自身宽')
  assert.deepEqual([byId['1:3']!.left, byId['1:3']!.top, byId['1:3']!.anchor], [275, 330, 'left: calc(50% - 100px + 0px); bottom: 20px'], '居中与贴底')
  assert.deepEqual([byId['1:4']!.left, byId['1:4']!.top, byId['1:4']!.anchor], [75, 100, 'left: 10%; top: 25%; right: 10%; bottom: 25%'], '只有约束、没有显式宽高的节点也保留')
  assert.deepEqual([byId['1:5']!.left, byId['1:5']!.top, byId['1:5']!.anchor, byId['1:5']!.rotate, byId['1:5']!.parent], [30, 40, undefined, -15, '1:1'], 'left / top 都是 px 时不记 anchor')
  assert.deepEqual([byId['1:7']!.absolute, byId['1:7']!.left, byId['1:7']!.anchor], [true, undefined, 'top: 0px; right: 0px'], '父节点没有显式尺寸时换算不了，只留原始写法')
  assert.equal(byId['1:1']!.absolute, undefined)
})

test('定位诊断：按相对父节点的偏移核对，直接说明是没用绝对定位、定位基准不对，还是数值不对', () => {
  const root = node(0, 100, 750, 400), designRoot = node(0, 0, 750, 400)
  const badge: NodeSpec = { id: '1:2', name: '右上角', tag: 'div', width: 100, height: 40, absolute: true, left: 638, top: 8, anchor: 'top: 8px; right: 12px', parent: '1:1' }
  const design = node(638, 8, 100, 40)
  const parent = { id: '1:1', name: '头图', measured: root, compared: true }
  const styles = { position: 'absolute' }
  // 位置正确：没有差异。
  assert.deepEqual(compareNode('1:1', badge, node(638, 108, 100, 40, { styles, offsetParent: '1:1' }), root, design, designRoot, { parent }), [])
  // 一、根本没用绝对定位：跟着文档流走。
  const flowed = compareNode('1:1', badge, node(0, 100, 100, 40, { styles: { position: 'static' }, offsetParent: '' }), root, design, designRoot, { parent })
  assert.deepEqual(flowed.map(item => item.field), ['position'], '同一个节点的 x / y 不再重复报')
  assert.match(flowed[0]!.expected, /相对「头图」（1:1） left 638px、top 8px/)
  assert.match(flowed[0]!.actual, /^left 0px、top 0px。页面上它不是绝对定位（position: static）/)
  assert.equal(flowed[0]!.level, 'fail'); assert.ok(flowed[0]!.weight > 520)
  // 二、是绝对定位，但相对的祖先不是稿面里的父节点（父节点没有 relative）。
  const wrongBase = compareNode('1:1', badge, node(1182, 8, 100, 40, { styles, offsetParent: '' }), root, design, designRoot, { parent })
  assert.match(wrongBase[0]!.actual, /定位基准不对：页面上它相对的是一个没有标记的祖先.*给「头图」（1:1）对应的元素加 relative/)
  const otherBase = compareNode('1:1', badge, node(500, 150, 100, 40, { styles, offsetParent: '1:9' }), root, design, designRoot, { parent })
  assert.match(otherBase[0]!.actual, /页面上它相对的是 1:9 而不是稿面里的父节点/)
  // 三、基准对了，数值不对：给出稿面的约束写法。
  const wrongValue = compareNode('1:1', badge, node(620, 108, 100, 40, { styles, offsetParent: '1:1' }), root, design, designRoot, { parent })
  assert.match(wrongValue[0]!.actual, /^left 620px、top 8px。定位基准是对的，数值不对.*稿面写法 top: 8px; right: 12px/)
  assert.equal(wrongValue[0]!.delta, 18)
  // 父节点整体偏了、子节点相对它的位置是对的：子节点不报（父节点自己会被报出来）；父节点不在规格表里时保留 x / y。
  const shiftedParent = node(40, 100, 750, 400)
  assert.deepEqual(compareNode('1:1', badge, node(678, 108, 100, 40, { styles, offsetParent: '1:1' }), root, design, designRoot, { parent: { ...parent, measured: shiftedParent } }), [])
  assert.deepEqual(compareNode('1:1', badge, node(678, 108, 100, 40, { styles, offsetParent: '1:1' }), root, design, designRoot, { parent: { ...parent, measured: shiftedParent, compared: false } }).map(item => item.field), ['x'])
  // 父节点在页面上没有标记：保留 x / y，并提示补标记。
  const unmarked = compareNode('1:1', badge, node(600, 108, 100, 40, { styles }), root, design, designRoot, { parent: { id: '1:1', name: '头图' } })
  assert.deepEqual(unmarked.map(item => item.field + ':' + item.level), ['x:fail', 'position:hint'])
  // 不是绝对定位的节点不受影响。
  assert.deepEqual(compareNode('1:1', { id: '1:8', tag: 'div', width: 100, height: 40 }, node(600, 108, 100, 40), root, design, designRoot, { parent }).map(item => item.field), ['x'])
})

const section = (children: string) => '<section data-node-id="9:1" data-name="主页面" style="width: 4000px; height: 3000px; background: #231F1F">' + children + '</section>'
const guest = '<div data-node-id="9:10" data-name="活动页-未报名" style="width: 750px; height: 1620px; overflow: hidden; position: relative"><div data-node-id="9:11" data-name="头图" style="width: 750px; height: 640px; position: absolute; left: 0px; top: 0px"></div><div data-node-id="9:12" data-name="报名按钮" style="width: 586px; height: 104px; position: absolute; left: calc(50% - 293px + 0px); top: 1400px"></div></div>'
const joined = '<div data-node-id="9:20" data-name="已报名" style="width: 750px; height: 3278px; overflow: hidden; position: relative"><div data-node-id="9:21" data-name="头图" style="width: 750px; height: 640px; position: absolute; left: 0px; top: 0px"></div><div data-node-id="9:22" data-name="我的队伍" style="width: 702px; height: 701px; position: absolute; left: 24px; top: 700px"></div></div>'
const extras = '<div data-node-id="9:30" data-name="底栏-繁" style="width: 750px; height: 200px"></div><div data-node-id="9:40" data-name="模块-奖品-简" style="width: 702px; height: 729px"></div><div data-node-id="9:41" data-name="模块-奖品-繁" style="width: 702px; height: 729px"></div>'

test('多画板容器：分区里并排的画板分成默认态、状态帧与其余；普通页面不误认', () => {
  const collection = artboardCollection(tree(section(guest + joined + extras)))!
  assert.deepEqual([collection.nodeId, collection.name, collection.base, collection.chosenBy], ['9:1', '主页面', '9:10', 'first'])
  assert.deepEqual(collection.artboards.map(board => board.nodeId + ':' + board.role), ['9:10:base', '9:20:state', '9:30:extra', '9:40:extra', '9:41:extra'], '同宽但很矮的底栏、较窄的模块不算页面')
  // 需求里点名的画板作默认态；点名的是一块较小的画板时只读它自己。
  assert.deepEqual((({ base, chosenBy, artboards }) => [base, chosenBy, artboards.filter(board => board.role === 'state').map(board => board.nodeId)])(artboardCollection(tree(section(guest + joined + extras)), '实现「已报名」这一页')!), ['9:20', 'request', ['9:10']])
  assert.deepEqual((({ base, artboards }) => [base, artboards.filter(board => board.role === 'state').length])(artboardCollection(tree(section(guest + joined + extras)), '只做 模块-奖品-简')!), ['9:40', 0])
  // 不是容器的情况：子节点有定位（一张自由布局的页面）、容器是 flex、只有一个带尺寸的子节点、容器不比画板宽多少。
  assert.equal(artboardCollection(tree(guest)), undefined, '页面自己的子节点是绝对定位的')
  assert.equal(artboardCollection(tree('<div data-node-id="1:1" style="width: 1920px; display: flex; flex-direction: column"><div data-node-id="1:2" style="width: 1920px; height: 144px"></div><div data-node-id="1:3" style="width: 1920px; height: 600px"></div></div>')), undefined)
  assert.equal(artboardCollection(tree(section(guest))), undefined)
  assert.equal(artboardCollection(tree('<div data-node-id="1:1" style="width: 800px; height: 3000px"><div data-node-id="1:2" style="width: 750px; height: 900px"></div><div data-node-id="1:3" style="width: 750px; height: 900px"></div></div>')), undefined)
  assert.ok(artboardCollection(tree('<div data-node-id="1:1" style="width: 4000px; height: 3000px"><div data-node-id="1:2" style="width: 750px; height: 900px"></div><div data-node-id="1:3" style="width: 750px; height: 900px"></div></div>')), '不是分区但明显比画板宽')
})

interface Call { name: string; layer: string }

/** 假画布：按链接里的 layer_id 返回容器或其中一块画板的结构，导出任意节点时写出一个 HTML。 */
function fakeHost(root: string, calls: Call[]) {
  const nodes: Record<string, string> = { '9:1': section(guest + joined + extras), '9:10': guest, '9:20': joined }
  const layer = (value: unknown) => decodeURIComponent(/layer_id=([^&]+)/.exec(String(value))?.[1] ?? String(value))
  const execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const args = input.arguments as Record<string, unknown>, tool = input.name.replace('mcp__design_mastergo__', '')
    if (tool === 'get_selection_node') {
      const id = layer(args.targetNodeId)
      calls.push({ name: tool, layer: id })
      return { isError: false, content: [{ type: 'text', text: '✅ 成功获取节点代码\n- 节点: 节点 (' + id + ')\n\n代码内容：\n\n' + nodes[id] }] }
    }
    if (tool === 'get_variables') return { isError: false, content: [{ type: 'text', text: '✅ 变量 0 个' }] }
    if (tool === 'get_screenshot') return { isError: false, content: [{ type: 'text', text: '- [x] ' + join(root, 'shots', 'x.png') }] }
    const id = layer((args.targetNodeIds as string[])[0])
    calls.push({ name: tool, layer: id })
    const dir = join(root, String(args.outDir))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'block.html'), '<div data-node-id="' + id + '" data-name="块" style="width: 100px; height: 50px"></div>', 'utf8')
    return { isError: false, content: [{ type: 'text', text: '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + join(dir, 'block.html') + '（图片 0，图标 0，图形 0）' }] }
  }
  let clock = 0
  return { execute, signal: new AbortController().signal, now: () => clock, sleep: async (ms: number) => { clock += ms } }
}

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-collection-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('预读：选中多画板容器时改以默认态画板为根，同宽画板自动成为状态帧，基准宽度是画板的宽度', async t => {
  const root = await temporaryRoot(t)
  const calls: Call[] = []
  const target = { fileId: 'f', pageId: 'p', nodeId: '9:1' }
  const result = await preRead(fakeHost(root, calls), { root, target, request: '按链接还原' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const manifest = result.manifest
  assert.deepEqual([manifest.root.nodeId, manifest.root.name, manifest.root.width, manifest.root.height], ['9:10', '活动页-未报名', 750, 1620], '根是默认态画板，不是 4000 宽的容器')
  assert.equal(manifest.source.nodeId, '9:1', '来源仍记用户给的节点')
  assert.deepEqual([manifest.collection?.base, manifest.collection?.chosenBy, manifest.collection?.nodeId], ['9:10', 'first', '9:1'])
  assert.deepEqual(manifest.blocks.map(block => block.nodeId), ['9:11', '9:12'], '只导出默认态画板里的区块')
  assert.deepEqual(manifest.frames?.map(frame => [frame.nodeId, frame.state, frame.scope, frame.status]), [['9:20', '已报名', 'frame', 'ok']])
  assert.ok(manifest.stateDeltas!.some(delta => delta.kind === 'added' && delta.name === '我的队伍') && manifest.stateDeltas!.some(delta => delta.kind === 'removed' && delta.name === '报名按钮'))
  assert.deepEqual(calls.filter(call => call.name === 'get_selection_node').map(call => call.layer), ['9:1', '9:10', '9:20'], '容器读一次，再分别读默认态与状态帧')
  assert.ok(!calls.some(call => call.name === 'get_frontend_code' && ['9:1', '9:30', '9:40'].includes(call.layer)), '容器本身与没读取的画板不导出')
  const summary = manifestSummary(manifest) as { collection: { base: string; artboards: { role: string }[] }; root: { width: number } }
  assert.equal(summary.collection.base, '9:10'); assert.equal(summary.collection.artboards.length, 5); assert.equal(summary.root.width, 750)
  assert.match(checklistSkeleton(manifest), /链接指向的「主页面」（9:1）是放着 5 块画板的容器，不是一张页面：取「活动页-未报名」（9:10）作默认态（需求里没有点名，取第一块页面画板）；同宽的 1 块作为状态帧，其余 3 块较小的画板没有读取/)
  // 复用：自动读取的状态帧算在应有的帧集合里；这次点名另一块画板时不复用。
  assert.ok(await reusableManifest(root, '9:1', '按链接还原', target, []))
  assert.equal(await reusableManifest(root, '9:1', '实现 已报名 这一页', target, []), null)
  // 点名另一块画板：它成为默认态。
  const named = await preRead(fakeHost(root, []), { root, target, request: '实现 已报名 这一页' })
  assert.ok(named.ok && named.manifest.root.nodeId === '9:20' && named.manifest.collection?.chosenBy === 'request' && named.manifest.frames?.[0]?.nodeId === '9:10')
})

test('提示词：预读后说明多画板容器与绝对定位内容的实现规则', () => {
  const project: Project = { root: '/target', name: 'shop', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: {}, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/target', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  for (const library of ['reborn', 'none'] as const) {
    const prompt = designPrompt(project, workspace, '按链接还原', 'generate', undefined, [], 'unknown', { path: 'x', blocks: [] }, undefined, undefined, { library })
    for (const expected of ['【多画板容器】', 'collection.base', '【布局方式】', '页面根永远是文档流', 'parent 对应的元素加 relative', '差异字段是 position', '导出的 HTML 不整段照搬当最终代码']) assert.ok(prompt.includes(expected), library + '：' + expected)
    assert.doesNotMatch(prompt, /设计稿导出的绝对定位 HTML 不能当成最终代码/)
  }
})
