import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checklistSkeleton, compareFrames, designRoot, frameState, manifestSummary, parseNodeTree, parseSelectionResult, preRead, reusableManifest, MANIFEST_PATH, type Manifest, type StateDelta } from '../studios/design/src/reader.ts'
import { mastergoTargets } from '../studios/design/src/mastergo.ts'
import type { ToolCallInput, ToolCallOutcome } from '../studios/design/src/host.ts'

const rootText = await readFile(new URL('./fixtures/mastergo-selection-root.txt', import.meta.url), 'utf8')
const rootHtml = parseSelectionResult(rootText)

/** 只含尺寸字节的 PNG 头。 */
function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return head
}

/** 从默认态复制出「登录态」画板：改画板名、顶栏变体与文案、顶部下移、页脚变高、侧边栏换成登录弹层。 */
function loginFrame(): string {
  const edits: [string | RegExp, string][] = [
    ['data-name="原文件-首頁-1920"', 'data-name="首頁/登录态"'],
    ['data-node-id="3:28788"', 'data-node-id="3:30181"'],
    ['props=\'{"未登陆":true,"已登录":false}\'', 'props=\'{"未登陆":false,"已登录":true}\''],
    ['"文本":"登录"', '"文本":"我的账户"'],
    ['height: 472px; display: flex; justify-content: flex-start; align-items: center; flex-direction: column; gap: 16px; position: absolute; left: 0px; top: 0px', 'height: 472px; display: flex; justify-content: flex-start; align-items: center; flex-direction: column; gap: 16px; position: absolute; left: 0px; top: 40px'],
    ['width: 1920px; height: 359px', 'width: 1920px; height: 400px'],
    [/<ui-component\s+data-node-id="3:73244"[\s\S]*?<\/ui-component>/, '<div data-node-id="9:1" data-name="登录弹层" style="width: 420px; height: 320px; position: absolute; left: 750px; top: 200px; background: #FFFFFF"><span data-node-id="9:2" data-name="欢迎">欢迎回来</span></div>'],
  ]
  let html = rootHtml
  for (const [from, to] of edits) {
    assert.ok(typeof from === 'string' ? html.includes(from) : from.test(html), '夹具缺少替换锚点：' + String(from).slice(0, 60))
    html = html.replace(from, to)
  }
  return html
}

test('多链接解析：去重、保持顺序，第一条为基础帧', () => {
  const request = '按两个画板还原 https://mastergo.com/file/200435353859581?page_id=M&layer_id=3%3A28788 与 https://mastergo.com/file/200435353859581?page_id=M&amp;layer_id=3%3A30181 https://mastergo.com/file/200435353859581?page_id=M&layer_id=3%3A28788'
  assert.deepEqual(mastergoTargets(request).map(target => target.nodeId), ['3:28788', '3:30181'])
  assert.deepEqual(mastergoTargets('没有链接'), [])
})

test('状态标签从画板名的分隔符之后解析，纯数字段不算状态', () => {
  assert.equal(frameState('首页/搜索展开'), '搜索展开')
  assert.equal(frameState('首页-登录态'), '登录态')
  assert.equal(frameState('商品卡_选中'), '选中')
  assert.equal(frameState('首页'), '默认')
  assert.equal(frameState('首頁-1920'), '默认')
  assert.equal(frameState('原文件-首頁-1920'), '首頁')
})

test('同名节点跨帧比较：新增、消失、位移、尺寸、文字与变体差异', () => {
  const base = designRoot(parseNodeTree(rootHtml))!, frame = designRoot(parseNodeTree(loginFrame()))!
  const deltas = compareFrames(base, frame, '登录态', '3:30181')
  const find = (kind: StateDelta['kind'], name: string) => deltas.find(delta => delta.kind === kind && delta.name === name)
  assert.deepEqual(find('added', '登录弹层'), { state: '登录态', frame: '3:30181', kind: 'added', name: '登录弹层', nodeId: '9:1', to: '420×320@750,200' })
  assert.equal(find('removed', '侧边栏')?.baseNodeId, '3:73244')
  assert.deepEqual(find('moved', '顶部'), { state: '登录态', frame: '3:30181', kind: 'moved', name: '顶部', nodeId: '3:28790', baseNodeId: '3:28790', from: '0,0', to: '0,40' })
  assert.equal(find('resized', '页脚')?.to, '1920×400')
  assert.equal(find('variant', '顶栏')?.to, '{"未登陆":false,"已登录":true}')
  assert.equal(find('text', '顶栏')?.to, '{"文本":"我的账户"}')
  // 同一画板里的 30 张商品卡按出现次序配对，没有误报
  assert.ok(!deltas.some(delta => delta.name.startsWith('商品卡')))
  assert.ok(deltas.length < 12, '差异应只覆盖改动的节点：' + JSON.stringify(deltas.map(delta => delta.kind + ' ' + delta.name)))
  // 实例文案属性被解析
  assert.equal(frame.children[0]!.children[0]!.children[0]!.instanceText?.['文本'], '我的账户')
})

interface FakeCanvas { calls: { name: string; args: Record<string, unknown> }[]; timeouts: Set<string> }

/** 假画布：按 goto 链接里的 layer_id 返回默认态或登录态结构，导出任意节点时写出 HTML 与一张图。 */
function fakeHost(root: string, canvas: FakeCanvas) {
  let clock = 0
  const layer = (value: unknown) => decodeURIComponent(/layer_id=([^&]+)/.exec(String(value))?.[1] ?? String(value))
  const execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const args = input.arguments as Record<string, unknown>
    const tool = input.name.replace('mcp__design_mastergo__', '')
    canvas.calls.push({ name: tool, args })
    if (tool === 'get_selection_node') {
      const id = layer(args.targetNodeId)
      if (canvas.timeouts.has(id)) return { isError: true, error: { message: '❌ 获取失败: timeout' }, content: [] }
      return { isError: false, content: [{ type: 'text', text: id === '3:30181' ? '✅ 成功获取节点代码\n- 节点: 首頁/登录态 (3:30181)\n\n代码内容：\n\n' + loginFrame() : rootText }] }
    }
    if (tool === 'get_variables') return { isError: false, content: [{ type: 'text', text: '✅ 变量 3 个' }] }
    if (tool === 'get_screenshot') return { isError: false, content: [{ type: 'text', text: '- [x] ' + join(root, 'shots', 'x.png') }] }
    const id = layer((args.targetNodeIds as string[])[0])
    const dir = join(root, String(args.outDir))
    await mkdir(join(dir, 'asset/images'), { recursive: true })
    await writeFile(join(dir, 'block.html'), '<div data-node-id="' + id + '" data-name="块"><img data-node-id="' + id + '/1" style="width: 100px; height: 50px" src="./asset/images/a.png" /></div>', 'utf8')
    await writeFile(join(dir, 'asset/images/a.png'), png(100, 50))
    return { isError: false, content: [{ type: 'text', text: '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + join(dir, 'block.html') + '（图片 1，图标 0，图形 0）' }] }
  }
  return { execute, signal: new AbortController().signal, now: () => clock, sleep: async (ms: number) => { clock += ms } }
}

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-frames-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('多帧预读：先读状态帧结构，基础区块导出后再导出新增节点；manifest 带 frames 与 stateDeltas', async t => {
  const root = await temporaryRoot(t)
  const canvas: FakeCanvas = { calls: [], timeouts: new Set() }
  const result = await preRead(fakeHost(root, canvas), { root, target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, frames: [{ pageId: 'M', nodeId: '3:30181' }], select: { maxBlocks: 3 } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const manifest = result.manifest
  assert.equal(manifest.frames?.length, 1)
  const frame = manifest.frames![0]!
  assert.equal(frame.status, 'ok'); assert.equal(frame.state, '登录态'); assert.equal(frame.name, '首頁/登录态'); assert.equal(frame.pageId, 'M')
  assert.match(frame.html!, /^\.mastergo\/export\/frames\/01-登录态-3-30181\/root\.html$/)
  assert.ok(frame.blocks.length > 0)
  assert.deepEqual(frame.exports.map(item => [item.nodeId, item.name, item.status, item.html]), [['9:1', '登录弹层', 'ok', '.mastergo/export/frames/01-登录态-3-30181/01-登录弹层-9-1/block.html']])
  assert.equal(frame.exports[0]!.assets.length, 1)
  assert.ok(manifest.stateDeltas!.some(delta => delta.kind === 'added' && delta.name === '登录弹层'))
  assert.ok(manifest.stateDeltas!.some(delta => delta.kind === 'variant' && delta.name === '顶栏'))
  // 调用顺序：根节点 → 状态帧结构 → 基础区块 → 新增节点 → 变量
  const order = canvas.calls.map(call => call.name === 'get_frontend_code' ? 'export:' + /layer_id=([^&]+)/.exec(String((call.args.targetNodeIds as string[])[0]))![1] : call.name)
  assert.deepEqual(order.slice(0, 2), ['get_selection_node', 'get_selection_node'])
  assert.match(String(canvas.calls[1]!.args.targetNodeId), /goto\?file=f&page_id=M&layer_id=3%3A30181$/)
  // 变量之后还有两次：整页参考图放在预读最后截，这个假画布不返回截图文件，所以会再试一次。
  assert.equal(order.indexOf('export:9%3A1'), order.length - 4)
  assert.equal(order.at(-3), 'get_variables')
  assert.deepEqual(order.slice(-2), ['get_screenshot', 'get_screenshot'])
  assert.equal((await readFile(join(root, frame.html!), 'utf8')).includes('首頁/登录态'), true)
  const saved = JSON.parse(await readFile(join(root, MANIFEST_PATH), 'utf8')) as Manifest
  assert.equal(saved.frames?.[0]?.state, '登录态')
  assert.match(checklistSkeleton(manifest), /## 六、状态帧与交互\n\n- 登录态：画板「首頁\/登录态」（3:30181）/)
  const summary = manifestSummary(manifest) as { frames: { state: string; exports: { status: string }[] }[]; stateDeltas: StateDelta[]; stateDeltasTotal: number }
  assert.equal(summary.frames[0]!.state, '登录态'); assert.equal(summary.stateDeltasTotal, manifest.stateDeltas!.length)
  // 复用：帧集合一致且全部成功才复用；帧不同或 pending 节点存在都重新读取
  assert.equal(await reusableManifest(root, '3:28788', '实现首页', { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, ['3:30181']), null, 'maxBlocks=3 留下 pending 节点，不复用')
  const full = await preRead(fakeHost(root, { calls: [], timeouts: new Set() }), { root, target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, frames: [{ pageId: 'M', nodeId: '3:30181' }] })
  assert.equal(full.ok, true)
  assert.ok(await reusableManifest(root, '3:28788', '实现首页', { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, ['3:30181']))
  assert.equal(await reusableManifest(root, '3:28788', '实现首页', { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, []), null)
  assert.equal(await reusableManifest(root, '3:28788', '实现首页', { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, ['3:30181', '3:99']), null)
})

test('状态帧读取失败只标记该帧，基础预读照常完成；无状态帧时 manifest 不带 frames', async t => {
  const root = await temporaryRoot(t)
  const canvas: FakeCanvas = { calls: [], timeouts: new Set(['3:30181']) }
  const result = await preRead(fakeHost(root, canvas), { root, target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, frames: [{ pageId: 'M', nodeId: '3:30181' }], select: { maxBlocks: 2 } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.manifest.frames![0]!.status, 'error'); assert.match(result.manifest.frames![0]!.error!, /timeout/)
  assert.deepEqual(result.manifest.stateDeltas, [])
  assert.equal(result.manifest.blocks.length, 2)
  const plain = await preRead(fakeHost(root, { calls: [], timeouts: new Set() }), { root: join(root, 'plain'), target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, select: { maxBlocks: 1 } })
  assert.equal(plain.ok, true)
  if (plain.ok) { assert.equal('frames' in plain.manifest, false); assert.equal('frames' in manifestSummary(plain.manifest), false) }
})
