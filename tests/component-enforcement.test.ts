import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { componentRules, defaultRules, matchManifest } from '../studios/design/src/componentMap.ts'
import { Reviews, customAllowances } from '../studios/design/src/review.ts'

/** 首页顶部区块：顶部搜索栏是实例，签到只是实例内的文字节点；常见问题标题是普通文字节点。 */
const manifest = { schemaVersion: 1, blocks: [
  { nodeId: '3:2', name: '顶部', status: 'ok', assets: [], components: [{ nodeId: '129:1', name: '顶部搜索栏', width: 800, height: 48 }], spec: [{ id: '129:1/3:9', name: '签到', tag: 'span', text: '签到' }, { id: '129:1/3:8', name: '搜索', tag: 'span', text: '請輸入關鍵字' }] },
  { nodeId: '84:1', name: '容器 1', status: 'ok', assets: [], spec: [{ id: '84:2', name: '遇到問題?', tag: 'span', text: '遇到問題?' }, { id: '84:3', name: '如何購買?', tag: 'span', text: '如何購買?' }, { id: '84:4', name: '如何付款?', tag: 'span', text: '如何付款?' }] },
  // 页脚里单独一个「常見問題」链接与问句标题，不够 minPerBlock，不算问答列表。
  { nodeId: '84:9', name: '页脚', status: 'ok', assets: [], spec: [{ id: '84:9/1', name: '常見問題', tag: 'span', text: '常見問題' }, { id: '84:9/2', name: '還有疑問?', tag: 'span', text: '還有疑問?' }] },
] }

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-enforce-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
  for (const id of ['reborn-search-box', 'reborn-button', 'reborn-chip', 'reborn-collapse']) {
    await mkdir(join(root, 'app/components/' + id), { recursive: true })
    await writeFile(join(root, 'app/components/' + id + '/' + id + '.config.ts'), 'export default { variants: { size: { sm: "", md: "" } } }')
  }
  return { root, review: new Reviews(), owner: {} }
}

test('默认表：签到与常见问题按深匹配命中，签到要求伴随角标', () => {
  const rules = componentRules({ schemaVersion: 1, rules: defaultRules })
  const result = matchManifest(rules, manifest)
  const names = Object.fromEntries(result.matched.map(hit => [hit.name, hit]))
  assert.equal(names['顶部搜索栏']!.rule.component, 'reborn-search-box')
  const checkin = result.matched.find(hit => hit.rule.component === 'reborn-button')!
  assert.deepEqual(checkin.nodeIds, ['129:1/3:9']); assert.deepEqual(checkin.rule.with, ['reborn-chip'])
  const faq = result.matched.find(hit => hit.rule.component === 'reborn-collapse')!
  assert.deepEqual(faq.nodeIds, ['84:2', '84:3', '84:4'], '同一区块三行问句才算问答列表')
  assert.ok(!result.matched.some(hit => hit.nodeIds.some(id => id.startsWith('84:9'))), '页脚里的单个链接与问句不命中')
  assert.ok(!result.matched.some(hit => hit.nodeIds.includes('129:1/3:8')), '实例内的「搜索」文字不重复命中')
  assert.throws(() => componentRules({ schemaVersion: 1, rules: [{ pattern: 'x', match: ['x'], component: 'reborn-button', with: ['chip'] }] }), /with/)
  assert.deepEqual(customAllowances('还原首页，允许自定义 侧边栏，允许自定义：页脚。'), ['侧边栏', '页脚'])
})

test('plan：命中实例不接受 custom，组件登记错误与缺伴随组件都拒绝；用户允许的节点可自定义', async t => {
  const { root, review, owner } = await fixture(t)
  const base = { interactions: [{ node: '129:1 顶部搜索栏', action: '输入后回车', expected: '跳转结果' }, { node: '129:1/3:9 签到', action: '点击', expected: '进入签到' }, { node: '84:2 遇到問題', action: '点击题目', expected: '展开答案' }] }
  const custom = await review.plan(owner, root, { ...base, requirements: [
    { node: '129:1 顶部搜索栏', component: 'HomeSearch', file: 'App.vue', source: 'custom', evidence: '稿面搜索框有站点选择，自写更方便一些' },
    { node: '129:1/3:9 签到', component: 'reborn-button', file: 'App.vue' },
    { node: '84:2 遇到問題', component: 'reborn-tabs', file: 'App.vue' },
  ] })
  assert.equal(custom.ready, false)
  assert.ok(custom.issues.some(issue => issue.includes('129:1 顶部搜索栏：命中映射') && issue.includes('不接受 custom')))
  assert.ok(custom.issues.some(issue => issue.includes('签到') && issue.includes('伴随组件 reborn-chip')))
  assert.ok(custom.issues.some(issue => issue.includes('84:2 遇到問題：命中映射') && issue.includes('应使用 reborn-collapse，登记的是 reborn-tabs')))
  const good = await review.plan(owner, root, { ...base, requirements: [
    { node: '129:1 顶部搜索栏', component: 'reborn-search-box', file: 'App.vue' },
    { node: '129:1/3:9 签到', component: 'reborn-button', file: 'App.vue' },
    { node: '129:1/3:9 签到角标', component: 'reborn-chip', file: 'App.vue' },
    { node: '84:2 遇到問題', component: 'reborn-collapse', file: 'App.vue' },
  ] })
  assert.equal(good.ready, true, good.issues.join('\n'))
  // 用户在需求里允许自定义侧边栏 → 对应节点的 custom 放行；其他命中仍不放行。
  review.allow(owner, ['顶部搜索栏'])
  const allowed = await review.plan(owner, root, { ...base, requirements: [
    { node: '129:1 顶部搜索栏', component: 'HomeSearch', file: 'App.vue', source: 'custom', pattern: 'search', evidence: '用户要求保留现有搜索实现，见需求' },
    { node: '129:1/3:9 签到', component: 'reborn-button', file: 'App.vue' },
    { node: '129:1/3:9 签到角标', component: 'reborn-chip', file: 'App.vue' },
    { node: '84:2 遇到問題', component: 'reborn-collapse', file: 'App.vue' },
  ] })
  assert.equal(allowed.ready, true, allowed.issues.join('\n'))
})

test('plan：本次实现文件不能充当项目已有组件的源码依据', async t => {
  const { root, review, owner } = await fixture(t)
  await mkdir(join(root, 'app/components/guide'), { recursive: true })
  await writeFile(join(root, 'app/components/guide/Header.vue'), '<template><input /></template>')
  const result = await review.plan(owner, root, { requirements: [
    { node: '3:9 顶栏', component: 'GuideHeader', file: 'app/components/guide/Header.vue', source: 'project', pattern: 'layout', evidence: 'app/components/guide/Header.vue' },
    { node: '129:1 顶部搜索栏', component: 'reborn-search-box', file: 'App.vue' }, { node: '129:1/3:9 签到', component: 'reborn-button', file: 'App.vue' }, { node: '签到角标', component: 'reborn-chip', file: 'App.vue' }, { node: '84:2 遇到問題', component: 'reborn-collapse', file: 'App.vue' },
  ], interactions: [{ node: '129:1 顶部搜索栏', action: '回车', expected: '跳转' }, { node: '129:1/3:9 签到', action: '点击', expected: '签到' }, { node: '84:2 遇到問題', action: '点击', expected: '展开' }] })
  assert.ok(result.issues.some(issue => issue.includes('是本次登记的实现文件，不算项目已有组件')), result.issues.join('\n'))
})

test('check：按 data-design 定位到渲染实例的文件核对组件标签与伴随组件', async t => {
  const { root, review, owner } = await fixture(t)
  const input = { requirements: [
    { node: '129:1 顶部搜索栏', component: 'reborn-search-box', file: 'app/components/SearchBar.vue' },
    { node: '129:1/3:9 签到', component: 'reborn-button', file: 'app/components/SearchBar.vue' },
    { node: '129:1/3:9 签到角标', component: 'reborn-chip', file: 'app/components/SearchBar.vue' },
    { node: '84:2 遇到問題', component: 'reborn-collapse', file: 'app/components/Faq.vue' },
  ], interactions: [{ node: '129:1 顶部搜索栏', action: '输入后回车', expected: '跳转结果' }, { node: '129:1/3:9 签到', action: '点击', expected: '进入签到' }, { node: '84:2 遇到問題', action: '点击题目', expected: '展开答案' }] }
  assert.equal((await review.plan(owner, root, input)).ready, true)
  await mkdir(join(root, 'app/components'), { recursive: true })
  // 搜索栏文件里签到仍是自绘：有 RebornButton 但没有 RebornChip；FAQ 文件用静态列表。
  await writeFile(join(root, 'app/components/SearchBar.vue'), '<template><div data-design="129:1"><RebornSearchBox size="sm" /><RebornButton data-design="129:1/3:9">签到<span class="badge">1</span></RebornButton></div></template>')
  await writeFile(join(root, 'app/components/Faq.vue'), '<template><section><h2 data-design="84:2">遇到問題?</h2><ul><li>如何購買?</li></ul><RebornCollapse v-if="false" /></section></template>')
  const report = await review.check(owner, root)
  assert.ok(report.issues.some(issue => issue.includes('映射命中未实现') && issue.includes('app/components/SearchBar.vue') && issue.includes('没有 reborn-chip 标签')), report.issues.join('\n'))
  assert.ok(!report.issues.some(issue => issue.includes('没有 reborn-collapse 标签')), '渲染 FAQ 标题的文件里有折叠标签即通过')
  await writeFile(join(root, 'app/components/SearchBar.vue'), '<template><div data-design="129:1"><RebornSearchBox size="sm" /><RebornButton data-design="129:1/3:9">签到<RebornChip text="1" /></RebornButton></div></template>')
  const fixed = await review.check(owner, root)
  assert.ok(!fixed.issues.some(issue => issue.includes('映射命中未实现')), fixed.issues.join('\n'))
})

test('项目映射表缺少新默认规则时自动补到末尾并写回，项目自己的规则仍在前', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-map-merge-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/component-map.json'), JSON.stringify({ schemaVersion: 1, inheritDefaults: true, rules: [{ pattern: '站点导航', match: ['站点导航'], component: 'reborn-tabs' }] }))
  const { loadComponentMap } = await import('../studios/design/src/componentMapStore.ts')
  // 完全手写（没有 inheritDefaults 也不是骨架说明）的表保持原样。
  await writeFile(join(root, 'docs/design/handwritten.json'), '')
  const map = await loadComponentMap(root, { create: true })
  assert.equal(map.source, 'project')
  assert.equal(map.rules[0]!.component, 'reborn-tabs')
  assert.ok(map.rules.some(rule => rule.component === 'reborn-collapse' && rule.deep), '新默认规则已补入')
  assert.ok(map.warnings.some(warning => warning.includes('补充了')))
  const saved = JSON.parse(await readFile(join(root, 'docs/design/component-map.json'), 'utf8')) as { rules: { pattern: string }[] }
  assert.equal(saved.rules[0]!.pattern, '站点导航'); assert.equal(saved.rules.length, map.rules.length)
  const again = await loadComponentMap(root)
  assert.ok(!again.warnings.some(warning => warning.includes('补充了')), '已写回后不再提醒')
})
