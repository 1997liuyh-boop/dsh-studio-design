import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authorizationFailure, designRoot, manifestSummary, parseNodeTree, preRead, sameShape } from '../studios/design/src/reader.ts'
import { designedFiles, positioningCensus, positioningIssues } from '../studios/design/src/review.ts'
import { browserMissing, launchBrowser } from '../studios/design/src/measure.ts'
import { detectAnomalies } from '../studios/design/src/anomalies.ts'
import type { ToolCallInput, ToolCallOutcome } from '../studios/design/src/host.ts'

/** 只含尺寸所需字节的 PNG 头。 */
function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return head
}

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-0212-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const rootText = '- 节点: 页 (9:0)\n代码内容：\n<div data-node-id="9:0" data-name="页" style="width: 1920px; height: 600px"><div data-node-id="9:10" data-name="活动区" style="width: 1440px; height: 400px"><img data-node-id="9:2" data-name="照片" style="width: 200px; height: 100px" src="./x.png" /></div></div>'
// 区块导出：照片 200×100 只导出了 1 倍图；卡片里的图在实例内部，截不了单张；横幅截出来带着阴影外扩，形状对不上。
const blockHtml = '<div data-node-id="9:10" data-name="活动区" style="width: 1440px; height: 400px"><img data-node-id="9:2" data-name="照片" style="width: 200px; height: 100px" src="./asset/images/photo.png" /><img data-node-id="9:5/3:7" data-name="卡片图" style="width: 180px; height: 120px" src="./asset/images/card.png" /><img data-node-id="9:6" data-name="横幅" style="width: 300px; height: 100px" src="./asset/images/banner.png" /><img data-node-id="9:7/3:1" data-name="实例缩略" style="width: 200px; height: 100px" src="./asset/images/thumb.png" /></div>'

/** 假画布：记录区块导出的调用；2 倍截图按节点给不同的尺寸。 */
function fakeHost(root: string, calls: string[]) {
  const execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const args = input.arguments as Record<string, unknown>, tool = input.name.replace('mcp__design_mastergo__', '')
    if (tool === 'get_selection_node') return { isError: false, content: [{ type: 'text', text: rootText }] }
    if (tool === 'get_variables') return { isError: false, content: [{ type: 'text', text: '变量' }] }
    if (tool === 'get_screenshot') {
      const id = new URL(String(args.targetNodeId)).searchParams.get('layer_id')!
      const path = join(root, 'shots', id.replace(':', '-') + '@2x.png')
      await mkdir(join(root, 'shots'), { recursive: true })
      // 9:2 照片：400×200，形状一致；9:6 横幅：带阴影外扩的 640×260；9:7 是整个实例 600×600。
      const size = id === '9:2' ? [400, 200] : id === '9:6' ? [640, 260] : id === '9:7' ? [600, 600] : [100, 100]
      await writeFile(path, png(size[0]!, size[1]!))
      return { isError: false, content: [{ type: 'text', text: '- [' + id + '] ' + path }] }
    }
    const id = new URL(String((args.targetNodeIds as string[])[0])).searchParams.get('layer_id')!
    calls.push(id)
    const dir = join(root, String(args.outDir))
    await mkdir(join(dir, 'asset/images'), { recursive: true })
    if (id === '9:7') { await writeFile(join(dir, 'asset/images/thumb.png'), png(30, 15)); await writeFile(join(dir, 'x.html'), '<img data-node-id="9:7/3:1" src="./asset/images/thumb.png" />') }
    else { await writeFile(join(dir, 'block.html'), blockHtml); await writeFile(join(dir, 'asset/images/photo.png'), png(200, 100)); await writeFile(join(dir, 'asset/images/card.png'), png(180, 120)); await writeFile(join(dir, 'asset/images/banner.png'), png(300, 100)); await writeFile(join(dir, 'asset/images/thumb.png'), png(30, 15)) }
    return { isError: false, content: [{ type: 'text', text: '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + join(dir, id === '9:7' ? 'x.html' : 'block.html') + '（图片 1，图标 0，图形 0）' }] }
  }
  return { execute, signal: new AbortController().signal, now: () => 0, sleep: async () => {} }
}

test('读设计数据被拒（401）时预读在导出区块之前停下，说清是令牌问题', async t => {
  const root = await temporaryRoot(t), calls: string[] = []
  assert.equal(authorizationFailure('令牌无效，或没有这个文件的权限（HTTP 401）'), true)
  assert.equal(authorizationFailure('请求 MasterGo 超时'), false)
  const result = await preRead(fakeHost(root, calls), { root, target: { fileId: '210921904999262', pageId: 'M', nodeId: '9:0' }, dsl: async () => { throw new Error('令牌无效，或没有这个文件的权限（HTTP 401）') } })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.phase, 'design-data')
  assert.match(result.issue, /210921904999262/)
  assert.match(result.issue, /重新生成令牌/)
  assert.deepEqual(calls, [], '令牌问题不白跑区块导出')
})

test('设计数据因别的原因没读到时照常预读，摘要里明说没有骨架、该怎么写', async t => {
  const root = await temporaryRoot(t), calls: string[] = []
  const result = await preRead(fakeHost(root, calls), { root, target: { fileId: 'f', pageId: 'M', nodeId: '9:0' }, dsl: async () => { throw new Error('请求 MasterGo 超时') } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.manifest.geometry?.status, 'unavailable')
  const summary = manifestSummary(result.manifest) as { noDesignData?: string }
  assert.match(summary.noDesignData!, /请求 MasterGo 超时/)
  assert.match(summary.noDesignData!, /文档流/)
})

test('1 倍导出的位图按 2 倍截图原地换清晰；实例内的、形状对不上的只标记发虚；实例截图形状不对不拿来顶替', async t => {
  const root = await temporaryRoot(t), calls: string[] = []
  const result = await preRead(fakeHost(root, calls), { root, target: { fileId: 'f', pageId: 'M', nodeId: '9:0' } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const assets = result.manifest.blocks[0]!.assets
  const photo = assets.find(asset => asset.path.endsWith('photo.png'))!
  assert.deepEqual(photo.sharpened, { width: 200, height: 100 })
  assert.equal(photo.width, 400); assert.equal(photo.lowResolution, undefined)
  assert.equal((await readFile(join(root, photo.path))).readUInt32BE(16), 400, '文件原地换成了 2 倍图，路径不变')
  const card = assets.find(asset => asset.path.endsWith('card.png'))!
  assert.equal(card.lowResolution, true); assert.equal(card.sharpened, undefined)
  const banner = assets.find(asset => asset.path.endsWith('banner.png'))!
  assert.equal(banner.lowResolution, true, '截图带阴影外扩，形状对不上，不替换')
  const thumb = assets.find(asset => asset.path.endsWith('thumb.png'))!
  assert.equal(thumb.fullImage, undefined)
  assert.match(thumb.recovery!, /整个实例/)
  const summary = manifestSummary(result.manifest) as { blocks: { sharpened: number; lowResolution: string[] }[] }
  assert.equal(summary.blocks[0]!.sharpened, 1)
  assert.equal(summary.blocks[0]!.lowResolution.length, 2)
  assert.equal(sameShape({ width: 400, height: 200 }, { width: 200, height: 100 }), true)
  assert.equal(sameShape({ width: 640, height: 260 }, { width: 300, height: 100 }), false)
})

test('布局写法：照坐标钉出来、容器全写死高度的页面算问题，拆成多个组件也按合计算；骨架那样的写法不算', () => {
  const pinned = (i: number) => '<div class="absolute left-[' + i + 'px] top-[' + i * 2 + 'px] h-[' + (20 + i) + 'px] w-[100px]"><span>文字' + i + '</span></div>'
  const copied = '<template><section class="relative h-[727px]">' + Array.from({ length: 50 }, (_, i) => pinned(i)).join('') + '</section></template>'
  const census = positioningCensus(copied)
  assert.equal(census.pinned, 50)
  // 外层 section 的子元素全是绝对定位，它只能定高，不算；里面 50 个盒子各装着一段文字，算
  assert.equal(census.fixedHeight, 50)
  const issues = positioningIssues(new Map([['app/pages/a.vue', copied]]), { path: 'docs/design/layout-skeleton.vue' })
  assert.equal(issues.length, 1, '没有骨架源码可比时只按定位判断，定高一起点出来')
  assert.match(issues[0]!, /layout-skeleton\.vue/)
  assert.match(issues[0]!, /写死了高度/)
  // 拆成五个组件，每个十处：单看都不多，合计照样报
  const parts = new Map(Array.from({ length: 5 }, (_, k) => ['app/components/P' + k + '.vue', '<template><div class="relative h-[300px]">' + Array.from({ length: 10 }, (_, i) => pinned(i)).join('') + '</div></template>'] as const))
  assert.equal(positioningIssues(parts).length, 1)
  // 有骨架时和骨架比：骨架本身就这样写的不算，比骨架多出很多才算
  const skeletonSource = '<template><main class="flex flex-col">' + Array.from({ length: 30 }, (_, i) => '<section class="relative flex flex-col gap-[8px]"><h2>标题' + i + '</h2><p>正文</p>' + (i % 3 === 0 ? pinned(i) : '') + '</section>').join('') + '</main></template>'
  assert.deepEqual(positioningIssues(new Map([['app/pages/c.vue', skeletonSource]]), { path: 'docs/design/layout-skeleton.vue', source: skeletonSource }), [], '照骨架写的定高与定位不算')
  const both = positioningIssues(new Map([['app/pages/a.vue', copied]]), { path: 'docs/design/layout-skeleton.vue', source: skeletonSource })
  assert.equal(both.length, 2)
  assert.match(both[0]!, /骨架里是/)
  assert.match(both[1]!, /骨架只在稿面本来就定高的盒子上写高度/)
  // 文档流写法：flex 排开、只有几个角标定位、图片写定高
  const flow = '<template><main class="flex flex-col gap-[40px]">' + Array.from({ length: 30 }, (_, i) => '<section class="relative flex flex-col gap-[12px] p-[24px]"><img class="h-[200px] w-full" src="/a.png" /><h2>标题' + i + '</h2><p>正文</p>' + (i % 5 === 0 ? '<span class="absolute right-[8px] top-[8px]">角标</span>' : '') + '</section>').join('') + '</main></template>'
  assert.deepEqual(positioningIssues(new Map([['app/pages/b.vue', flow]])), [])
})

test('没登记计划时按 data-design 找到这次还原写的文件', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'app/pages'), { recursive: true })
  await mkdir(join(root, 'app/components'), { recursive: true })
  await writeFile(join(root, 'app/pages/x.vue'), '<template><div data-design="9:10">a</div></template>')
  await writeFile(join(root, 'app/components/Other.vue'), '<template><div data-design="1:1">b</div></template>')
  const files = await designedFiles(root, ['9:0', '9:10'])
  assert.deepEqual([...files.keys()], ['app/pages/x.vue'])
})

test('Playwright 自带浏览器没装时改用系统的 Chrome / Edge；别的启动错误照常抛出', async () => {
  assert.equal(browserMissing("browserType.launch: Executable doesn't exist at C:\\ms-playwright\\chromium_headless_shell-1255\\chrome.exe"), true)
  const tried: string[] = []
  const chromium = { launch: async (options: Record<string, unknown>) => { tried.push(String(options.channel ?? options.executablePath ?? 'bundled')); if (options.channel === 'msedge') return 'edge'; throw new Error("browserType.launch: Executable doesn't exist at x") } }
  assert.equal(await launchBrowser(chromium, { headless: true }), 'edge')
  assert.deepEqual(tried.slice(0, 3), ['bundled', 'chrome', 'msedge'])
  // 记住能用的那个：下次直接用
  tried.length = 0
  assert.equal(await launchBrowser(chromium, { headless: true }), 'edge')
  assert.deepEqual(tried, ['msedge'])
  const broken = { launch: async () => { throw new Error('Target page, context or browser has been closed') } }
  await assert.rejects(launchBrowser(broken, {}), /has been closed/)
  const none = { launch: async () => { throw new Error("Executable doesn't exist at x") } }
  await assert.rejects(launchBrowser(none, {}), /npx playwright install chromium/)
})

test('没有设计数据时，文字不多的蒙版组也截整图备用；正文多的内容块不整体出图', () => {
  const html = '<div data-node-id="1:0" data-name="页" style="width: 1920px"><div data-node-id="1:1" data-name="蒙版组 标题" style="width: 400px; height: 80px"><div data-node-id="1:2" data-name="蒙版" style="width: 400px; height: 80px"></div><img data-node-id="1:3" data-name="花纹" style="width: 500px; height: 120px" src="./a.png" /><div data-node-id="1:4" data-name="文字">Christmas Check-in</div></div>'
    + '<div data-node-id="2:1" data-name="蒙版组 正文" style="width: 400px; height: 400px"><img data-node-id="2:2" style="width: 400px; height: 400px" src="./b.png" />' + Array.from({ length: 5 }, (_, i) => '<div data-node-id="2:' + (10 + i) + '">第' + i + '段</div>').join('') + '</div></div>'
  const root = designRoot(parseNodeTree(html))!
  const anomalies = detectAnomalies({ root, blocks: [] })
  const title = anomalies.find(item => item.nodeId === '1:1' && item.kind === 'mask-lost')
  assert.equal(title?.wholeImage, 'optional')
  assert.match(title!.fix, /直接用整图/)
  const body = anomalies.find(item => item.nodeId === '2:1' && item.kind === 'mask-lost')
  assert.equal(body?.wholeImage, undefined)
})
