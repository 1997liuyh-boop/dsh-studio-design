import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseScreenshotResult } from '../studios/design/src/reader.ts'
import { Reviews, rootHeightIssues, salvageComponent, anomalyIssues, transpiledPages, validUtf8 } from '../studios/design/src/review.ts'

test('画布截图的返回：保存规则那行模板不是文件，取下一行的本地路径', () => {
  // 取自 @mastergo/vibe-mcp get_screenshot 的真实返回
  const real = '✅ 成功获取并保存预览图（成功 1/1 张）\n- 保存规则: screenshots://{documentId}/{rootId}/{nodeName}_{nodeId}.{ext}\n- [33:7714] C:\\Users\\me\\.mgmcp\\resources\\screenshots\\209137020368417\\33-7714\\主会场_33-7714.png，约 2207.5 KB\n- 用途: 原生客户端可读取上述 Server 文件路径，Web 使用资源 URL。'
  assert.deepEqual(parseScreenshotResult(real), ['C:\\Users\\me\\.mgmcp\\resources\\screenshots\\209137020368417\\33-7714\\主会场_33-7714.png'])
  // 只给资源地址时照旧返回它；同时有本地路径时本地路径在前
  assert.deepEqual(parseScreenshotResult('- screenshots://1/2/a_3.png'), ['screenshots://1/2/a_3.png'])
  assert.deepEqual(parseScreenshotResult('- screenshots://1/2/a_3.png\n- /tmp/shots/a_3.png'), ['/tmp/shots/a_3.png', 'screenshots://1/2/a_3.png'])
})

async function project(files: Record<string, string | Buffer>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'restore-guards-')))
  for (const [path, content] of Object.entries(files)) { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), content) }
  return root
}

test('登记计划的报错指明是哪一项、哪里不对、该怎么填', async () => {
  const root = await project({ 'app/pages/a.vue': '<template><div /></template>' })
  try {
    const reviews = new Reviews(undefined, undefined, () => 'none'), owner = {}
    const plan = (requirements: object[]) => reviews.plan(owner, root, { requirements })
    // 真实还原里模型把说明写进了 component
    // 认得出标签名或组件名就取它并提醒，不整批拒绝；连不在可选值里的 pattern 也只是忽略
    const salvaged = await plan([{ node: '主会场 33:7714', component: 'div', file: 'app/pages/a.vue', source: 'native' }, { node: '提示条 49:3903', component: 'div.mastergo-canvas（原生 div，.75 缩放）', file: 'app/pages/a.vue', source: 'native' }, { node: '页面根', component: '主会场2 页面根', file: 'app/pages/a.vue', source: 'native', pattern: 'custom-block' }])
    assert.equal(salvaged.ready, true, salvaged.issues.join('\n'))
    assert.ok(salvaged.warnings.some(item => /requirements 第 2 项（提示条 49:3903）的 component「div\.mastergo-canvas（原生 div，\.75 缩放）」不是标签名或组件名，已按 div 登记/.test(item)), salvaged.warnings.join('\n'))
    assert.ok(salvaged.warnings.some(item => /第 3 项（页面根）的 component「主会场2 页面根」.*已按 div 登记/.test(item)))
    assert.ok(salvaged.warnings.some(item => /第 3 项（页面根）的 pattern「custom-block」不在可选值里，已忽略/.test(item)))
    assert.equal(salvageComponent('開啟10次按钮（原生 button）', /^(?:[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/), 'button')
    assert.equal(salvageComponent('ChristmasHero 标题与日期（整图叠加）', /^(?:[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/), 'ChristmasHero')
    // 页面根写死高度算问题，min-height 不算
    assert.match(rootHeightIssues('a.vue', '<template><div class="relative h-[calc(4176*var(--rpx))] w-full" data-design="33:7714"></div></template>', '33:7714')[0]!, /页面根（data-design="33:7714"）写死了高度。页面根是文档流/)
    assert.deepEqual(rootHeightIssues('a.vue', '<template><div data-design="33:7714" class="min-h-[100rpx] w-full"><i class="h-[10rpx]"></i></div></template>', '33:7714'), [])
    await assert.rejects(plan([{ node: '主会场', component: 'div', file: 'app/pages/a.ts', source: 'native' }]), /组件标识无效，实施文件需要 Vue 文件：requirements 第 1 项（主会场）的 file 是「app\/pages\/a\.ts」/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('后续阶段的门禁说清差哪一步；静态检查没过时带上它卡在哪', async () => {
  const transpiled = '<template><div data-design="1:1">' + Array.from({ length: 30 }, (_, index) => '<i data-node-id="1:' + index + '" data-design="1:' + index + '"></i>').join('') + '</div></template>'
  const root = await project({ 'app/pages/a.vue': transpiled })
  try {
    const reviews = new Reviews(undefined, undefined, () => 'none'), owner = {}
    const measurer = async () => ({ nodes: {} })
    // 比对不设门禁（它是页面与设计稿的实测）；交互断言仍要先过静态检查。
    const interact = () => reviews.interact(owner, root, {}, { open: (async () => ({})) as never, signal: new AbortController().signal })
    await assert.rejects(interact(), /请先在本会话通过 design_review\(stage=check\)，再执行交互断言。现在连还原计划都还没有登记：按顺序调用 stage=plan、stage=check。.*不要自己启动浏览器/)
    await reviews.plan(owner, root, { requirements: [{ node: '页面', component: 'div', file: 'app/pages/a.vue', source: 'native' }] })
    await assert.rejects(interact(), /计划已登记，还没有调用过 check。/)
    const checked = await reviews.check(owner, root)
    assert.equal(checked.ready, false)
    void measurer
    await assert.rejects(reviews.interact(owner, root, {}, { open: (async () => ({})) as never, signal: new AbortController().signal }), /请先在本会话通过 design_review\(stage=check\)，再执行交互断言。上一次 check 没有通过/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('把导出结构原样搬进模板的页面算整树转写；不是 UTF-8 的实现文件直接点明', async () => {
  const copied = '<template>' + Array.from({ length: 25 }, (_, index) => '<div data-node-id="9:' + index + '" data-design="9:' + index + '" class="absolute"></div>').join('') + '</template>'
  assert.match(anomalyIssues('a.vue', copied, [], [])[0]!, /模板里有 25 个 data-node-id 属性：这是把导出 HTML 的结构原样搬进了页面.*不要在它上面打补丁/)
  // 只带工作室要的 data-design 标记、按区块写的页面不受影响
  assert.deepEqual(anomalyIssues('a.vue', copied.replaceAll(/ data-node-id="[^"]*"/g, ''), [], []), [])
  assert.equal(validUtf8(Buffer.from('聖誕', 'utf8')), true)
  // PowerShell 的 Set-Content 默认按系统代码页写：中文变成 GBK 字节
  const gbk = Buffer.from([0x3c, 0x70, 0x3e, 0xca, 0xa5, 0xd5, 0x51, 0x3c, 0x2f, 0x70, 0x3e])
  assert.equal(validUtf8(gbk), false)
  const root = await project({ 'app/pages/a.vue': Buffer.concat([Buffer.from('<template><div>'), gbk, Buffer.from('</div></template>')]) })
  try {
    const reviews = new Reviews(undefined, undefined, () => 'none'), owner = {}
    await reviews.plan(owner, root, { requirements: [{ node: '页面', component: 'div', file: 'app/pages/a.vue', source: 'native' }] })
    const result = await reviews.check(owner, root)
    assert.ok(result.issues.some(issue => /app\/pages\/a\.vue：文件不是合法的 UTF-8，构建会直接失败.*用编辑工具把这个文件重新写一遍/.test(issue)), result.issues.join('\n'))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('任务开始时认出项目里已有的整树转写页面：只认含这次设计稿节点的', async () => {
  const page = (prefix: string) => '<template>' + Array.from({ length: 25 }, (_, index) => '<div data-node-id="' + prefix + ':' + index + '"></div>').join('') + '</template>'
  const root = await project({
    'app/components/christmas/Main.vue': page('33'), 'app/pages/other.vue': page('77'), 'app/pages/clean.vue': '<template><div data-design="33:1" /></template>',
    'node_modules/x/a.vue': page('33'), '.mastergo/export/a.vue': page('33'),
  })
  try {
    assert.deepEqual(await transpiledPages(root, ['33:1', '33:7714']), [{ file: 'app/components/christmas/Main.vue', nodes: 25 }])
    assert.deepEqual(await transpiledPages(root, ['99:1']), [])
  } finally { await rm(root, { recursive: true, force: true }) }
})
