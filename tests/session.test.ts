import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TurnReader } from '../studios/design/src/session.ts'
import { designPrompt } from '../studios/design/src/prompt.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'

const event = (type: string, data: object) => ({ type: 'event', event: { type, data } })
test('会话只显示对应 requestId 的回合，真实完成事件才结束', () => {
  let output = ''
  const reader = new TurnReader('this-request', text => { output = text })
  reader.frame(event('turn/start', { turn: 1 }))
  reader.frame(event('user/message', { source: { rpcId: 'other-request' } }))
  reader.frame(event('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'other' }] } }))
  assert.equal(reader.frame(event('turn/end', { turn: 1, reason: { kind: 'completed' } })), false)
  assert.equal(output, '')
  reader.frame(event('turn/start', { turn: 2 }))
  reader.frame(event('user/message', { source: { rpcId: 'this-request' } }))
  reader.frame({ type: 'assistant-stream', frame: { type: 'start', turn: 2, attemptId: 'a' } })
  reader.frame({ type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a', chunk: { type: 'text-delta', text: 'new' } } })
  assert.equal(output, 'new')
  assert.equal(reader.frame(event('turn/end', { turn: 2, reason: { kind: 'completed' } })), true)
})

test('中断回合显式失败，不把部分输出当成功', () => {
  const reader = new TurnReader('id', () => {})
  reader.frame(event('turn/start', { turn: 1 }))
  reader.frame(event('user/message', { source: { rpcId: 'id' } }))
  assert.throws(() => reader.frame(event('turn/end', { turn: 1, reason: { kind: 'cancelled' } })), /停止或失败/)
})

test('生成请求携带配置与映射，默认禁止回写画布，UniApp 被拒绝', () => {
  const project: Project = { root: '/target', name: 'demo', framework: 'Vue', platform: 'web', packageManager: 'pnpm', dependencies: { vue: '3' }, scripts: {}, config: { 'components.json': { aliasSymbol: '~' } }, configFiles: ['components.json'], components: ['src/components/Existing.vue'], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/target', revision: '', sessionId: '', mappings: [{ node: 'Button', component: 'reborn-button', source: 'reborn', variant: 'primary' }], previewUrl: '' }
  const prompt = designPrompt(project, workspace, '实现设置页')
  assert.match(prompt, /Existing.vue/); assert.match(prompt, /reborn-button/); assert.match(prompt, /aliasSymbol/)
  assert.match(prompt, /没有授权修改 MasterGo 画布/)
  assert.match(designPrompt(project, workspace, '同步当前根节点', 'sync'), /只使用当前页面已验证的静态 HTML/)
  assert.throws(() => designPrompt({ ...project, platform: 'uniapp' }, workspace, '生成'), /只支持/)
  // 不使用组件库时 uni-app 项目放行：工作室会把组件库定成 none，再按 uni-app + CSS 还原
  assert.doesNotThrow(() => designPrompt({ ...project, platform: 'uniapp' }, workspace, '生成', 'generate', undefined, [], 'unknown', undefined, undefined, undefined, { library: 'none' }))
})

test('生成指引按区块读取设计稿、禁止截图切图，并给出 Reborn 映射与真实参数核对要求', () => {
  const project: Project = { root: '/target', name: 'demo', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: { nuxt: '4' }, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/target', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  const prompt = designPrompt(project, workspace, '实现首页', 'generate', undefined, ['get_selection_node', 'get_frontend_code'])
  // 读取：工具名来自真实登记，整页超时时按节点拆分而不是重复整页读取
  assert.match(prompt, /"get_selection_node","get_frontend_code"/)
  assert.match(prompt, /targetNodeIds 重试，不要再整页读取/)
  assert.match(prompt, /outDir 固定为 \.mastergo\/export\/<节点ID>/)
  assert.match(prompt, /禁止对整页根节点调用 get_screenshot 或 get_frontend_code/)
  assert.match(prompt, /一次只发一个画布请求/)
  // 素材：原图优先，禁止图标库替换与截图裁切
  assert.match(prompt, /禁止从整页截图裁切图标/)
  assert.match(prompt, /@nuxt\/icon、lucide/)
  // 组件：固定映射表与原生控件禁令
  for (const id of ['reborn-search-box', 'reborn-chip', 'reborn-coupon', 'reborn-dropdown', 'reborn-carousel']) assert.match(prompt, new RegExp(id))
  assert.match(prompt, /禁止用原生 button、input、select、a/)
  assert.match(prompt, /prev \/ next 插槽时必须加 pointer-events-auto/)
  assert.match(prompt, /不得残留原生 <button>、<input>、<select>/)
  assert.match(prompt, /不要用 filled 再以 ui 改底色/)
  // 参数以项目内已安装源码为准，样式只经 props 与 ui，强调色走主题变量重映射
  assert.match(prompt, /\*\.config\.ts 和 \.vue 源码为准/)
  assert.match(prompt, /禁止用 class 加 ! 覆盖组件内部类/)
  assert.match(prompt, /重映射主题变量（--color-primary/)
  // 只读任务同样要求逐区块列出对应组件
  assert.match(designPrompt(project, workspace, '读取选区', 'read'), /每个区块对应的 Reborn 组件/)
})

test('工作室预读后指引只读本地清单，禁止整页读取，并写明裁切素材与精确组件配方', () => {
  const project: Project = { root: '/target', name: 'demo', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: { nuxt: '4' }, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/target', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  const manifest = { path: 'docs/design/mastergo-manifest.json', blocks: [{ nodeId: '3:28790', name: '顶部', dir: '.mastergo/export/01-顶部-3-28790', status: 'ok', clipped: ['.mastergo/export/01-顶部-3-28790/asset/images/a.jpg'] }], pending: ['3:9'] }
  const prompt = designPrompt(project, workspace, '按链接节点 1:1 还原为页面', 'generate', undefined, ['get_selection_node', 'get_frontend_code'], 'supported', manifest)
  assert.match(prompt, /【设计稿已预读】/)
  assert.match(prompt, /不要再调用 get_selection_node、get_screenshot、get_variables/)
  assert.match(prompt, /manifest\.pending 非空或有区块 status 不是 ok 时，不要自己调用 get_frontend_code 补读/)
  assert.ok(prompt.includes('"nodeId":"3:28790"') && prompt.includes('"pending":["3:9"]'))
  assert.doesNotMatch(prompt, /【读取设计稿】/)
  assert.doesNotMatch(prompt, /Vibe 读取顺序/)
  // 素材裁切与精确配方
  assert.match(prompt, /manifest 标 clipped 的图只有画布可见的半幅/)
  assert.match(prompt, /object-fit: none 与 object-position: left \/ right/)
  assert.match(prompt, /reborn-search-box（站点选择组合 Dropdown/)
  assert.match(prompt, /reborn-coupon（缺口、分割线、方向/)
  assert.match(prompt, /reborn-fab（按节点确定位置/)
  assert.match(prompt, /reborn-carousel（轮播数量、间距/)
  assert.match(prompt, /reborn-chip（text \+ inset/)
  assert.match(prompt, /对应节点导出的原始图标，不旋转导出图标/)
  // 未预读时仍保留自行读取顺序
  const direct = designPrompt(project, workspace, '实现首页', 'generate', undefined, ['get_selection_node'])
  assert.match(direct, /【读取设计稿】/)
  assert.doesNotMatch(direct, /【设计稿已预读】/)
})
