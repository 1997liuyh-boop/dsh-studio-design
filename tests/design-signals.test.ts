import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultRules, componentSection, matchManifest, unmappedSection, type ComponentRule } from '../studios/design/src/componentMap.ts'
import { designRoot, manifestSummary, parseNodeTree, readSignals, reusableManifest, type BlockRecord, type DesignNode, type Manifest } from '../studios/design/src/reader.ts'
import { assembleTree, detectSignals, lengthValue, type DesignSignal } from '../studios/design/src/signals.ts'
import { blockSpec } from '../studios/design/src/spec.ts'
import { loadKnowledge } from '../studios/design/src/knowledge.ts'
import { resolveMapping } from '../studios/design/src/knowledgeMapping.ts'
import { Reviews } from '../studios/design/src/review.ts'

/**
 * 夹具是帮助中心页（MasterGo 72:002278）当时的真实导出结构：那次还原把下划线搜索做成去掉外框的 RebornSearchBox、
 * 购物车与头像角标拼成碎图、问答列表做成一排按钮、站点选择做成随文字撑开。节点名都看不出是组件，只能靠结构认。
 */
const fixture = (name: string) => readFile(new URL('./fixtures/help/' + name, import.meta.url), 'utf8')
const [navHtml, searchHtml, faqHtml, sitesHtml] = await Promise.all(['nav.html', 'search.html', 'faq.html', 'sites.html'].map(fixture))
const tree = (html: string) => designRoot(parseNodeTree(html))!
const knowledgeDir = fileURLToPath(new URL('../upstream/reborn/knowledge/', import.meta.url))
const byKind = (signals: DesignSignal[], kind: DesignSignal['kind']) => signals.filter(signal => signal.kind === kind)

test('结构信号：帮助中心页的五处结构都能从导出结构认出来，普通区块不产生信号', () => {
  const nav = detectSignals(tree(navHtml))
  const trigger = byKind(nav, 'select-trigger')
  assert.equal(trigger.length, 1)
  assert.equal(trigger[0]!.name, '按钮内容'); assert.equal(trigger[0]!.text, 'ALL')
  assert.deepEqual([trigger[0]!.style?.width, trigger[0]!.style?.sizing?.width], [144, 'fixed'], '站点选择是稿面定宽 144px')
  const badges = byKind(nav, 'corner-badge')
  assert.deepEqual(badges.map(badge => badge.text), ['99', '10'], '头像与购物车图标角上的数字')
  assert.ok(badges.every(badge => badge.facts?.position === 'top-right' && badge.style?.height === 16))
  assert.equal(badges[1]!.name, '黄点提示')
  assert.equal(nav.length, 3, '导航栏其余节点（站点链接、图标、文字）不产生信号')

  const search = detectSignals(tree(searchHtml))
  assert.equal(search.length, 1)
  assert.deepEqual([search[0]!.kind, search[0]!.nodeId, search[0]!.name, search[0]!.style?.border], ['underline-field', '181:308522', '搜索', 'bottom'])
  assert.equal(search[0]!.text, 'Please enter the brand to search')
  assert.equal(search[0]!.style?.height, 24, '输入行高度取行里最高的图标')

  const faq = detectSignals(tree(faqHtml))
  const list = byKind(faq, 'selection-list')[0]!, rows = byKind(faq, 'accordion')[0]!
  assert.deepEqual([list.nodeId, list.facts?.orientation, list.facts?.members, list.facts?.selected], ['65:051639', 'vertical', 5, '65:051679'])
  assert.deepEqual([rows.nodeId, rows.facts?.members], ['65:051146', 10])
  assert.ok(rows.covers!.length > 20 && list.covers!.includes('65:051679/3:197202'), '结构子树里的节点都被这处结构认领')
  assert.equal(faq.length, 2, '列表里的各行不再单独报信号')

  assert.deepEqual(detectSignals(tree(sitesHtml)), [], '站点与物流两段是普通图文网格')
})

test('结构信号偏保守：页脚栏目、标题下划线、全是同一图标的入口列表都不算', () => {
  const parse = (html: string) => detectSignals(parseNodeTree(html))
  // 页脚栏目：一列链接顶上压一个加粗标题，没有任何一项带底色。
  assert.deepEqual(parse('<div data-node-id="1:1" data-name="栏目" style="display: flex; flex-direction: column; gap: 8px"><span data-node-id="1:2" data-name="t" style="font-weight: 700">About</span><span data-node-id="1:3" data-name="t">Company</span><span data-node-id="1:4" data-name="t">Careers</span><span data-node-id="1:5" data-name="t">Press</span></div>'), [])
  // 标题下面压一条装饰线：文字加粗、颜色是正文色，不像输入。
  assert.deepEqual(parse('<div data-node-id="2:1" data-name="标题" style="display: flex; flex-direction: column; gap: 4px"><p data-node-id="2:2" data-name="Popular" style="color: #252626; font-size: 30px; font-weight: 700">Popular Shipping Methods</p><div data-node-id="2:3" data-name="矩形 1" style="height: 2px; align-self: stretch; background: #E5374F"></div></div>'), [])
  // 每行都是同一张箭头图标、没有展开样例：可能只是一列入口，不认成展开收起列表。
  const row = (id: number) => '<div data-node-id="3:' + id + '" data-name="行" style="display: flex; align-items: center"><p data-node-id="3:' + id + '1" data-name="t">Order ' + id + '</p><img src="./asset/icons/arrow.svg" data-node-id="3:' + id + '2" data-name="icon" style="width: 24px; height: 24px" /></div>'
  assert.deepEqual(parse('<div data-node-id="3:0" data-name="列表" style="display: flex; flex-direction: column">' + [1, 2, 3, 4].map(row).join('') + '</div>'), [])
  // 按钮上的文字 + 向右箭头（See all →）不是下拉触发器：图标名不像下拉箭头。
  assert.deepEqual(parse('<div data-node-id="4:1" data-name="btn-文字按钮" style="display: flex; align-items: center; gap: 4px"><span data-node-id="4:2" data-name="See all">See all</span><img src="./asset/icons/svg_1.svg" data-node-id="4:3" data-name="icon/20/right" style="width: 20px; height: 20px" /></div>'), [])
  // 约束定位导出成 calc：100% - 24px + 16px 在 24 宽的宿主里是 16。
  assert.equal(lengthValue('calc(100% - 24px + 16px)', 24), 16)
  assert.equal(lengthValue('calc(100% - 24px + -8px)', 24), -8)
  assert.equal(lengthValue('15px', 24), 15); assert.equal(lengthValue('50%', 24), 12); assert.equal(lengthValue('auto', 24), undefined)
})

test('拼树：被拆进不同区块的问答行接回根结构后仍能整体识别', () => {
  const faq = tree(faqHtml)
  const find = (node: DesignNode, id: string): DesignNode | undefined => node.id === id ? node : node.children.map(child => find(child, id)).find(Boolean)
  const list = find(faq, '65:051146')!
  // 根结构里每一行只是一个没展开的占位节点，展开结构在各自区块的导出里。
  const blocks = new Map<string, DesignNode>()
  const placeholder = (node: DesignNode): DesignNode => { blocks.set(node.id!, node); return { tag: 'ui-component', id: node.id, name: node.name, depth: node.depth, children: [], descendants: 0, instances: 1 } }
  const root: DesignNode = { ...list, children: list.children.map(child => child.id && child.children.length ? placeholder(child) : child) }
  assert.deepEqual(detectSignals(root), [], '没有展开结构时看不出来')
  const assembled = detectSignals(assembleTree(root, blocks), id => blocks.has(id) ? id : undefined)
  assert.deepEqual(assembled.map(signal => [signal.kind, signal.facts?.members]), [['accordion', 10]])
})

/** 用夹具拼一份 manifest：区块带规格表，实例按当时根结构里的名字给出。 */
function helpManifest(signals: DesignSignal[]) {
  const block = (nodeId: string, name: string, html: string, components: { nodeId: string; name: string; props?: Record<string, string> }[] = []) => ({ nodeId, name, status: 'ok' as const, assets: [], components, spec: blockSpec(parseNodeTree(html)) })
  return { schemaVersion: 1 as const, blocks: [
    block('65:070014', '导航栏', navHtml, [{ nodeId: '65:070014/3:221792', name: '搜索框' }, { nodeId: '65:070014/3:221838', name: 'icon-顶部导航（嵌套组件可换内容）' }, { nodeId: '9:1', name: '计数器', props: { 尺寸: '40' } }, { nodeId: '9:2', name: '分割线' }, { nodeId: '9:3', name: '装饰块' }]),
    block('181:308522', '搜索', searchHtml, [{ nodeId: '181:308522', name: '搜索' }]),
    block('65:051144', '容器 2736', faqHtml, ['65:051679', '65:051653', '65:051648', '65:051658', '65:051672'].map(nodeId => ({ nodeId, name: '左侧导航单元' }))),
  ], signals }
}
const helpSignals = () => [...detectSignals(tree(navHtml)), ...detectSignals(tree(searchHtml)), ...detectSignals(tree(faqHtml))]

test('知识库判定：结构信号落到组件并优先于按名字的默认规则，映射表没覆盖的实例给出建议', async () => {
  const knowledge = await loadKnowledge(knowledgeDir)
  assert.ok(knowledge?.hasSignals, '内置知识库带结构信号规则')
  const manifest = helpManifest(helpSignals())
  const plain = matchManifest(defaultRules, manifest)
  assert.equal(plain.matched.find(hit => hit.name === '搜索')?.rule.component, 'reborn-search-box', '只按名字时，下划线搜索被默认表认成搜索框')
  assert.ok(plain.unmatched.some(group => group.name === '左侧导航单元'), '只按名字时，侧栏五项留在待映射里')
  assert.deepEqual(resolveMapping(defaultRules, manifest), plain, '没有知识库时与原来的匹配完全一致')

  const result = resolveMapping(defaultRules, manifest, knowledge)
  const structural = Object.fromEntries(result.matched.filter(hit => hit.rule.origin === 'signal').map(hit => [hit.nodeIds[0]!, hit]))
  const search = structural['181:308522']!
  assert.equal(search.rule.component, 'reborn-input'); assert.deepEqual(search.rule.requires, ['variant="underlined"'])
  assert.ok(search.usage?.[0]?.attrs.includes('variant="underlined"') && search.usage[0].attrs.includes('size="sm"'), '按稿面取值：下划线变体、24px 对应 sm')
  assert.ok(!result.matched.some(hit => hit.rule.component === 'reborn-search-box' && hit.nodeIds.includes('181:308522')), '默认表按名字的搜索框命中被结构判定取代')
  assert.ok(result.matched.some(hit => hit.rule.component === 'reborn-search-box' && hit.nodeIds.includes('65:070014/3:221792')), '导航栏真正的搜索框仍按映射表命中')
  assert.equal(structural['65:070014/3:221838/181:222038']!.rule.component, 'reborn-chip')
  assert.ok(structural['65:070014/3:221838/181:222038']!.usage?.[0]?.attrs.includes('text="10"'))
  assert.ok(structural['65:070014/3:221838/181:222038']!.nodeIds.includes('65:070014/3:221838'), '角标的宿主也可以承载 data-design')
  assert.equal(structural['65:051639']!.rule.component, 'reborn-menu')
  assert.deepEqual(structural['65:051639']!.nodeIds.slice(1), ['65:051679', '65:051653', '65:051648', '65:051658', '65:051672'])
  assert.equal(structural['65:051146']!.rule.component, 'reborn-collapse')
  assert.ok(!result.unmatched.some(group => group.name === '左侧导航单元'), '侧栏五项已归入互斥选择组，不再待映射')
  assert.ok(result.hints?.some(hint => hint.includes('按钮内容') && hint.includes('144')), '下拉触发器只作提示，并带出定宽 144px')
  // 映射表没覆盖的实例：知识库有把握的给建议，分割线按「不是组件」忽略，认不出的留在待映射。
  assert.deepEqual(result.suggested?.map(hit => [hit.name, hit.rule.component]), [['计数器', 'reborn-input-number']])
  assert.ok(result.ignored.some(hit => hit.name === '分割线'))
  assert.deepEqual(result.unmatched.map(group => group.name), ['装饰块'])

  // 项目自己写进映射表的规则优先于结构判定。
  const own: ComponentRule[] = [{ pattern: '项目搜索行', match: ['/^搜索$/'], component: 'reborn-search-box' }, ...defaultRules]
  const kept = resolveMapping(own, manifest, knowledge)
  assert.equal(kept.matched.find(hit => hit.nodeIds.includes('181:308522'))?.rule.pattern, '项目搜索行')
  assert.ok(kept.hints?.some(hint => hint.includes('项目映射表已有规则')))

  // 提示词与实现清单都写出结构判定、必须写的属性与知识库建议。
  const section = componentSection({ path: 'docs/design/component-map.json', source: 'default', rules: defaultRules, result })
  for (const text of ['结构判定（5 处', '标签上必须写 variant="underlined"', '按稿面取值', '知识库建议（1 种实例', 'reborn-input-number', '选型提示']) assert.ok(section.includes(text), text)
  const checklist = unmappedSection(result)
  assert.ok(checklist.includes('结构判定（按导出结构识别') && checklist.includes('→ reborn-collapse') && checklist.includes('知识库建议'))
})

async function project(t: TestContext, manifest: object) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-signals-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
  const configs: Record<string, string> = { 'reborn-input': 'export default { variants: { size: { sm: "", md: "", lg: "" }, variant: { outlined: "", filled: "", borderless: "", underlined: "" } } }' }
  for (const id of ['reborn-input', 'reborn-search-box', 'reborn-button', 'reborn-chip', 'reborn-menu', 'reborn-collapse', 'reborn-dropdown']) {
    await mkdir(join(root, 'app/components/' + id), { recursive: true })
    await writeFile(join(root, 'app/components/' + id + '/' + id + '.config.ts'), configs[id] ?? 'export default { variants: { size: { sm: "", md: "", lg: "" } } }')
  }
  return { root, review: new Reviews(undefined, () => loadKnowledge(knowledgeDir)), owner: {} }
}

test('plan 与 check：结构判定强制执行，用 ui 覆盖仿造变体被知识库用法规则拦下', async t => {
  const signals = [...detectSignals(tree(searchHtml)), ...detectSignals(tree(faqHtml))]
  const manifest = { schemaVersion: 1, blocks: [
    { nodeId: '181:308522', name: '搜索', status: 'ok', assets: [], components: [{ nodeId: '181:308522', name: '搜索' }], spec: blockSpec(parseNodeTree(searchHtml)) },
    { nodeId: '65:051144', name: '容器 2736', status: 'ok', assets: [], components: [{ nodeId: '9:1', name: '计数器' }], spec: blockSpec(parseNodeTree(faqHtml)) },
  ], signals }
  const { root, review, owner } = await project(t, manifest)
  const interactions = [{ node: '181:308522 搜索', action: '输入后回车', expected: '保留输入' }]
  // 当时的登记：搜索行用搜索框、侧栏与问答自写、计数器没提。
  const wrong = await review.plan(owner, root, { interactions, requirements: [
    { node: '181:308522 搜索', component: 'reborn-search-box', file: 'app/components/help/HelpHero.vue' },
    { node: '65:051639 侧栏', component: 'HelpNav', file: 'app/components/help/HelpFaq.vue', source: 'custom', pattern: 'menu', evidence: '稿面只有五个链接，手写 a 标签更直接' },
    { node: '65:051146 问答', component: 'reborn-button', file: 'app/components/help/HelpFaq.vue' },
  ] })
  assert.equal(wrong.ready, false)
  const has = (issues: string[], ...parts: string[]) => issues.some(issue => parts.every(part => issue.includes(part)))
  assert.ok(has(wrong.issues, '181:308522 搜索', '结构判定', '应使用 reborn-input', '登记的是 reborn-search-box'), wrong.issues.join('\n'))
  assert.ok(has(wrong.issues, '65:051639 侧栏', '结构判定', '不接受 custom'), wrong.issues.join('\n'))
  assert.ok(has(wrong.issues, '65:051146 问答', '应使用 reborn-collapse'), wrong.issues.join('\n'))
  assert.ok(has(wrong.issues, '知识库建议未表态', '计数器', 'reborn-input-number'), wrong.issues.join('\n'))

  const requirements = [
    { node: '181:308522 搜索', component: 'reborn-input', file: 'app/components/help/HelpHero.vue' },
    { node: '65:051639 侧栏', component: 'reborn-menu', file: 'app/components/help/HelpFaq.vue' },
    { node: '65:051146 问答', component: 'reborn-collapse', file: 'app/components/help/HelpFaq.vue' },
    { node: '9:1 计数器', component: 'reborn-input-number', file: 'app/components/help/HelpFaq.vue' },
  ]
  const planned = await review.plan(owner, root, { interactions, requirements })
  assert.equal(planned.ready, true, planned.issues.join('\n'))

  await mkdir(join(root, 'app/components/help'), { recursive: true })
  const faqFile = '<template><section><RebornMenu data-design="65:051639" :ui="{ root: \'w-[224px]\' }"><RebornMenuItem index="a">A</RebornMenuItem></RebornMenu><div data-design="65:051146"><RebornCollapse v-model="open"><span>Q</span><template #content>A</template></RebornCollapse></div><RebornInputNumber data-design="9:1" /></section></template>'
  await writeFile(join(root, 'app/components/help/HelpFaq.vue'), faqFile)
  // 当时的写法：RebornSearchBox 去掉外框、另画一条线。
  await writeFile(join(root, 'app/components/help/HelpHero.vue'), '<template><div><RebornSearchBox data-design="181:308522" :show-dropdown="false" :ui="{ root: \'w-full\', control: \'h-[44px] rounded-none border-0 bg-transparent px-0\' }" /><span class="h-[1px] w-full bg-ink" /></div></template>')
  const copied = await review.check(owner, root)
  assert.ok(has(copied.issues, '映射命中未实现', '下划线输入「搜索」', '没有 reborn-input 标签'), copied.issues.join('\n'))
  assert.ok(has(copied.issues, 'HelpHero.vue:1', 'search-box-as-underline'), copied.issues.join('\n'))

  // 换成 RebornInput 但没用下划线变体，再用 ui 去描边：必须写的属性没落实，绕行写法也被拦下。
  await writeFile(join(root, 'app/components/help/HelpHero.vue'), '<template><RebornInput data-design="181:308522" variant="filled" :ui="{ wrapper: \'border-0 bg-transparent\', wraper: \'px-0\' }" /></template>')
  const bypass = await review.check(owner, root)
  assert.ok(has(bypass.issues, '结构判定未落实', '<RebornInput>', 'variant="underlined"'), bypass.issues.join('\n'))
  assert.ok(has(bypass.issues, 'input-variant-bypass'), bypass.issues.join('\n'))
  assert.ok(has(bypass.issues, 'ui-key', 'wraper'), bypass.issues.join('\n'))

  await writeFile(join(root, 'app/components/help/HelpHero.vue'), '<template><RebornInput data-design="181:308522" v-model="keyword" variant="underlined" size="sm" :ui="{ input: \'text-[14px]\' }"><template #suffix><img src="/help/icons/search.svg" alt="" /></template></RebornInput></template>')
  const fixed = await review.check(owner, root)
  assert.ok(!fixed.issues.some(issue => /结构判定|映射命中|用法规则/.test(issue)), fixed.issues.join('\n'))
  // 问答行改回按钮 + aria-expanded：折叠组件标签没了算问题，手写折叠面板给出提醒。
  await writeFile(join(root, 'app/components/help/HelpFaq.vue'), faqFile.replace(/<RebornCollapse[\s\S]*?<\/RebornCollapse>/, '<RebornButton variant="soft" :aria-expanded="open" @click="open = !open">Q</RebornButton><p v-if="open">A</p>'))
  const manual = await review.check(owner, root)
  assert.ok(has(manual.issues, '映射命中未实现', '展开收起列表', '没有 reborn-collapse 标签'), manual.issues.join('\n'))
  assert.ok(has(manual.warnings, 'button-as-collapse'), manual.warnings.join('\n'))
})

test('预读：结构信号写进清单与摘要，没有信号字段的旧清单不复用', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-signals-read-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.mastergo/export/01-faq'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/01-faq/faq.html'), faqHtml)
  // 导出 HTML 引用的图标要真实落盘，清单复用时会核对。
  await mkdir(join(root, '.mastergo/export/01-faq/asset/icons'), { recursive: true })
  for (const [, file] of faqHtml.matchAll(/src="\.\/asset\/icons\/([^"]+)"/g)) await writeFile(join(root, '.mastergo/export/01-faq/asset/icons', file!), '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>')
  const record = { nodeId: '65:051144', name: '容器 2736', tag: 'div', depth: 1, descendants: 80, instances: 0, components: [], index: 1, dir: '.mastergo/export/01-faq', html: '.mastergo/export/01-faq/faq.html', assets: [], status: 'ok', durationMs: 1 } satisfies BlockRecord
  // 根结构里该区块只是一个占位节点；读不到导出文件的区块不影响其余区块。
  const rootNode: DesignNode = { tag: 'div', id: '72:1', name: 'FAQ', depth: 0, descendants: 1, instances: 0, children: [{ tag: 'div', id: '65:051144', name: '容器 2736', depth: 1, descendants: 0, instances: 0, children: [] }] }
  const signals = await readSignals(root, rootNode, [record, { ...record, nodeId: '1:404', html: '.mastergo/export/missing.html' }])
  assert.deepEqual(signals.map(signal => [signal.kind, signal.block]), [['selection-list', '65:051144'], ['accordion', '65:051144']])
  const manifest: Manifest = { schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '2', nodeId: '72:1' }, root: { nodeId: '72:1', name: 'FAQ', html: '.mastergo/export/01-faq/faq.html', screenshot: { status: 'skipped' } }, selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 }, blocks: [record], variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 }, signals }
  const summary = manifestSummary(manifest) as { signals: { kind: string; nodeId: string; evidence: string }[] }
  assert.deepEqual(summary.signals.map(signal => signal.kind), ['selection-list', 'accordion'])
  assert.ok(summary.signals[1]!.evidence.includes('10 行'))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  const target = { fileId: '1', pageId: '2', nodeId: '72:1' }
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify({ ...manifest, anomalies: [] }))
  assert.ok(await reusableManifest(root, '72:1', '还原页面', target), '带结构信号与数据异常字段的清单可以复用')
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
  assert.equal(await reusableManifest(root, '72:1', '还原页面', target), null, '没有数据异常字段的清单是旧版预读写的，重新预读')
  const { signals: _dropped, ...legacy } = { ...manifest, anomalies: [] }
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(legacy))
  assert.equal(await reusableManifest(root, '72:1', '还原页面', target), null, '旧版清单没有结构信号，重新预读')
})

test('「faq」只是主题词：名叫 faq 的分类卡片不再被强制成折叠面板，由骨架生成的项目表同步撤回', async t => {
  const { loadComponentMap } = await import('../studios/design/src/componentMapStore.ts')
  const { retiredMatches } = await import('../studios/design/src/componentMap.ts')
  // 帮助中心页的五张分类卡片：实例名就叫「faq」，里面是一张图和一个标题。
  const cards = { schemaVersion: 1 as const, blocks: [
    { nodeId: '181:308507', name: '容器 132434', status: 'ok' as const, assets: [], components: ['181:308540', '181:308530', '181:308525', '181:308535', '181:308543'].map(nodeId => ({ nodeId, name: 'faq' })), spec: [] },
    { nodeId: '84:1', name: '容器 1', status: 'ok' as const, assets: [], spec: [{ id: '84:2', name: '遇到問題?', tag: 'span', text: '遇到問題?' }, { id: '84:3', name: '如何購買?', tag: 'span', text: '如何購買?' }, { id: '84:4', name: '如何付款?', tag: 'span', text: '如何付款?' }] },
  ] }
  const plain = matchManifest(defaultRules, cards)
  assert.ok(!plain.matched.some(hit => hit.name === 'faq'), '默认表不再按名字把 faq 实例认成折叠面板')
  assert.deepEqual(plain.matched.find(hit => hit.rule.component === 'reborn-collapse')?.nodeIds, ['84:2', '84:3', '84:4'], '三行问句仍按深匹配命中')
  const resolved = resolveMapping(defaultRules, cards, await loadKnowledge(knowledgeDir))
  assert.ok(!resolved.matched.some(hit => hit.name === 'faq') && !resolved.suggested?.some(hit => hit.name === 'faq'), '知识库对主题词只给低置信候选，不强制也不要求表态')
  assert.ok(resolved.unmatched.some(group => group.name === 'faq'))
  assert.ok(resolved.hints?.some(hint => hint.includes('「faq」') && hint.includes('reborn-collapse') && hint.includes('低置信')), resolved.hints?.join('\n'))

  // 旧版骨架生成的项目表里还留着 faq：载入时跟着撤回并写回；完全手写的表不动。
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-retired-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'docs/design'), { recursive: true })
  const pattern = '常见问题、可展开收起的问答或折叠列表', retired = retiredMatches[pattern]![0]!
  const legacy = defaultRules.map(rule => rule.pattern === pattern ? { ...rule, match: [...rule.match, retired] } : rule)
  await writeFile(join(root, 'docs/design/component-map.json'), JSON.stringify({ schemaVersion: 1, inheritDefaults: true, rules: legacy }))
  const map = await loadComponentMap(root, { create: true })
  assert.ok(!map.rules.find(rule => rule.pattern === pattern)!.match.includes(retired))
  assert.ok(map.warnings.some(warning => warning.includes('已撤回的匹配项') && warning.includes(retired)), map.warnings.join('\n'))
  assert.ok(!matchManifest(map.rules, cards).matched.some(hit => hit.name === 'faq'))
  const saved = JSON.parse(await readFile(join(root, 'docs/design/component-map.json'), 'utf8')) as { rules: { pattern: string; match: string[] }[] }
  assert.ok(!saved.rules.find(rule => rule.pattern === pattern)!.match.includes(retired), '撤回结果已写回项目表')
  assert.ok(!(await loadComponentMap(root)).warnings.some(warning => warning.includes('已撤回')), '写回后不再提醒')
  await writeFile(join(root, 'docs/design/component-map.json'), JSON.stringify({ schemaVersion: 1, description: '项目自己维护', rules: legacy }))
  assert.ok((await loadComponentMap(root)).rules.find(rule => rule.pattern === pattern)!.match.includes(retired), '完全手写的表保持原样')
})
