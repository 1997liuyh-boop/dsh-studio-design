import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatInteractions, interactionSkeleton, interactionTemplateIssues, mergeInteractions, parseInteractions, parseRequestInteractions, parseYamlSubset, syncInteractions, INTERACTIONS_PATH, type InteractionSpec } from '../studios/design/src/interactions.ts'
import { Reviews } from '../studios/design/src/review.ts'
import { designPrompt } from '../studios/design/src/prompt.ts'
import type { Manifest } from '../studios/design/src/reader.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'

/** 带两个区块、若干实例与一个登录态画板的清单。 */
function manifest(): Manifest {
  return {
    schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: 'f', pageId: 'M', nodeId: '3:1' }, root: { nodeId: '3:1', name: '首页', html: 'root.html' }, selection: { rule: 'r', maxBlocks: 40 }, variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 },
    blocks: [
      { index: 1, nodeId: '3:2', name: '顶部', tag: 'div', depth: 1, descendants: 3, instances: 3, dir: '.mastergo/export/01', assets: [], status: 'ok', durationMs: 1, components: [
        { nodeId: '46:1', name: '顶栏', props: { '未登陆': true, '已登录': false } }, { nodeId: '129:1', name: '顶部搜索栏', props: { '属性 1': 'PC' } }, { nodeId: '129:2', name: '站点导航' },
      ] },
      { index: 2, nodeId: '3:3', name: 'banner16:9', tag: 'div', depth: 1, descendants: 1, instances: 0, dir: '.mastergo/export/02', assets: [], status: 'ok', durationMs: 1, components: [] },
      { index: 3, nodeId: '3:4', name: '商品卡', tag: 'ui-component', depth: 2, descendants: 0, instances: 1, dir: '.mastergo/export/03', assets: [], status: 'ok', durationMs: 1, components: [{ nodeId: '3:4', name: '商品卡' }] },
      { index: 4, nodeId: '3:5', name: '商品卡', tag: 'ui-component', depth: 2, descendants: 0, instances: 1, dir: '.mastergo/export/04', assets: [], status: 'ok', durationMs: 1, components: [{ nodeId: '3:5', name: '商品卡' }] },
      { index: 5, nodeId: '3:6', name: '页脚', tag: 'div', depth: 1, descendants: 0, instances: 0, dir: '.mastergo/export/05', assets: [], status: 'ok', durationMs: 1, components: [] },
    ],
    frames: [{ nodeId: '3:9', name: '首页/登录态', state: '登录态', pageId: 'M', html: 'x', blocks: [], exports: [], status: 'ok' }],
    stateDeltas: [{ state: '登录态', frame: '3:9', kind: 'variant', name: '顶栏', nodeId: '46:9', baseNodeId: '46:1', from: '{"已登录":false}', to: '{"已登录":true}' }, { state: '登录态', frame: '3:9', kind: 'added', name: '登录弹层', nodeId: '9:1' }],
  }
}

test('骨架：按名称识别可交互区块与实例，同名只登记一次，状态属性与状态帧生成 state 条目', () => {
  const specs = interactionSkeleton(manifest())
  assert.deepEqual(specs.map(spec => [spec.id, spec.node, spec.type]), [
    ['state-顶栏', '46:1', 'state'], ['search-顶部搜索栏', '129:1', 'search'], ['tabs-站点导航', '129:2', 'tabs'], ['carousel-banner16-9', '3:3', 'carousel'], ['link-商品卡', '3:4', 'link'], ['state-登录态', '3:9', 'state'],
  ])
  assert.deepEqual(specs[0]!.states, ['未登陆', '已登录'])
  assert.equal(specs.find(spec => spec.id === 'link-商品卡')?.notes, '稿面出现 2 处，实现为同一组件')
  assert.match(specs.at(-1)!.notes!, /^差异：变体 顶栏（\{"已登录":false\} → \{"已登录":true\}）；新增 登录弹层$/)
  assert.ok(specs.every(spec => spec.trigger === '' && spec.response === ''))
})

test('YAML 子集写出后能原样解析；注释、引号与行内数组按预期处理，错误带行号', () => {
  const specs: InteractionSpec[] = [
    { id: 'carousel-banner16-9', node: '3:3', name: 'banner16:9', type: 'carousel', trigger: '点击右箭头', response: '切到下一张: 指示器 #2 高亮', states: ['默认', '末张'], data: { items: 'banners[]' }, file: 'app/pages/index.vue' },
    { id: 'state-登录态', node: '3:9', name: '首页/登录态', type: 'state', trigger: '', response: '', states: ['登录态'], notes: '差异：新增 登录弹层' },
  ]
  const yaml = formatInteractions(specs)
  assert.match(yaml, /^# 交互规范/)
  assert.match(yaml, /\n  - id: carousel-banner16-9\n    node: "3:3"\n    name: "banner16:9"\n    type: carousel\n    trigger: "点击右箭头"\n/)
  assert.match(yaml, /    # 提示：触发该状态的动作/)
  const parsed = parseInteractions(yaml)
  assert.equal(parsed.version, 1)
  assert.deepEqual(parsed.interactions, specs)
  // 手工编辑的写法：单引号、块序列、缩进注释、未知类型归 custom
  const handwritten = ["version: 1", "interactions:", "  - id: fab-侧边栏  # 右侧操作组", "    node: '3:7'", "    name: 侧边栏", "    type: whatever", "    trigger: 点击购物车", "    response: \"打开购物车抽屉\"", "    states:", "      - 展开", "      - 收起", "    data:", "      count: cart.count"].join('\n')
  const custom = parseInteractions(handwritten).interactions[0]!
  assert.deepEqual(custom, { id: 'fab-侧边栏', node: '3:7', name: '侧边栏', type: 'custom', trigger: '点击购物车', response: '打开购物车抽屉', states: ['展开', '收起'], data: { count: 'cart.count' } })
  assert.deepEqual(parseYamlSubset('a: [1, "x, y", \'z\']\nb:\n  c: ~\n'), { a: [1, 'x, y', 'z'], b: { c: null } })
  assert.throws(() => parseInteractions('interactions:\n  - id: a\n      bad: 1\n'), /第 3 行/)
  assert.throws(() => parseInteractions('interactions:\n  - id: a\n  - id: a\n'), /id 重复/)
  assert.throws(() => parseInteractions('interactions:\n  - id: "a\n'), /双引号未闭合/)
})

test('需求正文里的交互行写回：按 id、节点或名称匹配，未匹配的新建 custom 条目，已填写内容保留', () => {
  const supplements = parseRequestInteractions(['实现首页', '交互 顶部搜索栏：输入关键字并回车 → 跳转搜索结果页（mock）（状态：聚焦、有输入）', '- 交互：登录态: 点击登录 -> 顶栏显示头像', '交互 不存在的节点：点击 => 弹出提示', '交互 没有箭头的行：点击'].join('\n'))
  assert.deepEqual(supplements, [
    { node: '顶部搜索栏', trigger: '输入关键字并回车', response: '跳转搜索结果页（mock）', states: ['聚焦', '有输入'] },
    { node: '登录态', trigger: '点击登录', response: '顶栏显示头像', states: [] },
    { node: '不存在的节点', trigger: '点击', response: '弹出提示', states: [] },
  ])
  const existing = interactionSkeleton(manifest())
  existing[0]!.trigger = '人工填写'; existing[0]!.response = '保留'
  const { specs, supplemented } = mergeInteractions(existing, interactionSkeleton(manifest()), supplements)
  assert.deepEqual(supplemented, ['search-顶部搜索栏', 'state-登录态', 'custom-不存在的节点'])
  assert.equal(specs.find(spec => spec.id === 'state-顶栏')?.trigger, '人工填写')
  assert.deepEqual(specs.find(spec => spec.id === 'search-顶部搜索栏')?.states, ['聚焦', '有输入'])
  assert.equal(specs.find(spec => spec.id === 'state-登录态')?.response, '顶栏显示头像')
  assert.equal(specs.at(-1)?.type, 'custom')
  assert.equal(specs.length, existing.length + 1)
})

test('提示词：同步了交互规范时附【状态与交互】与【交互验收】段，否则不附', () => {
  const project: Project = { root: '/target', name: 'demo', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: { nuxt: '4' }, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/target', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  const summary = { path: INTERACTIONS_PATH, total: 2, pending: [{ id: 'link-商品卡', node: '3:4', name: '商品卡', hint: '点击 → 跳转' }], filled: [], supplemented: [] }
  const prompt = designPrompt(project, workspace, '实现首页', 'generate', undefined, [], 'supported', { path: 'docs/design/mastergo-manifest.json', blocks: [] }, undefined, summary)
  assert.match(prompt, /【状态与交互】docs\/design\/interactions\.yaml/)
  assert.match(prompt, /stateDeltas 列出同名节点跨帧的 added \/ removed/)
  assert.match(prompt, /data-design="<规范 id>"/)
  assert.match(prompt, /保留 mock 数据并写 \/\/ TODO/)
  assert.match(prompt, /【交互验收】交互由 design_review\(stage=interact\) 在宿主侧的浏览器里执行，不要自己写或运行 Playwright 脚本/)
  assert.ok(prompt.includes('"pending":[{"id":"link-商品卡"'))
  const plain = designPrompt(project, workspace, '实现首页', 'generate', undefined, [], 'supported', { path: 'docs/design/mastergo-manifest.json', blocks: [] })
  assert.doesNotMatch(plain, /【状态与交互】/)
  assert.doesNotMatch(plain, /【交互验收】/)
})

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-interactions-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('同步规范文件：首次生成骨架，再次运行保留人工填写并写回请求补充；解析失败不改写', async t => {
  const root = await temporaryRoot(t)
  const first = await syncInteractions(root, manifest(), '实现首页')
  assert.equal(first.total, 6); assert.equal(first.pending.length, 6); assert.deepEqual(first.filled, []); assert.deepEqual(first.supplemented, [])
  assert.equal(first.pending[1]!.hint.startsWith('输入关键字'), true)
  const written = await readFile(join(root, INTERACTIONS_PATH), 'utf8')
  const edited = written.replace('    trigger: ""\n    response: ""\n    states: ["未登陆", "已登录"]', '    trigger: "点击登录"\n    response: "切换为已登录"\n    states: ["未登陆", "已登录"]')
  assert.notEqual(edited, written)
  await writeFile(join(root, INTERACTIONS_PATH), edited, 'utf8')
  const second = await syncInteractions(root, manifest(), '实现首页\n交互 banner16:9：点击右箭头 → 切到下一张')
  assert.deepEqual(second.filled.map(item => item.id), ['state-顶栏', 'carousel-banner16-9'])
  assert.deepEqual(second.supplemented, ['carousel-banner16-9'])
  assert.equal(second.pending.length, 4)
  const content = await readFile(join(root, INTERACTIONS_PATH), 'utf8')
  assert.match(content, /trigger: "点击登录"/); assert.match(content, /trigger: "点击右箭头"/)
  await writeFile(join(root, INTERACTIONS_PATH), 'interactions:\n  - id: "oops\n', 'utf8')
  const broken = await syncInteractions(root, manifest(), '实现首页')
  assert.match(broken.issue!, /第 2 行.*未改写/)
  assert.equal(await readFile(join(root, INTERACTIONS_PATH), 'utf8'), 'interactions:\n  - id: "oops\n')
})

test('模板核对：缺少 data-design 元素或没有绑定算问题，待补条目与缺少 Playwright 脚本只提醒', () => {
  const specs: InteractionSpec[] = [
    { id: 'carousel-banner16-9', node: '3:3', name: 'banner16:9', type: 'carousel', trigger: '点击右箭头', response: '下一张', states: [] },
    { id: 'search-顶部搜索栏', node: '129:1', name: '顶部搜索栏', type: 'search', trigger: '回车', response: '搜索', states: [] },
    { id: 'state-登录态', node: '3:9', name: '登录态', type: 'state', trigger: '点击登录', response: '显示头像', states: ['登录态'] },
    { id: 'link-商品卡', node: '3:4', name: '商品卡', type: 'link', trigger: '', response: '', states: [] },
  ]
  const templates = new Map([['app/pages/index.vue', [
    '<RebornCarousel data-design="3:3" :pagination="{ type: \'dot\' }" @change="onSlide" />',
    '<RebornSearchBox data-design="search-顶部搜索栏" shape="circle" />',
    '<div\n  data-design="state-登录态"\n  v-if="loggedIn">头像</div>',
  ].join('\n')]])
  const report = interactionTemplateIssues(specs, templates, null)
  assert.deepEqual(report.issues, ['交互 search-顶部搜索栏：app/pages/index.vue 的 data-design 元素没有事件处理或状态绑定（需要 @事件、v-model、v-if / v-show 或 :disabled、:active、:loading 等）'])
  assert.ok(report.warnings.some(warning => warning.startsWith('待补交互：link-商品卡')))
  assert.ok(report.warnings.some(warning => warning.includes('由 design_review(stage=interact) 在宿主侧执行')))
  const missing = interactionTemplateIssues(specs.slice(0, 1), new Map([['a.vue', '<div data-design="x" @click="f" />']]), 'test("x", async ({ page }) => page.locator(\'[data-design="carousel-banner16-9"]\'))')
  assert.deepEqual(missing.issues, ['交互 carousel-banner16-9：实施文件中没有 data-design="carousel-banner16-9" 的元素（也可用节点 3:3），请在对应节点根元素上标记'])
  const covered = interactionTemplateIssues(specs.slice(0, 1), templates, 'page.locator(\'[data-design="carousel-banner16-9"]\')')
  assert.deepEqual(covered, { issues: [], warnings: [] })
  const uncovered = interactionTemplateIssues(specs.slice(0, 1), templates, 'test.skip()')
  assert.deepEqual(uncovered.warnings, ['交互 carousel-banner16-9：tests/design/interactions.spec.ts 没有覆盖该条目'])
})

test('design_review：plan 列出待补交互并要求已填写规范登记断言，check 按规范核对模板绑定', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, INTERACTIONS_PATH), formatInteractions([
    { id: 'carousel-banner', node: '3:3', name: '首页横幅轮播', type: 'carousel', trigger: '点击右箭头', response: '下一张', states: [] },
    { id: 'link-商品卡', node: '3:4', name: '商品卡', type: 'link', trigger: '', response: '', states: [] },
  ]), 'utf8')
  const review = new Reviews(), owner = {}
  const requirements = [{ node: '轮播', component: 'reborn-carousel', file: 'App.vue' }]
  // 断言的 node 与规范的 id、node、name 都对不上 → 问题；按 id 登记后通过
  const unregistered = await review.plan(owner, root, { requirements, interactions: [{ node: '轮播', action: '点击右箭头', expected: '下一张' }] })
  assert.equal(unregistered.ready, false)
  assert.ok(unregistered.issues.some(issue => issue.startsWith('交互规范 carousel-banner（首页横幅轮播）未登记为 interactions 断言')))
  assert.deepEqual(unregistered.specs, { path: INTERACTIONS_PATH, total: 2, pending: ['link-商品卡'] })
  assert.ok(unregistered.warnings.some(warning => warning.startsWith('待补交互：link-商品卡')))
  const planned = await review.plan(owner, root, { requirements, interactions: [{ node: 'carousel-banner', action: '点击右箭头', expected: '下一张' }, { node: '轮播', action: '点击右箭头', expected: '下一张' }] })
  assert.equal(planned.ready, true)
  const byName = await review.plan(owner, root, { requirements, interactions: [{ node: '首页横幅轮播', action: '点击右箭头', expected: '下一张' }, { node: '轮播', action: '点击右箭头', expected: '下一张' }] })
  assert.equal(byName.ready, true)
  await review.plan(owner, root, { requirements, interactions: [{ node: 'carousel-banner', action: '点击右箭头', expected: '下一张' }, { node: '轮播', action: '点击右箭头', expected: '下一张' }] })
  await writeFile(join(root, 'App.vue'), '<template><RebornCarousel data-design="carousel-banner" :pagination="{ type: \'dot\' }" /></template>', 'utf8')
  const unbound = await review.check(owner, root)
  assert.equal(unbound.ready, false)
  assert.deepEqual(unbound.issues, ['交互 carousel-banner：App.vue 的 data-design 元素没有事件处理或状态绑定（需要 @事件、v-model、v-if / v-show 或 :disabled、:active、:loading 等）'])
  await writeFile(join(root, 'App.vue'), '<template><RebornCarousel data-design="carousel-banner" :pagination="{ type: \'dot\' }" @change="onChange" /></template>', 'utf8')
  const bound = await review.check(owner, root)
  assert.deepEqual(bound.issues, [])
  assert.equal(bound.specs?.pending.length, 1)
  assert.match(bound.next, /stage=interact/)
  assert.ok(bound.warnings.some(warning => warning.includes('不需要自己写或运行 Playwright 脚本')))
  await mkdir(join(root, 'tests/design'), { recursive: true })
  await writeFile(join(root, 'tests/design/interactions.spec.ts'), 'page.locator(\'[data-design="carousel-banner"]\')', 'utf8')
  const scripted = await review.check(owner, root)
  assert.ok(!scripted.warnings.some(warning => warning.includes('interactions.spec.ts')))
  // 规范文件损坏时 plan 与 check 都报问题，不抛异常
  await writeFile(join(root, INTERACTIONS_PATH), 'interactions:\n  - id: "oops\n', 'utf8')
  const broken = await review.check(owner, root)
  assert.ok(broken.issues.some(issue => issue.startsWith('交互规范无法解析')))
  assert.equal(broken.specs?.issue?.startsWith('交互规范无法解析'), true)
})
