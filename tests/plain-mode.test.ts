import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryValue, plainStructureHints, projectUiPackages, requestedLibrary, resolveLibrary, type ComponentLibrary } from '../studios/design/src/library.ts'
import { builtInPrompts, designPrompt, workspaceInstructions } from '../studios/design/src/prompt.ts'
import { plainTemplateIssues, Reviews, templateIssues } from '../studios/design/src/review.ts'
import { compareNode, type MeasuredNode } from '../studios/design/src/compare.ts'
import { Store } from '../studios/design/src/storage.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'

const project: Project = { root: '/target', name: 'shop', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: { nuxt: '4.0.0', swiper: '11.0.0', '@vueuse/core': '13.0.0' }, scripts: {}, config: {}, configFiles: [], components: ['app/components/ProductCard.vue'], warnings: [] }
const workspace: Workspace = { schemaVersion: 1, root: '/target', revision: '', sessionId: '', mappings: [], previewUrl: '' }

test('组件库模式：需求原文里的否定写法优先，参数 → 需求 → 项目设置 → 默认', () => {
  for (const text of ['不使用组件库，按稿面还原', '这个页面不用 Reborn', '别用 reborn ui 组件', '纯原生实现这个页面', '用原生标签 + Tailwind 实现', '无组件库', 'implement without a component library']) assert.equal(requestedLibrary(text), 'none', text)
  for (const text of ['使用 Reborn 组件库还原', '改用组件库', '用回 Reborn']) assert.equal(requestedLibrary(text), 'reborn', text)
  for (const text of ['按链接还原为页面', '按链接节点 1:1 还原为页面：优先复用项目组件与 Reborn 组件', '不要用 Reborn 的 Button 仿造搜索框', '不要用原生标签']) assert.equal(requestedLibrary(text), undefined, text)
  assert.deepEqual(resolveLibrary({ request: '按链接还原' }), { library: 'reborn', source: 'default' })
  assert.deepEqual(resolveLibrary({ request: '按链接还原', project: 'none' }), { library: 'none', source: 'project' })
  assert.deepEqual(resolveLibrary({ request: '这次使用 Reborn 组件库', project: 'none' }), { library: 'reborn', source: 'request' })
  assert.deepEqual(resolveLibrary({ explicit: 'none', request: '使用 Reborn 组件库', project: 'reborn' }), { library: 'none', source: 'argument' })
  assert.equal(libraryValue(''), undefined)
  assert.throws(() => libraryValue('element'), /reborn 或 none/)
})

test('项目依赖里的组件库与结构信号翻译成原生写法提示', () => {
  assert.deepEqual(projectUiPackages(project.dependencies), ['Swiper（swiper）', 'VueUse（@vueuse/core）'])
  const hints = plainStructureHints([
    { kind: 'selection-list', nodeId: '3:10', name: '分类', evidence: '一列 5 个同款项，只有第 1 项带底色 #f5f5f5', members: ['3:11', '3:12'] },
    { kind: 'selection-list', nodeId: '3:20', name: '站点', evidence: '一排 3 个同款项' },
    { kind: 'underline-field', nodeId: '3:30', name: '搜索', evidence: '只有底边一条线' },
  ])
  assert.equal(hints.length, 2, '同一种结构的做法只写一次')
  assert.match(hints[0]!, /互斥选择组（「分类」3:10、「站点」3:20；依据：一列 5 个同款项/)
  assert.match(hints[0]!, /aria-current/)
  assert.match(hints[1]!, /下划线输入.*border-b/)
})

test('提示词：不使用组件库时不出现任何 Reborn 规则，换成原生实现的一组规则', () => {
  const manifest = { path: 'docs/design/mastergo-manifest.json', blocks: [] }
  const plain = designPrompt(project, workspace, '按链接还原', 'generate', undefined, [], 'unsupported', manifest, undefined, { path: 'docs/design/interactions.yaml' }, { library: 'none', structure: ['互斥选择组（「分类」3:10）→ 整组一个 <nav>'], uiPackages: ['Swiper（swiper）'] })
  assert.doesNotMatch(plain, /match_design_nodes|get_component|check_usage|RebornImage|RebornButton|reborn-search-box|component-map\.json 的匹配结果|Reborn 资料与源码/)
  assert.match(plain, /不调用任何 mcp__design_reborn__ 工具/)
  for (const expected of ['【实现方式：不使用组件库】', '项目已经依赖 Swiper（swiper）', '预读从导出结构里认出了 1 种结构', '<button type="button">', '【重点结构】', 'source 只用 native 或 project', '每条规范用原生事件', '【多状态】', '用 <img> 实现']) assert.ok(plain.includes(expected), expected)
  assert.match(plain, /当前模型的图片输入不是 supported：不要打开对照图/)
  const reborn = designPrompt(project, workspace, '按链接还原', 'generate', undefined, [], 'supported', manifest)
  for (const expected of ['【组件】', 'RebornImage', 'mcp__design_reborn__match_design_nodes', '【重点组件】', '【多状态】', 'page-x / page-y', 'sideImage', '当前模型支持图片']) assert.ok(reborn.includes(expected), expected)
  assert.doesNotMatch(reborn, /【实现方式：不使用组件库】/)
  // 设计规则任务同样跟随模式；只读任务不谈 Reborn 组件。
  assert.match(designPrompt(project, workspace, '', 'rules', undefined, [], 'unknown', undefined, undefined, undefined, { library: 'none' }), /本项目不使用 Reborn 组件库/)
  assert.match(designPrompt(project, workspace, '', 'rules'), /项目已有 → Reborn → 自定义/)
  const read = designPrompt(project, workspace, '看一下选区', 'read', undefined, [], 'unknown', undefined, undefined, undefined, { library: 'none' })
  assert.match(read, /每个区块打算怎么实现/); assert.doesNotMatch(read, /对应的 Reborn 组件/)
  assert.match(workspaceInstructions, /library=none/)
  assert.deepEqual(builtInPrompts().map(item => item.id).filter(id => id.endsWith('-plain')), ['prepared-plain', 'rules-plain'])
})

test('原生模板检查：可点击的 div 算问题，遮罩层点空白关闭不算；缺 alt、缺 type 只提醒', () => {
  const found = plainTemplateIssues('Page.vue', `
    <div class="card" @click="open(item)">卡片</div>
    <div class="fixed inset-0" @click.self="close"></div>
    <span role="button" tabindex="0" @click="toggle" @keydown.enter="toggle">展开</span>
    <li @click.stop="pick(item)">选项</li>
    <button @click="submit">提交</button>
    <a @click="go">跳转</a>
    <img src="/banner.png">
    <img src="/logo.svg" alt="">
    <RebornButton>旧按钮</RebornButton>`)
  assert.equal(found.issues.length, 1)
  assert.match(found.issues[0]!, /<div> 绑定了点击却不是可操作元素/)
  assert.deepEqual(found.warnings.map(item => /<(\w+)>|RebornButton/.exec(item)?.[0]).sort(), ['<a>', '<button>', '<img>', '<li>', 'RebornButton'])
  // 组件库模式的规则（位图必须用 RebornImage）在原生模式下不出现，反之亦然。
  const template = '<img src="/banner.png" alt="海报" width="1200" height="400">'
  assert.match(templateIssues('Page.vue', template, []).issues.join('\n'), /请改用 RebornImage/)
  assert.deepEqual(templateIssues('Page.vue', template, [], [], 'none').issues, [])
})

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-plain-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.mastergo/export/banner/asset/images'), { recursive: true })
  await mkdir(join(root, 'public'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/banner/asset/images/original.png'), 'original-image')
  await writeFile(join(root, 'public/banner.png'), 'original-image')
  await writeFile(join(root, 'App.vue'), '<template><main data-design="3:1"><form role="search" data-design="3:2" @submit.prevent="search"><input type="search" aria-label="搜索" v-model="keyword"><button type="submit">搜索</button></form><img src="/banner.png" alt="海报" width="1200" height="400" data-design="3:3"><nav data-design="3:4"><button type="button" @click="select(1)">全部</button></nav></main></template>')
  const input = { requirements: [
    { node: '3:2 搜索', component: 'form', file: 'App.vue', pattern: 'search' },
    { node: '3:3 海报', component: 'img', file: 'App.vue', source: 'native' },
    { node: '3:4 分类', component: 'nav', file: 'App.vue' },
  ], assets: [{ node: '3:3 海报', exported: '.mastergo/export/banner/asset/images/original.png', used: 'public/banner.png' }], interactions: [{ node: '3:2 搜索', action: '输入后回车', expected: '发起搜索' }] }
  return { root, input }
}

test('审计：不使用组件库时登记原生标签，check 不再要求 Reborn 组件；同一份实现在组件库模式下不通过', async t => {
  const { root, input } = await fixture(t)
  const owner = {}
  let mode: ComponentLibrary = 'none'
  const reviews = new Reviews(undefined, undefined, () => mode)
  const plan = await reviews.plan(owner, root, input)
  assert.deepEqual(plan.issues, []); assert.equal(plan.ready, true); assert.equal(plan.components, 3)
  const check = await reviews.check(owner, root)
  assert.deepEqual(check.issues, []); assert.equal(check.ready, true)
  // 原生模式下登记 Reborn 组件被拒绝，并说明怎么改回组件库模式。
  await assert.rejects(reviews.plan(owner, root, { ...input, requirements: [{ node: '3:2 搜索', component: 'reborn-search-box', file: 'App.vue', source: 'reborn' }] }), /本次任务不使用组件库.*使用 Reborn 组件库/)
  // 可点击的 div 在原生模式下是 check 的问题。
  await writeFile(join(root, 'Card.vue'), '<template><div data-design="3:5" @click="open">卡片</div></template>')
  await reviews.plan(owner, root, { ...input, requirements: [...input.requirements, { node: '3:5 卡片', component: 'div', file: 'Card.vue' }] })
  assert.match((await reviews.check(owner, root)).issues.join('\n'), /Card\.vue：<div> 绑定了点击却不是可操作元素/)
  // 组件库模式：native 不可用；同样的原生实现会被要求换成 Reborn 组件。
  mode = 'reborn'
  await assert.rejects(reviews.plan(owner, root, { ...input, requirements: [{ node: '3:3 海报', component: 'img', file: 'App.vue', source: 'native' }] }), /source=native 只用于不使用组件库的任务/)
})

test('审计：位图在原生模式下不要求 RebornImage；项目设置里的模式可持久化', async t => {
  const node = (x: number, y: number, width: number, height: number, extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x, y, width, height }, ...extra })
  const image = { src: 'http://localhost/banner.png', naturalWidth: 1200, naturalHeight: 400, objectFit: 'cover' }
  const spec = { id: '3:3', tag: 'img', width: 1200, height: 400, bitmap: 'img' as const }
  assert.deepEqual(compareNode('3:1', spec, node(0, 0, 1200, 400, { image }), node(0, 0, 1920, 400), undefined, undefined).map(item => item.field), ['reborn-image'])
  assert.deepEqual(compareNode('3:1', spec, node(0, 0, 1200, 400, { image }), node(0, 0, 1920, 400), undefined, undefined, { library: 'none' }), [])
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'design-store-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new Store(dir)
  const initial = await store.workspace('/target')
  assert.equal(initial.library ?? '', '')
  const saved = await store.saveWorkspace('/target', { ...initial, library: 'none' })
  assert.equal(saved.library, 'none'); assert.equal((await store.workspace('/target')).library, 'none')
  await assert.rejects(store.saveWorkspace('/target', { ...saved, library: 'element' }), /reborn 或 none/)
})
