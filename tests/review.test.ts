import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Reviews } from '../studios/design/src/review.ts'

/** 目标项目里已安装的组件配置（Nuxt 布局 app/components/<id>/<id>.config.ts）：check 按它核对模板上写死的取值。 */
async function installConfigs(root: string, ids: string[]) {
  for (const id of ids) {
    await mkdir(join(root, 'app/components/' + id), { recursive: true })
    await writeFile(join(root, 'app/components/' + id + '/' + id + '.config.ts'), 'export default { slots: { base: "" }, variants: { size: { sm: "", md: "", lg: "" }, color: { primary: "", neutral: "" }, disabled: { true: "", false: "" } } }')
  }
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-review-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.mastergo/export/banner/asset/images'), { recursive: true })
  await mkdir(join(root, 'public'), { recursive: true })
  await installConfigs(root, ['reborn-search-box', 'reborn-carousel', 'reborn-coupon', 'reborn-fab', 'reborn-chip', 'reborn-button'])
  await writeFile(join(root, '.mastergo/export/banner/asset/images/original.png'), 'original-image')
  await writeFile(join(root, 'public/banner.png'), 'original-image')
  const input = { requirements: [
    { node: '搜索', component: 'reborn-search-box', file: 'App.vue' },
    { node: '轮播', component: 'reborn-carousel', file: 'App.vue' },
    { node: '优惠券', component: 'reborn-coupon', file: 'App.vue' },
    { node: '浮动操作', component: 'reborn-fab', file: 'App.vue' },
    { node: '购物车数量', component: 'reborn-chip', file: 'App.vue' },
  ], assets: [{ node: '轮播左图', exported: '.mastergo/export/banner/asset/images/original.png', used: 'public/banner.png' }], interactions: [
    { node: '搜索', action: '输入关键词并提交', expected: '展示匹配结果' },
    { node: '轮播', action: '点击下一张', expected: '显示下一张并同步指示器' },
    { node: '浮动操作', action: '点击购物车', expected: '打开购物车面板' },
  ] }
  return { root, input, review: new Reviews(), owner: {} }
}

test('缺失组件和错误裁图不能通过检查；注释与脚本不充当组件使用', async t => {
  const { root, input, review, owner } = await fixture(t)
  assert.equal((await review.plan(owner, root, input)).ready, true)
  await writeFile(join(root, 'App.vue'), '<script setup>const hint="<RebornCarousel />"</script><template><!-- <reborn-coupon /> --><input /><RebornSearchBox /></template>')
  await writeFile(join(root, 'public/banner.png'), 'wrong-crop')
  const report = await review.check(owner, root)
  assert.equal(report.ready, false)
  assert.ok(report.issues.some(issue => issue.includes('未使用 reborn-carousel')))
  assert.ok(report.issues.some(issue => issue.includes('未使用 reborn-coupon')))
  assert.ok(report.issues.some(issue => issue.includes('原生控件')))
  assert.ok(report.issues.some(issue => issue.includes('与登记的导出原图不同')))
})

test('实际标签与原图通过后仍需视觉和交互验收，不宣称像素一致', async t => {
  const { root, input, review, owner } = await fixture(t)
  await review.plan(owner, root, input)
  await writeFile(join(root, 'App.vue'), '<template><reborn-search-box /><RebornCarousel :pagination="{ type: \'dot\' }"><img src="/banner.png" /></RebornCarousel><RebornCoupon /><RebornFab><RebornChip /></RebornFab></template>')
  const report = await review.check(owner, root)
  assert.equal(report.ready, true)
  assert.deepEqual(report.issues, [])
  assert.equal(report.visualStatus, 'pending-comparison')
  assert.match(report.next, /stage=interact/)
  assert.deepEqual(report, JSON.parse(await readFile(new URL('./fixtures/review-pass.snapshot.json', import.meta.url), 'utf8')))
  review.reset(owner)
  assert.match((await review.check(owner, root)).issues[0]!, /本会话没有登记还原计划/)
})

test('预读清单参与检查：未登记区块与裁切素材给出提醒，旋转图标、cover 放大裁切图与点不到的轮播箭头算问题', async t => {
  const { root, input, review, owner } = await fixture(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: 'f', pageId: 'M', nodeId: '3:1' }, root: { nodeId: '3:1', name: '页', html: 'x' }, selection: { rule: 'r', maxBlocks: 40 }, variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 },
    blocks: [
      { index: 1, nodeId: '3:2', name: '轮播', tag: 'div', depth: 1, descendants: 1, instances: 0, dir: '.mastergo/export/01', assets: [{ path: '.mastergo/export/banner/asset/images/original.png', kind: 'image', width: 192, height: 270, cssWidth: 480, cssHeight: 270, clipped: 'left' }], status: 'ok', durationMs: 1 },
      { index: 2, nodeId: '3:3', name: '页脚', tag: 'div', depth: 1, descendants: 1, instances: 0, dir: '.mastergo/export/02', assets: [], status: 'ok', durationMs: 1 },
    ] }))
  const planned = await review.plan(owner, root, input)
  assert.equal(planned.ready, true)
  assert.deepEqual(planned.warnings, ['预读区块未登记映射：页脚（3:3）'])
  await writeFile(join(root, 'App.vue'), [
    '<template><reborn-search-box /><RebornCoupon /><RebornFab><RebornChip /></RebornFab>',
    '<RebornCarousel><img src="/banner.png" class="object-cover" /><template #next="{ next }"><RebornButton @click="next()">下一张</RebornButton></template></RebornCarousel>',
    '<RebornButton><img src="/design/icons/more-chevron.svg" class="rotate-90" /></RebornButton><Icon name="lucide:chevron-right" class="rotate-90" /></template>',
  ].join('\n'))
  const report = await review.check(owner, root)
  assert.equal(report.ready, false)
  assert.ok(report.issues.some(issue => issue.includes('只有画布可见的半幅')))
  assert.ok(report.issues.some(issue => issue.includes('#next 插槽里的按钮缺少 pointer-events-auto')))
  assert.ok(report.issues.some(issue => issue.includes('导出图标 /design/icons/more-chevron.svg 被旋转')))
  assert.ok(report.warnings.some(warning => warning.includes('轮播未配置 pagination')))
  assert.ok(report.warnings.some(warning => warning.includes('图标库图标被旋转')))
  await writeFile(join(root, 'App.vue'), '<template><reborn-search-box /><RebornCoupon /><RebornFab><RebornChip /></RebornFab><RebornCarousel :pagination="{ type: \'dot\' }"><img src="/banner.png" class="object-none object-left" /><template #next="{ next }"><RebornButton class="pointer-events-auto" @click="next()">下一张</RebornButton></template></RebornCarousel></template>')
  const fixed = await review.check(owner, root)
  assert.deepEqual(fixed.issues, []); assert.deepEqual(fixed.warnings, [])
})

test('check 按已安装配置核对写死的取值，并要求映射表命中的实例出现对应组件标签', async t => {
  const { root, input, review, owner } = await fixture(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify({ schemaVersion: 1, blocks: [
    { nodeId: '3:2', name: '顶部', status: 'ok', assets: [], components: [{ nodeId: '129:1', name: '顶部搜索栏', width: 800, height: 48 }, { nodeId: '129:2', name: '站点导航' }, { nodeId: '3:7', name: 'icon/24/搜索' }] },
  ] }))
  await writeFile(join(root, 'docs/design/component-map.json'), JSON.stringify({ schemaVersion: 1, rules: [
    { pattern: '图标', match: ['/^icon\\//'], component: '', ignore: true },
    { pattern: '搜索框', match: ['搜索'], component: 'reborn-search-box', props: 'shape="circle"' },
    { pattern: '站点导航', match: ['站点导航'], component: 'reborn-tabs' },
  ] }))
  // 映射命中的实例没有登记对应组件时，plan 直接拒绝（缺失的组件由工作室安装，不能跳过）。
  const unregistered = await review.plan(owner, root, input)
  assert.equal(unregistered.ready, false)
  assert.ok(unregistered.issues.some(issue => issue.includes('映射命中未登记：实例「站点导航」（129:2）应使用 reborn-tabs')))
  assert.ok(!unregistered.issues.some(issue => issue.includes('顶部搜索栏')), '已登记的命中不报')
  input.requirements.push({ node: '129:2 站点导航', component: 'reborn-tabs', file: 'App.vue' })
  input.interactions.push({ node: '129:2 站点导航', action: '点击站点', expected: '切换当前站点' })
  const planned = await review.plan(owner, root, input)
  assert.equal(planned.ready, true, planned.issues.join('\n'))
  await writeFile(join(root, 'App.vue'), '<template><reborn-search-box size="xl" /><RebornCarousel :pagination="{ type: \'dot\' }"><img src="/banner.png" /></RebornCarousel><RebornCoupon /><RebornFab :color="\'brand\'" :size="tone"><RebornChip size="md" /></RebornFab></template>')
  const report = await review.check(owner, root)
  assert.equal(report.ready, false)
  assert.ok(report.issues.some(issue => issue.includes('<reborn-search-box> 的 size="xl" 不在已安装组件的取值中') && issue.includes('app/components/reborn-search-box/reborn-search-box.config.ts：sm / md / lg')))
  assert.ok(report.issues.some(issue => issue.includes('<RebornFab> 的 color="brand"')), '绑定的字符串字面量同样核对')
  assert.ok(!report.issues.some(issue => issue.includes('size="tone"')), '绑定表达式不核对')
  assert.ok(report.issues.some(issue => issue.includes('映射命中未实现：实例「站点导航」（129:2）应使用 reborn-tabs')))
  assert.ok(!report.issues.some(issue => issue.includes('顶部搜索栏') || issue.includes('icon/24/搜索')), '已有标签的命中与忽略实例不报问题')
  await writeFile(join(root, 'App.vue'), '<template><reborn-search-box size="lg" /><RebornTabs /><RebornCarousel :pagination="{ type: \'dot\' }"><img src="/banner.png" /></RebornCarousel><RebornCoupon /><RebornFab color="neutral"><RebornChip size="md" /></RebornFab></template>')
  const fixed = await review.check(owner, root)
  assert.deepEqual(fixed.issues, [])
  assert.ok(fixed.warnings.some(warning => warning.includes('未找到已安装组件 reborn-tabs 的 *.config.ts')), '未安装的组件只提醒')
})

test('计划不会跨会话或工作区复用，缺素材和截图路径拒绝实现', async t => {
  const { root, input, review, owner } = await fixture(t)
  await review.plan(owner, root, input)
  // 没登记计划的会话或工作区：不抛错，说明静态检查没做（工作室仍会接着做整页比对）
  for (const unplanned of [await review.check({}, root), await review.check(owner, root + '/other')]) { assert.equal(unplanned.ready, false); assert.match(unplanned.issues[0]!, /本会话没有登记还原计划.*比对结论见 fidelity/) }
  const bad = await review.plan(owner, root, { ...input, assets: [{ node: '横幅', exported: 'screenshots/page.png', used: 'public/banner.png' }] })
  assert.equal(bad.ready, false)
  assert.match((await review.check(owner, root)).issues[0]!, /本会话没有登记还原计划/)
  const missing = await review.plan(owner, root, { ...input, assets: [{ node: '横幅', exported: 'missing.png', used: 'public/banner.png' }] })
  assert.equal(missing.ready, false)
  await assert.rejects(review.plan(owner, root, { ...input, assets: [{ node: '横幅', exported: '../outside.png', used: 'public/banner.png' }] }), /相对文件路径/)
})

test('普通图标和形状必须逐项登记，不能遗漏后用相似图标通过检查', async t => {
  const { root, input, review, owner } = await fixture(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify({ schemaVersion: 1, blocks: [{ nodeId: 'search', name: '搜索框', status: 'ok', assets: [
    { path: '.mastergo/export/search/asset/icons/search.svg', kind: 'icon' },
    { path: '.mastergo/export/search/asset/shapes/shape.svg', kind: 'shape' },
  ] }] }))
  const report = await review.plan(owner, root, input)
  assert.equal(report.ready, false)
  assert.ok(report.issues.some(issue => issue.includes('icons/search.svg')))
  assert.ok(report.issues.some(issue => issue.includes('shapes/shape.svg')))
  assert.match((await review.check(owner, root)).issues[0]!, /本会话没有登记还原计划/)
})

test('复杂节点不能全部映射按钮；有源码依据的项目封装可优先复用', async t => {
  const { root, review, owner } = await fixture(t)
  const interactions = [{ node: '商品轮播', action: '点击下一张', expected: '切换商品' }]
  const wrong = await review.plan(owner, root, { requirements: [{ node: '商品轮播', component: 'reborn-button', file: 'App.vue', pattern: 'button' }], interactions })
  assert.equal(wrong.ready, false)
  assert.ok(wrong.issues.some(issue => issue.includes('不能用通用按钮')))
  await mkdir(join(root, 'components'), { recursive: true })
  await writeFile(join(root, 'components/ProductSlider.vue'), '<template><section><slot /></section></template>')
  const requirements = [{ node: '商品轮播', component: 'ProductSlider', file: 'App.vue', source: 'project', pattern: 'carousel', evidence: 'components/ProductSlider.vue' }]
  assert.equal((await review.plan(owner, root, { requirements, interactions })).ready, true)
  await writeFile(join(root, 'App.vue'), '<template><ProductSlider /></template>')
  assert.equal((await review.check(owner, root)).ready, true)
  const missingSource = await review.plan(owner, root, { requirements: [{ ...requirements[0], evidence: 'components/Missing.vue' }], interactions })
  assert.equal(missingSource.ready, false)
  const emptyReason = await review.plan(owner, root, { requirements: [{ ...requirements[0], source: 'custom', evidence: '自己写' }], interactions })
  assert.equal(emptyReason.ready, false)
})

test('交互节点需要动作与结果断言，设计节点名称也参与组件选择检查', async t => {
  const { root, review, owner } = await fixture(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify({ schemaVersion: 1, blocks: [{ nodeId: '3:20', name: '站点下拉菜单', status: 'ok', assets: [] }] }))
  const bad = await review.plan(owner, root, { requirements: [{ node: '3:20', component: 'reborn-button', file: 'App.vue' }] })
  assert.equal(bad.ready, false)
  assert.ok(bad.issues.some(issue => issue.includes('完整的 menu')))
  assert.ok(bad.issues.some(issue => issue.includes('交互动作')))
  const button = await review.plan(owner, root, { requirements: [{ node: '搜索按钮', component: 'reborn-button', file: 'App.vue' }], interactions: [{ node: '搜索按钮', action: '点击', expected: '提交查询' }] })
  assert.equal(button.ready, true)
  const differentNode = await review.plan(owner, root, { requirements: [{ node: '3:200', component: 'reborn-button', file: 'App.vue' }], interactions: [{ node: '3:200', action: '点击', expected: '提交查询' }] })
  assert.equal(differentNode.ready, true)
})

test('验收需先通过静态检查，再登记全部动作的执行结果和两种视口图片', async t => {
  const { root, input, review, owner } = await fixture(t)
  await review.plan(owner, root, input)
  await assert.rejects(review.verify(owner, root, {}), /stage=check/)
  await writeFile(join(root, 'App.vue'), '<template><reborn-search-box /><RebornCarousel :pagination="{ type: \'dot\' }"><img src="/banner.png" /></RebornCarousel><RebornCoupon /><RebornFab><RebornChip /></RebornFab></template>')
  await review.check(owner, root)
  const missing = await review.verify(owner, root, {})
  assert.equal(missing.ready, false)
  assert.equal(missing.verificationStatus, 'pending')
  assert.ok(missing.issues.some(issue => issue.includes('实际执行结果')))
  assert.ok(missing.issues.some(issue => issue.includes('窄屏')))
  await mkdir(join(root, 'evidence'), { recursive: true })
  await writeFile(join(root, 'evidence/browser.json'), JSON.stringify({ tool: 'browser', assertions: input.interactions.map(item => ({ ...item, passed: true })) }))
  const png = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
  png.writeUInt32BE(1280, 16); png.writeUInt32BE(720, 20)
  for (const name of ['design', 'desktop', 'mobile']) await writeFile(join(root, 'evidence/' + name + '.png'), png)
  const results = input.interactions.map(item => ({ ...item, actual: item.expected, passed: true, evidence: 'evidence/browser.json' }))
  const visuals = [{ viewport: '1280×720 设计基准', evidence: 'evidence/desktop.png', reference: 'evidence/design.png' }, { viewport: '390×844 窄屏', evidence: 'evidence/mobile.png', reference: 'evidence/design.png' }]
  const failed = await review.verify(owner, root, { interactions: results.map((item, index) => index ? item : { ...item, passed: false }), visuals })
  assert.equal(failed.ready, false)
  assert.ok(failed.issues.some(issue => issue.includes('交互断言未通过')))
  const report = await review.verify(owner, root, { interactions: results, visuals })
  assert.equal(report.ready, true)
  assert.equal(report.visualStatus, 'evidence-recorded')
  assert.equal(report.verificationStatus, 'evidence-recorded')
  assert.ok(report.evidence?.every(item => /^[a-f0-9]{64}$/.test(item.sha256)))
  assert.match(report.next, /没有执行这些动作/)
  await writeFile(join(root, 'evidence/mobile.png'), 'not an image')
  assert.equal((await review.verify(owner, root, { interactions: results, visuals })).ready, false)
  await writeFile(join(root, 'App.vue'), '<template><RebornButton /></template>')
  const changed = await review.verify(owner, root, { interactions: results, visuals })
  assert.equal(changed.ready, false)
  assert.ok(changed.issues.some(issue => issue.includes('未使用 reborn-carousel')))
})
