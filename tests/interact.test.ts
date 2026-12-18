import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_INPUT, INTERACTION_REPORT_PATH, NARROW_WIDTH, describeAction, judge, keyOf, mentionedTarget, parseResponse, parseTrigger, runInteractions, selectorFor, type Action, type DriverFactory, type ElementState, type InteractionDriver, type Snapshot } from '../studios/design/src/interact.ts'
import { formatInteractions, INTERACTIONS_PATH, SCREENSHOT_DIR, type InteractionSpec } from '../studios/design/src/interactions.ts'
import { encodePng, type MeasureJob, type MeasureResult } from '../studios/design/src/compare.ts'
import { Reviews } from '../studios/design/src/review.ts'
import type { Manifest } from '../studios/design/src/reader.ts'

test('触发解析：动词按出现顺序成为动作，节点 ID 指定目标，「或」只取第一种，「无」表示没有交互', () => {
  assert.deepEqual(parseTrigger('点击右箭头').actions, [{ kind: 'click', selector: undefined }])
  assert.deepEqual(parseTrigger('输入关键字后回车').actions, [{ kind: 'type', selector: undefined, text: DEFAULT_INPUT }, { kind: 'press', selector: undefined, key: 'Enter' }])
  assert.deepEqual(parseTrigger('输入「樂淘」并点击右侧朱红搜索按钮，或按 Enter').actions.map(action => action.kind + ':' + (action.text ?? '')), ['type:樂淘', 'click:'])
  const row = parseTrigger('点击任一問題行（84:63426 / 84:63438 / 84:63445）', { known: ['dropdown-常見問題', '84:63426'] })
  assert.deepEqual(row.actions, [{ kind: 'click', selector: '[data-design="84:63426"]' }])
  assert.deepEqual(parseTrigger('將滑鼠移到任一行').actions, [{ kind: 'hover', selector: undefined }])
  assert.deepEqual(parseTrigger('按 Ctrl+K 键').actions, [{ kind: 'press', selector: undefined, key: 'Control+K' }])
  assert.equal(keyOf('按下 esc'), 'Escape'); assert.equal(keyOf('按右方向键'), 'ArrowRight'); assert.equal(keyOf('輸入後回車'), 'Enter'); assert.equal(keyOf('点击'), undefined)
  assert.deepEqual(parseTrigger('滚动到底部').actions, [{ kind: 'scroll', selector: undefined, bottom: true }])
  // 目标按子句取：第二个子句没提节点，退回条目本身的元素。
  assert.deepEqual(parseTrigger('点击 data-design="search-顶部搜索栏" 的搜索按钮再输入「鞋」', { known: ['search-顶部搜索栏'] }).actions, [{ kind: 'click', selector: '[data-design="search-顶部搜索栏"]' }, { kind: 'type', selector: undefined, text: '鞋' }])
  assert.equal(parseTrigger('無（預讀誤判：稿面沒有下拉）').issue, '触发声明为无交互')
  assert.equal(parseTrigger('无').issue, '触发声明为无交互')
  assert.match(parseTrigger('页面自动播放').issue!, /无法翻译/)
  assert.equal(parseTrigger('  ').issue, '触发为空')
  assert.equal(parseTrigger('点击，点击，点击，点击，点击，点击，点击，点击，点击，点击').actions.length, 8, '动作数有上限')
  assert.equal(mentionedTarget('左内边距 86、28/48、正文色 #575859'), undefined, '非节点 ID 的数字不当目标')
  assert.equal(mentionedTarget('节点 3:44237/3:38812 出现'), '3:44237/3:38812')
  assert.equal(selectorFor('a"b'), '[data-design="a\\"b"]')
  assert.equal(describeAction({ kind: 'type', text: '鞋' }, '[data-design="x"]'), 'type "鞋" → [data-design="x"]')
})

test('响应解析：出现 / 消失 / 文字 / 属性 / 路由 / 无变化 各成断言，描述后续动作或带条件的子句不算，什么都没识别时退回变化断言', () => {
  const faq = parseResponse('该行展开答案（左内边距 86、28/48、正文色 #575859），再次点击收起，同一时间只展开一行；行按钮的 aria-expanded 同步切换')
  assert.deepEqual(faq.map(item => item.kind), ['appear', 'attribute', 'change'])
  assert.equal(faq[1]!.attribute, 'aria-expanded'); assert.equal(faq[1]!.value, undefined)
  const search = parseResponse('以关键字 + 站点跳转 mock 结果路由（/mock/search?q=&site=）；空关键字时不跳转；有关键字时显示「輸入中删除」原图图标', { typed: '鞋' })
  assert.deepEqual(search.map(item => item.kind + ':' + (item.path ?? item.text ?? '')), ['value:鞋', 'route:/mock/search'])
  const typed = parseResponse('文字寫入輸入框（focus 態）；搜尋鍵可聚焦並能被鍵盤觸發，目前沒有搜尋接口，不跳頁', { typed: DEFAULT_INPUT })
  assert.deepEqual(typed.map(item => item.kind), ['value', 'change', 'route-same'])
  assert.deepEqual(parseResponse('稿面沒有 hover 態，行不變形、下拉圖示保持 36px').map(item => item.kind), ['unchanged'])
  const login = parseResponse('顶栏显示头像并出现「退出登录」按钮，节点 46:9 出现', { known: ['46:9'] })
  assert.deepEqual(login.map(item => item.kind + ':' + (item.selector ?? '') + ':' + (item.text ?? '')), ['text::退出登录', 'appear::', 'appear:[data-design="46:9"]:'])
  assert.deepEqual(parseResponse('aria-expanded="true"').map(item => item.attribute + '=' + item.value), ['aria-expanded=true'])
  assert.deepEqual(parseResponse('按钮变为已领取并禁用').map(item => item.kind + ':' + (item.attribute ?? '') + (item.value ?? '')), ['attribute:disabledtrue', 'change:'])
  assert.deepEqual(parseResponse('data-design="faq-answer" 的答案出现').map(item => item.kind + ':' + item.selector), ['appear:[data-design="faq-answer"]'])
  assert.deepEqual(parseResponse('').map(item => item.kind), ['change'])
  assert.deepEqual(parseResponse('弹层消失后页面不跳转').map(item => item.kind), ['route-same', 'disappear'])
})

const element = (extra: Partial<ElementState> = {}): ElementState => ({ exists: true, visible: true, text: '', value: '', html: '<div></div>', rect: { x: 0, y: 0, width: 100, height: 40 }, attributes: {}, ...extra })
const snapshot = (page: Partial<Snapshot['page']>, elements: Record<string, ElementState> = {}): Snapshot => ({ page: { url: 'http://127.0.0.1:3000/', title: '', elements: 100, textLength: 1000, bodyText: '首页', ...page }, elements })

test('断言判定：按前后快照比较属性、可见性、文字、地址与变化', () => {
  const target = '[data-design="row"]'
  const before = snapshot({}, { [target]: element({ attributes: { 'aria-expanded': 'false' } }) })
  const after = snapshot({ elements: 104, textLength: 1200 }, { [target]: element({ html: '<div class="open"></div>', attributes: { 'aria-expanded': 'true' } }) })
  assert.equal(judge({ kind: 'attribute', attribute: 'aria-expanded', description: '' }, before, after, target).passed, true)
  assert.equal(judge({ kind: 'attribute', attribute: 'aria-expanded', value: 'true', description: '' }, before, after, target).passed, true)
  assert.equal(judge({ kind: 'attribute', attribute: 'aria-expanded', value: 'false', description: '' }, before, after, target).passed, false)
  assert.equal(judge({ kind: 'attribute', attribute: 'aria-expanded', description: '' }, before, before, target).passed, false)
  assert.equal(judge({ kind: 'attribute', attribute: 'disabled', value: 'true', description: '' }, before, snapshot({}, { [target]: element({ attributes: { disabled: '' } }) }), target).passed, true, '空字符串的布尔属性算 true')
  assert.equal(judge({ kind: 'appear', description: '' }, before, after, target).passed, true)
  assert.equal(judge({ kind: 'appear', description: '' }, before, before, target).passed, false)
  assert.equal(judge({ kind: 'appear', selector: '[data-design="answer"]', description: '' }, before, snapshot({}, { '[data-design="answer"]': element({ visible: false }) }), target).passed, false)
  assert.equal(judge({ kind: 'disappear', selector: '[data-design="answer"]', description: '' }, before, snapshot({}, { '[data-design="answer"]': element({ exists: false, visible: false }) }), target).passed, true)
  assert.equal(judge({ kind: 'change', description: '' }, before, after, target).passed, true)
  assert.equal(judge({ kind: 'change', description: '' }, before, before, target).passed, false)
  assert.equal(judge({ kind: 'unchanged', description: '' }, before, before, target).passed, true)
  assert.equal(judge({ kind: 'unchanged', description: '' }, before, after, target).passed, false)
  assert.equal(judge({ kind: 'text', text: '退出登录', description: '' }, before, snapshot({ bodyText: '顶栏 退出登录' }), target).passed, true)
  assert.equal(judge({ kind: 'text', text: '退出登录', selector: target, description: '' }, before, snapshot({ bodyText: '退出登录' }, { [target]: element({ text: '登录' }) }), target).passed, false)
  assert.equal(judge({ kind: 'value', text: '鞋', description: '' }, before, snapshot({}, { [target]: element({ value: '运动鞋' }) }), target).passed, true)
  const moved = snapshot({ url: 'http://127.0.0.1:3000/mock/search?q=鞋' })
  assert.equal(judge({ kind: 'route', path: '/mock/search', description: '' }, before, moved, target).passed, true)
  assert.equal(judge({ kind: 'route', path: '/other', description: '' }, before, moved, target).passed, false)
  assert.equal(judge({ kind: 'route', description: '' }, before, moved, target).passed, true)
  assert.equal(judge({ kind: 'route-same', description: '' }, before, moved, target).passed, false)
  assert.equal(judge({ kind: 'route-same', description: '' }, before, before, target).passed, true)
})

/** 假驱动：记录动作，按脚本返回页面状态。 */
function fakeDriver(options: { log: string[]; viewports: { width: number; height: number }[] }): DriverFactory {
  return async viewport => {
    options.viewports.push(viewport)
    let url = '', expanded = false, typed = '', clicked = 0
    const states = (selectors: string[]): Snapshot => {
      const elements: Record<string, ElementState> = {}
      for (const selector of selectors) {
        if (selector === '[data-design="84:63426"]') elements[selector] = element({ html: expanded ? '<div class="open"></div>' : '<div></div>', attributes: { 'aria-expanded': String(expanded) } })
        else if (selector === '[data-design="84:63850"]' && !url.includes('/mock/search')) elements[selector] = element({ value: typed })
        else if (selector === '[data-design="static"]') elements[selector] = element({ html: '<div class="n' + clicked + '"></div>' })
        else if (selector === '[data-design="boom"]') elements[selector] = element()
        else elements[selector] = element({ exists: false, visible: false })
      }
      return { page: { url, title: '', elements: expanded ? 120 : 100, textLength: expanded ? 1300 : 1000, bodyText: expanded ? '問題 答案' : '問題' }, elements }
    }
    const driver: InteractionDriver = {
      async goto(target) { url = target; expanded = false; typed = ''; clicked = 0; options.log.push('goto ' + target) },
      async snapshot(selectors) { return states(selectors) },
      async perform(action: Action, defaultSelector) {
        const selector = action.selector ?? defaultSelector
        options.log.push(action.kind + ' ' + selector + (action.text ? ' ' + action.text : '') + (action.key ? ' ' + action.key : ''))
        if (action.kind === 'click' && selector === '[data-design="84:63426"]') expanded = !expanded
        if (action.kind === 'click') clicked += 1
        if (action.kind === 'type') typed = action.text ?? ''
        if (action.kind === 'press' && action.key === 'Enter' && typed) url = url.replace(/\/$/, '') + '/mock/search?q=' + encodeURIComponent(typed)
        if (action.kind === 'hover' && selector === '[data-design="boom"]') throw new Error('Timeout 30000ms exceeded.\n详细信息')
      },
      // 整页截图按文档宽度给 1920：模拟没有响应式适配的页面在窄屏下横向溢出。
      async screenshot({ fullPage }) { options.log.push('screenshot' + (fullPage ? ' full' : '') + ' @' + viewport.width); const width = fullPage ? 1920 : viewport.width; return encodePng({ width, height: 2, data: new Uint8Array(width * 2 * 4) }) },
      async close() { options.log.push('close @' + viewport.width) },
    }
    return driver
  }
}

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-interact-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const specs: InteractionSpec[] = [
  { id: 'dropdown-常見問題', node: '84:63426', name: '常見問題-問題行', type: 'dropdown', trigger: '点击任一問題行（84:63426 / 84:63438）', response: '该行展开答案，再次点击收起；行按钮的 aria-expanded 同步切换', states: ['折叠', '展开'] },
  { id: 'search-搜索框', node: '84:63850', name: '搜索框', type: 'search', trigger: '输入「鞋」后回车，或点击搜索按钮', response: '以关键字跳转 mock 结果路由（/mock/search?q=）；空关键字时不跳转', states: [] },
  { id: 'none-标题', node: '84:63542', name: '标题', type: 'custom', trigger: '無（預讀誤判：稿面沒有下拉）', response: '不實作', states: [] },
  { id: 'weird-轮播', node: '84:1', name: '轮播', type: 'carousel', trigger: '自动播放', response: '每 3 秒切换', states: [] },
  { id: 'missing-页脚', node: '9:9', name: '页脚', type: 'link', trigger: '点击', response: '跳转', states: [] },
  { id: 'boom-悬停', node: 'boom', name: '悬停行', type: 'custom', trigger: '悬停', response: '高亮', states: [] },
  { id: 'static-行', node: 'static', name: '静态行', type: 'custom', trigger: '点击', response: '行不变形', states: [] },
  { id: 'link-商品卡', node: '84:7', name: '商品卡', type: 'link', trigger: '', response: '', states: [] },
]

test('执行交互：每条从初始页面开始，按解析的动作执行并判定，写前后截图、窄屏整页图与报告', async t => {
  const root = await temporaryRoot(t)
  const log: string[] = [], viewports: { width: number; height: number }[] = []
  const result = await runInteractions({ root, specs, url: 'http://127.0.0.1:3000/', width: 1440, height: 2000, open: fakeDriver({ log, viewports }) })
  assert.deepEqual(viewports, [{ width: 1440, height: 2000 }, { width: NARROW_WIDTH, height: 844 }])
  assert.equal(result.ready, false)
  assert.deepEqual(result.results.map(item => item.id + ':' + item.status), ['dropdown-常見問題:passed', 'search-搜索框:passed', 'none-标题:skipped', 'weird-轮播:unsupported', 'missing-页脚:failed', 'boom-悬停:failed', 'static-行:failed'])
  assert.deepEqual(result.summary, { total: 7, passed: 2, failed: 3, skipped: 1, unsupported: 1 })
  const faq = result.results[0]!
  assert.equal(faq.selector, '[data-design="84:63426"]')
  assert.deepEqual(faq.actions, ['click [data-design="84:63426"]'])
  assert.deepEqual(faq.assertions.map(item => item.passed), [true, true, true])
  assert.match(faq.assertions[1]!.actual, /aria-expanded: "false" → "true"/)
  assert.deepEqual(faq.evidence, { before: SCREENSHOT_DIR + '/dropdown-常見問題-before.png', after: SCREENSHOT_DIR + '/dropdown-常見問題-after.png' })
  const search = result.results[1]!
  assert.deepEqual(search.actions, ['type "鞋" → [data-design="84:63850"]', 'press Enter @ [data-design="84:63850"]'])
  assert.deepEqual(search.assertions.map(item => item.description + '=' + item.passed), ['输入的「鞋」写进了输入框=true', '地址变为包含 /mock/search=true'])
  assert.equal(result.results[2]!.passed, true, '声明无交互的条目不算失败')
  assert.match(result.results[3]!.actual, /无法翻译/)
  assert.match(result.results[4]!.actual, /没有 data-design="9:9"/)
  assert.equal(result.results[4]!.evidence.after, undefined)
  assert.match(result.results[5]!.error!, /^hover \[data-design="boom"\] 失败：Timeout 30000ms exceeded\.$/)
  assert.equal(result.results[5]!.evidence.after, SCREENSHOT_DIR + '/boom-悬停-after.png', '出错后仍截后图')
  assert.match(result.results[6]!.actual, /✗ 目标元素 没有变化：元素有变化/)
  assert.ok(result.issues.some(issue => issue.startsWith('交互 weird-轮播（轮播）：触发无法翻译')))
  assert.ok(result.issues.some(issue => issue.includes('missing-页脚') && issue.includes('请在对应节点根元素上标记')))
  assert.ok(result.warnings.some(warning => warning.includes('none-标题') && warning.includes('未执行')))
  assert.equal(result.narrow.screenshot, SCREENSHOT_DIR + '/narrow-390.png')
  assert.equal(result.narrow.imageWidth, 1920); assert.equal(result.narrow.overflow, true)
  assert.ok(result.warnings.some(warning => warning.includes('窄屏') && warning.includes('横向溢出')), '窄屏溢出写进 warnings')
  assert.equal(result.results.some(item => item.id === 'link-商品卡'), false, '待补条目不执行')
  assert.equal(log.filter(entry => entry.startsWith('goto')).length, 5 + 1, '每条可执行条目各打开一次页面，窄屏再开一次')
  assert.deepEqual(log.slice(0, 4), ['goto http://127.0.0.1:3000/', 'screenshot @1440', 'click [data-design="84:63426"]', 'screenshot @1440'])
  assert.ok(log.includes('screenshot full @390') && log.includes('close @390') && log.includes('close @1440'))
  for (const path of [faq.evidence.before!, faq.evidence.after!, result.narrow.screenshot!]) assert.ok((await stat(join(root, path))).size > 0, path)
  const report = JSON.parse(await readFile(join(root, INTERACTION_REPORT_PATH), 'utf8'))
  assert.equal(report.stage, 'interact'); assert.equal(report.results.length, 7); assert.equal(report.narrow.width, 390); assert.equal(report.width, 1440)
  assert.match(result.next, /重跑/)
  const passing = await runInteractions({ root, specs: specs.slice(0, 3), url: 'http://127.0.0.1:3000/', width: 1440, height: 2000, open: fakeDriver({ log: [], viewports: [] }), narrow: false })
  assert.equal(passing.ready, true); assert.equal(passing.narrow.screenshot, undefined)
  assert.match(passing.next, /stage=verify/)
  await assert.rejects(runInteractions({ root, specs: specs.slice(-1), url: 'http://127.0.0.1:3000/', width: 1440, height: 2000, open: fakeDriver({ log: [], viewports: [] }) }), /没有已填写/)
})

/** 带规格表与预览图的最小项目：plan / check 能通过，compare 能写出区块实测图。 */
async function project(t: TestContext) {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await mkdir(join(root, '.mastergo/export/01-問題行-84-63426'), { recursive: true })
  const png = encodePng({ width: 100, height: 50, data: new Uint8Array(100 * 50 * 4).fill(255) })
  await writeFile(join(root, '.mastergo/export/01-問題行-84-63426/preview.png'), png)
  const manifest: Manifest = { schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: 'f', pageId: 'p', nodeId: '84:1' }, root: { nodeId: '84:1', name: '指南', width: 1440, height: 3000, html: 'root.html' }, selection: { rule: 'r', maxBlocks: 40 }, variables: { status: 'ok' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 1 }, blocks: [
    { index: 1, nodeId: '84:63426', name: '問題行', tag: 'div', depth: 1, descendants: 1, instances: 0, dir: '.mastergo/export/01-問題行-84-63426', screenshot: { path: '.mastergo/export/01-問題行-84-63426/preview.png', status: 'ok' }, assets: [], status: 'ok', durationMs: 1, spec: [{ id: '84:63426', name: '問題行', tag: 'div', width: 1440, height: 80 }] },
  ] }
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
  await writeFile(join(root, INTERACTIONS_PATH), formatInteractions(specs.slice(0, 2)), 'utf8')
  await writeFile(join(root, 'App.vue'), '<template><RebornCollapse data-design="84:63426" @change="toggle" /><RebornSearchBox data-design="84:63850" @search="go" /></template>')
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html></html>') })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/'
  await writeFile(join(root, 'docs/design/implementation-checklist.md'), '# 清单\n\n- 预览地址：' + url + '\n')
  const reviews = new Reviews(), owner = {}
  // plan 既要求按规范 id 登记断言，也要求交互型组件按登记节点登记动作；verify 时两种登记都按 interact 的结果采用。
  const plan = { requirements: [{ node: '84:63426 問題行', component: 'reborn-collapse', file: 'App.vue' }, { node: '84:63850 搜索框', component: 'reborn-search-box', file: 'App.vue' }], interactions: [{ node: 'dropdown-常見問題', action: '点击任一問題行', expected: '展开答案' }, { node: 'search-搜索框', action: '输入后回车', expected: '跳转结果' }, { node: '84:63850 搜索框', action: '输入后回车', expected: '跳转结果' }] }
  return { root, url, reviews, owner, plan }
}

test('Reviews.interact：需本会话 check 通过与 Playwright，按基准视口执行；verify 直接采用结果与截图，磁盘上的旧报告不算', async t => {
  const { root, url, reviews, owner, plan } = await project(t)
  const viewports: { width: number; height: number }[] = []
  const open = fakeDriver({ log: [], viewports })
  await assert.rejects(reviews.interact(owner, root, {}, {}), /Playwright/)
  await assert.rejects(reviews.interact(owner, root, {}, { open }), /stage=check/)
  assert.equal((await reviews.plan(owner, root, plan)).ready, true)
  const checked = await reviews.check(owner, root)
  assert.equal(checked.ready, true, checked.issues.join('\n'))
  assert.match(checked.next, /stage=interact/)
  await assert.rejects(reviews.interact(owner, root, { url: 'http://127.0.0.1:1/' }, { open }), /无法访问/)
  const result = await reviews.interact(owner, root, {}, { open })
  assert.equal(result.url, url); assert.equal(result.width, 1440); assert.equal(result.ready, true)
  assert.deepEqual(viewports[0], { width: 1440, height: 3000 })
  // verify：交互结果来自宿主执行，窄屏图由工具提供；基准视口证据还需 compare 的实测图。
  const partial = await reviews.verify(owner, root, {})
  assert.equal(partial.ready, false)
  assert.ok(partial.issues.some(issue => issue.includes('缺少基准视口证据')), partial.issues.join('\n'))
  assert.ok(!partial.issues.some(issue => issue.includes('缺少已登记动作的实际执行结果')), '交互结果已由 interact 提供')
  assert.deepEqual(partial.executed?.map(item => item.id + ':' + item.passed), ['dropdown-常見問題:true', 'search-搜索框:true', 'search-搜索框:true'], '按节点 ID 登记的交互也匹配到同一条执行结果')
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(block => ({ nodeId: block.nodeId, screenshot: encodePng({ width: 100, height: 50, data: new Uint8Array(100 * 50 * 4).fill(255) }), nodes: Object.fromEntries(block.ids.map(id => [id, { rect: { x: 0, y: 0, width: 1440, height: 80 } }])) })) })
  assert.equal((await reviews.compare(owner, root, {}, { measurer })).ready, true)
  const verified = await reviews.verify(owner, root, {})
  assert.equal(verified.ready, true, verified.issues.join('\n'))
  assert.deepEqual(verified.evidence?.map(item => item.path).sort(), ['docs/design/compare/01-問題行-84-63426-actual.png', SCREENSHOT_DIR + '/dropdown-常見問題-after.png', SCREENSHOT_DIR + '/dropdown-常見問題-before.png', SCREENSHOT_DIR + '/narrow-390.png', SCREENSHOT_DIR + '/search-搜索框-after.png', SCREENSHOT_DIR + '/search-搜索框-before.png'], '同一执行结果被两条登记采用时证据不重复')
  assert.match(verified.next, /实际执行并判定/)
  // 未通过的交互：verify 拒绝并要求重跑 interact。
  await writeFile(join(root, INTERACTIONS_PATH), formatInteractions([{ ...specs[0]!, response: '该行 aria-expanded 变为 false' }, specs[1]!]), 'utf8')
  const failing = await reviews.interact(owner, root, {}, { open })
  assert.equal(failing.ready, false)
  const rejected = await reviews.verify(owner, root, {})
  assert.ok(rejected.issues.some(issue => issue.includes('dropdown-常見問題：交互断言未通过') && issue.includes('stage=interact')), rejected.issues.join('\n'))
  // 计划里登记了 yaml 没有的交互：仍要求模型登记结果。
  await reviews.plan(owner, root, { ...plan, interactions: [...plan.interactions, { node: '轮播', action: '点击下一张', expected: '切换' }] })
  await reviews.check(owner, root)
  await reviews.interact(owner, root, {}, { open })
  const extra = await reviews.verify(owner, root, {})
  assert.ok(extra.issues.some(issue => issue.startsWith('轮播：缺少已登记动作的实际执行结果') && issue.includes('没有对应条目')), extra.issues.join('\n'))
  // 登记项对应的 yaml 条目存在但待补：提示填写后重跑，而不是说没有条目。
  await writeFile(join(root, INTERACTIONS_PATH), formatInteractions([specs[0]!, specs[1]!, { id: 'search-顶部搜索栏', node: '84:64419', name: '顶部搜索栏', type: 'search', trigger: '', response: '', states: [] }]), 'utf8')
  await reviews.plan(owner, root, { ...plan, interactions: [...plan.interactions, { node: '84:64419 顶部搜索栏', action: '输入后回车', expected: '跳转' }] })
  await reviews.check(owner, root)
  await reviews.interact(owner, root, {}, { open })
  const unfilled = await reviews.verify(owner, root, {})
  assert.ok(unfilled.issues.some(issue => issue.startsWith('84:64419 顶部搜索栏：缺少已登记动作的实际执行结果') && issue.includes('交互规范 search-顶部搜索栏 的 trigger / response 尚未填写')), unfilled.issues.join('\n'))
  await writeFile(join(root, INTERACTIONS_PATH), formatInteractions(specs.slice(0, 2)), 'utf8')
  // 新会话没跑过 interact 但磁盘上有报告：不采用，要求重跑。
  const other = {}
  await reviews.plan(other, root, plan)
  await reviews.check(other, root)
  const stale = await reviews.verify(other, root, {})
  assert.ok(stale.issues.some(issue => issue.includes('不是本会话 design_review(stage=interact) 生成的')), stale.issues.join('\n'))
  assert.ok(stale.issues.some(issue => issue.includes('缺少已登记动作的实际执行结果')))
  reviews.reset(owner)
  await assert.rejects(reviews.interact(owner, root, {}, { open }), /stage=check/)
})
