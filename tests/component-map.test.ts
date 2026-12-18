import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COMPONENT_MAP_PATH, componentRules, componentSection, defaultRules, matchInstance, matchManifest, unmappedSection } from '../studios/design/src/componentMap.ts'
import { loadComponentMap, recordUnmapped } from '../studios/design/src/componentMapStore.ts'
import { configEnums, installedConfig, propIssues, templateUsages } from '../studios/design/src/installed.ts'
import { designRoot, parseNodeTree, parseSelectionResult, selectBlocks } from '../studios/design/src/reader.ts'

const rootText = await readFile(new URL('./fixtures/mastergo-selection-root.txt', import.meta.url), 'utf8')

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-map-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** 用真实根节点选出的区块充当 manifest：每个区块带子树内的组件实例。 */
function fixtureBlocks() {
  const root = designRoot(parseNodeTree(parseSelectionResult(rootText)))!
  return selectBlocks(root).blocks
}

test('默认表通过自身校验；规则按顺序取首个命中，支持子串与正则，忽略规则不算待映射', () => {
  const rules = componentRules({ schemaVersion: 1, rules: defaultRules })
  assert.equal(rules.length, defaultRules.length)
  assert.equal(matchInstance(rules, '顶部搜索栏')?.component, 'reborn-search-box')
  assert.equal(matchInstance(rules, 'btn')?.component, 'reborn-button')
  assert.equal(matchInstance(rules, 'Load-More Button')?.component, 'reborn-button')
  assert.equal(matchInstance(rules, 'Load-More Button')?.pattern, '加载更多、查看更多', '具体规则排在通用按钮之前')
  assert.equal(matchInstance(rules, '侧边栏')?.component, 'reborn-fab')
  assert.equal(matchInstance(rules, '首页优惠券')?.component, 'reborn-coupon')
  assert.equal(matchInstance(rules, 'icon/44/箭头')?.ignore, true)
  assert.equal(matchInstance(rules, '步骤教程'), undefined, '步骤教程不是步骤条')
  assert.equal(matchInstance(rules, 'platform'), undefined, '\\bform\\b 不匹配 platform')
  assert.throws(() => componentRules({ schemaVersion: 1, rules: [{ pattern: 'x', match: ['a'], component: 'Button' }] }), /reborn-xxx/)
  assert.throws(() => componentRules({ schemaVersion: 1, rules: [{ pattern: 'x', match: ['/(/'], component: 'reborn-button' }] }), /正则无效/)
  assert.throws(() => componentRules({ schemaVersion: 1, rules: [{ pattern: 'x', match: [], component: 'reborn-button' }] }), /1–50/)
  assert.throws(() => componentRules({ schemaVersion: 2, rules: [] }), /schemaVersion/)
})

test('预读实例按名称匹配：命中、忽略与待映射分组并合并同名节点', () => {
  const result = matchManifest(defaultRules, { blocks: fixtureBlocks() })
  const hit = (name: string) => result.matched.find(group => group.name === name)
  assert.equal(hit('顶部搜索栏')?.rule.component, 'reborn-search-box')
  assert.deepEqual(hit('顶部搜索栏')?.nodeIds, ['129:96651'])
  assert.equal(hit('侧边栏')?.rule.component, 'reborn-fab')
  assert.equal(hit('首页优惠券')?.rule.component, 'reborn-coupon')
  assert.deepEqual(hit('首页优惠券')?.nodeIds, ['129:93413', '129:94015'])
  assert.equal(hit('btn')?.rule.component, 'reborn-button')
  assert.ok(result.ignored.some(group => group.name === 'icon/44/箭头' && group.nodeIds.length === 4))
  const pending = result.unmatched.map(group => group.name)
  for (const name of ['顶栏', '站点导航', '步骤教程', '首页商品卡', '商品卡', '页脚']) assert.ok(pending.includes(name), name + ' 应待映射')
  assert.ok(!pending.includes('顶部搜索栏'))
  assert.equal(result.unmatched.find(group => group.name === '商品卡')?.nodeIds.length, 30, '同名实例合并保留全部节点')
  assert.equal(result.total, [...result.matched, ...result.ignored, ...result.unmatched].reduce((count, group) => count + group.nodeIds.length, 0))
  // 旧版 manifest 没有 components 字段时不报错
  assert.deepEqual(matchManifest(defaultRules, { blocks: [{ nodeId: '1', name: 'x' } as never] }), { total: 0, matched: [], ignored: [], unmatched: [] })
})

test('映射表缺失时写出骨架并用默认表；项目改过的表优先；损坏的表退回默认并提醒', async t => {
  const root = await temporaryRoot(t)
  const first = await loadComponentMap(root, { create: true, known: new Set(['reborn-button']) })
  assert.equal(first.source, 'default'); assert.equal(first.created, true)
  assert.ok(first.warnings.some(warning => warning.includes('reborn-search-box')), '知识库里没有的组件给出提醒')
  const skeleton = JSON.parse(await readFile(join(root, COMPONENT_MAP_PATH), 'utf8'))
  assert.equal(skeleton.schemaVersion, 1); assert.equal(skeleton.rules.length, defaultRules.length); assert.match(skeleton.description, /component-map|映射表/)
  await writeFile(join(root, COMPONENT_MAP_PATH), JSON.stringify({ schemaVersion: 1, rules: [{ pattern: '商品卡片', match: ['商品卡'], component: 'reborn-card-x', props: ':title' }] }))
  const second = await loadComponentMap(root)
  assert.equal(second.source, 'project'); assert.equal(second.created, false); assert.equal(second.rules.length, 1)
  assert.equal(matchInstance(second.rules, '首页商品卡')?.component, 'reborn-card-x')
  await writeFile(join(root, COMPONENT_MAP_PATH), '{ broken')
  const third = await loadComponentMap(root)
  assert.equal(third.source, 'default'); assert.equal(third.rules.length, defaultRules.length)
  assert.ok(third.warnings.some(warning => warning.includes('无法解析')))
  const untouched = await loadComponentMap(join(root, 'none'))
  assert.equal(untouched.created, false)
})

test('待映射实例写进实现清单：已有段落替换正文，没有段落追加；清单不存在时不创建', async t => {
  const root = await temporaryRoot(t)
  const result = matchManifest(defaultRules, { blocks: fixtureBlocks() })
  assert.equal(await recordUnmapped(root, result), false)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/implementation-checklist.md'), '# 清单\n\n## 一、区块\n\n| a |\n\n## 五、待映射组件\n\n（预读后填写）\n\n## 六、其他\n\n保留\n', 'utf8')
  assert.equal(await recordUnmapped(root, result), true)
  const checklist = await readFile(join(root, 'docs/design/implementation-checklist.md'), 'utf8')
  assert.match(checklist, /## 五、待映射组件\n\n预读在设计稿里找到 \d+ 个组件实例/)
  assert.match(checklist, /- 站点导航（129:77517）：/)
  assert.match(checklist, /已命中：.*顶部搜索栏 → reborn-search-box/)
  assert.match(checklist, /已忽略（图标 \/ 素材）：icon\/44\/箭头/)
  assert.doesNotMatch(checklist, /（预读后填写）/)
  assert.match(checklist, /## 六、其他\n\n保留\n$/)
  // 再次登记时替换而不是重复追加
  await recordUnmapped(root, { total: 0, matched: [], ignored: [], unmatched: [] })
  const again = await readFile(join(root, 'docs/design/implementation-checklist.md'), 'utf8')
  assert.equal(again.match(/待映射组件/g)?.length, 1)
  assert.match(again, /全部实例名已命中映射表/)
  await writeFile(join(root, 'docs/design/implementation-checklist.md'), '# 人工清单\n', 'utf8')
  await recordUnmapped(root, result)
  assert.match(await readFile(join(root, 'docs/design/implementation-checklist.md'), 'utf8'), /^# 人工清单\n\n## 待映射组件\n\n预读/)
  assert.match(unmappedSection(result), /种待映射/)
})

test('提示词【组件】段列出映射表、命中实例与待映射实例', () => {
  const result = matchManifest(defaultRules, { blocks: fixtureBlocks() })
  const section = componentSection({ path: COMPONENT_MAP_PATH, source: 'project', rules: defaultRules, result })
  assert.match(section, /^【组件】设计实例 → Reborn 组件映射表（docs\/design\/component-map\.json，项目已维护/)
  assert.match(section, /reborn-search-box（站点选择组合 Dropdown/)
  assert.match(section, /「顶部搜索栏」（129:96651）→ reborn-search-box/)
  assert.match(section, /命中的实例必须按表中的组件与配方实现/)
  assert.match(section, /待映射实例（\d+ 种，未命中映射表）：「顶栏」（46:96909）/)
  assert.match(section, /已按忽略规则跳过：icon\/44\/箭头/)
  const bare = componentSection({ path: COMPONENT_MAP_PATH, source: 'default', rules: defaultRules })
  assert.match(bare, /本次使用默认表/); assert.doesNotMatch(bare, /预读命中/)
})

test('已安装组件配置：variants 枚举、as const 常量、展开与重命名导出都能读出取值', () => {
  const button = [
    'const color = ["primary", "neutral"] as const;',
    '/** 视觉风格 */',
    'export const buttonVariants = ["filled", "outlined", "soft"] as const;',
    'const variant = [...buttonVariants, "round"] as const;',
    'const size = ["sm", "md", "lg"] as const;',
    'export { color as buttonColors, size as buttonSizes };',
    'export default {',
    '  slots: { base: "inline-flex // not a comment" },',
    '  variants: {',
    '    color: { primary: "", neutral: "" }, // 语义色',
    '    size: { sm: { base: "h-6" }, md: { base: "h-8" }, lg: { base: "h-10" } },',
    '    variant: { filled: "", outlined: "", soft: "", round: "rounded-full" },',
    '    round: { true: "rounded-full" },',
    '    disabled: { true: "cursor-not-allowed", false: "" },',
    '  },',
    '  compoundVariants: [{ color: "primary" as const, variant: "filled", class: "bg-primary" }],',
    '}',
  ].join('\n')
  const enums = configEnums(button, 'reborn-button')
  assert.deepEqual(enums.get('size'), ['sm', 'md', 'lg'])
  assert.deepEqual(enums.get('variant'), ['filled', 'outlined', 'soft', 'round'])
  assert.deepEqual(enums.get('color'), ['primary', 'neutral'])
  assert.equal(enums.get('round'), undefined, '布尔变体不是枚举')
  assert.equal(enums.get('disabled'), undefined)
  // 只有常量、没有 variants 对象时按常量名归一
  const chip = "const size = ['sm', 'md'] as const\nconst position = ['top-right', 'bottom-left'] as const\nexport { position as chipPositions, size as chipSizes }\nexport default { slots: {} }"
  const chipEnums = configEnums(chip, 'reborn-chip')
  assert.deepEqual(chipEnums.get('size'), ['sm', 'md']); assert.deepEqual(chipEnums.get('position'), ['top-right', 'bottom-left'])
  // 文件里多处 variants（如内嵌主题）取并集
  const searchBox = 'export const inputTheme = { variants: { size: { sm: {}, md: {} } } } as const;\nexport default { variants: { size: { sm: {}, md: {}, lg: {} }, shape: { circle: {}, square: {} } } }'
  assert.deepEqual(configEnums(searchBox, 'reborn-search-box').get('shape'), ['circle', 'square'])
  assert.deepEqual(configEnums(searchBox, 'reborn-search-box').get('size'), ['sm', 'md', 'lg'])
})

test('模板用法：静态属性与字符串字面量绑定算写死取值，表达式与事件不算', () => {
  const usages = templateUsages('<RebornButton size="xl" :color="\'neutral\'" :variant="mode" border-style="dashed" @click="() => go()" :ui="{ base: \'h-9\' }">x</RebornButton>\n<reborn-search-box shape="circle" :show-dropdown="false" />')
  assert.equal(usages.length, 2)
  assert.deepEqual(usages[0], { component: 'reborn-button', tag: 'RebornButton', props: { size: 'xl', color: 'neutral', borderStyle: 'dashed' } })
  assert.deepEqual(usages[1], { component: 'reborn-search-box', tag: 'reborn-search-box', props: { shape: 'circle' } })
})

test('check 取值核对：按 components.json 目录找已安装配置，越界取值算问题，缺少配置只提醒', async t => {
  const root = await temporaryRoot(t)
  await writeFile(join(root, 'components.json'), JSON.stringify({ componentsDir: 'components' }))
  await mkdir(join(root, 'app/components/reborn-button'), { recursive: true })
  await writeFile(join(root, 'app/components/reborn-button/reborn-button.config.ts'), 'export default { variants: { size: { sm: "", md: "", lg: "" }, color: { primary: "", neutral: "" } } }')
  const config = await installedConfig(root, 'reborn-button')
  assert.equal(config?.path, 'app/components/reborn-button/reborn-button.config.ts')
  assert.equal(await installedConfig(root, 'reborn-chip'), null)
  const templates = new Map([['App.vue', '<RebornButton size="xl" color="neutral" />\n<RebornButton :size="\'lg\'" :color="tone" /><reborn-button size="xl" /><RebornChip size="xs" />']])
  const report = await propIssues(root, templates)
  assert.equal(report.issues.length, 2)
  assert.match(report.issues[0]!, /App\.vue：<RebornButton> 的 size="xl" 不在已安装组件的取值中（app\/components\/reborn-button\/reborn-button\.config\.ts：sm \/ md \/ lg）/)
  assert.match(report.issues[1]!, /<reborn-button> 的 size="xl"/)
  assert.deepEqual(report.warnings, ['App.vue：未找到已安装组件 reborn-chip 的 *.config.ts，无法核对 size / variant 等取值；请确认已按 get_install_command 安装到项目组件目录'])
})
