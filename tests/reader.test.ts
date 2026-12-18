import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checklistSkeleton, collectImages, designRoot, imageSize, manifestSummary, parseExportResult, parseNodeTree, parseSelectionResult, preRead, reusableManifest, selectBlocks, slugFor, CALL_TIMEOUT_MS, MANIFEST_PATH, type Manifest } from '../studios/design/src/reader.ts'
import type { ToolCallInput, ToolCallOutcome } from '../studios/design/src/host.ts'

const rootText = await readFile(new URL('./fixtures/mastergo-selection-root.txt', import.meta.url), 'utf8')
const bannerHtml = await readFile(new URL('./fixtures/mastergo-export-banner.html', import.meta.url), 'utf8')

/** 1×1 PNG 头与 2×3 JPEG 头，只含尺寸所需字节。 */
function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return head
}
function jpeg(width: number, height: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03, 0x01, 0x11, 0x00])
}

test('根节点结果能切出 HTML 并解析成带尺寸与实例计数的节点树', () => {
  const html = parseSelectionResult(rootText)
  assert.ok(html.startsWith('<div'))
  const root = designRoot(parseNodeTree(html))
  assert.ok(root)
  assert.equal(root.id, '3:28788'); assert.equal(root.name, '原文件-首頁-1920'); assert.equal(root.width, 1920); assert.equal(root.height, 5989)
  assert.equal(root.children.length, 4)
  assert.equal(root.instances, 59)
  const top = root.children[0]!
  assert.equal(top.name, '顶部'); assert.equal(top.height, 472); assert.equal(top.descendants, 16)
  // 属性值里的 JSON 含有引号与特殊字符，标签不会被截断
  const search = top.children[0]!.children[1]!
  assert.equal(search.tag, 'ui-component'); assert.equal(search.id, '129:96651'); assert.equal(search.name, '顶部搜索栏')
  // 实例的 MasterGo 属性值随节点保留，供映射与选型参考
  assert.deepEqual(search.props, { '属性 1': 'PC' })
  assert.deepEqual(top.children[0]!.children[0]!.props, { '未登陆': true, '已登录': false })
  assert.equal(parseSelectionResult('### [1] 顶栏 (46:96909)\n```html\n<div data-node-id="46:96909"></div>\n```'), '<div data-node-id="46:96909"></div>')
})

test('区块选择：小子树或实例直接成块，大容器下探，超过上限进入 pending', () => {
  const root = designRoot(parseNodeTree(parseSelectionResult(rootText)))!
  const { blocks, pending } = selectBlocks(root)
  const ids = blocks.map(block => block.nodeId)
  assert.ok(ids.includes('3:28790'), '顶部整块导出')
  assert.ok(ids.includes('3:59592') && ids.includes('3:28834'), '优惠券与通知拆开')
  assert.ok(!ids.includes('3:28914') && ids.includes('3:60873'), '热门商品拆到行与按钮')
  assert.equal(ids.filter(id => blocks.find(block => block.nodeId === id)!.parentId === '3:28915').length, 6, '六行商品各自一块')
  assert.ok(ids.includes('3:73244') && ids.includes('3:63335'), '侧边栏与页脚实例')
  assert.deepEqual(pending, [])
  assert.ok(blocks.every(block => block.instances <= 6 && (block.descendants <= 24 || block.depth >= 4)))
  const limited = selectBlocks(root, { maxBlocks: 3 })
  assert.equal(limited.blocks.length, 3); assert.ok(limited.pending.length > 0)
})

test('导出 HTML 的图片按 CSS 尺寸登记，目录名不含冒号', () => {
  const images = collectImages(parseNodeTree(bannerHtml))
  const first = images.get('asset/images/矩形-59067-3-28806.jpg'), last = images.get('asset/images/矩形-59071-3-28803.jpg')
  assert.deepEqual(first, { cssWidth: 480, cssHeight: 270, usedBy: '3:28806', position: 'first' })
  assert.equal(last?.position, 'last')
  assert.equal(slugFor(3, 'banner位-显示范围', '3:28800'), '03-banner位-显示范围-3-28800')
  assert.match(slugFor(12, 'icon/44/箭头', '3:41402'), /^12-icon-44-箭头-3-41402$/)
})

test('结果文本解析：导出文件、预览图与失败标记；图片尺寸读取', () => {
  const text = '✅ 已导出 HTML（共 1 个文件）\n- [1] D:\\p\\.mastergo\\export\\01-top\\顶栏.html（图片 0，图标 5，图形 0）\n📌 设计稿截图\n- [1] [46:96909] D:\\p\\shots\\顶栏_46-96909.png\n⚠️ [3:1] 预览图保存失败'
  const parsed = parseExportResult(text)
  assert.deepEqual(parsed.files, ['D:\\p\\.mastergo\\export\\01-top\\顶栏.html'])
  assert.deepEqual(parsed.screenshots, ['D:\\p\\shots\\顶栏_46-96909.png'])
  assert.equal(parsed.screenshotFailed, true)
  assert.deepEqual(parseExportResult('- [3:2] screenshots://doc/root/页脚_3-63335.png').screenshots, ['screenshots://doc/root/页脚_3-63335.png'])
  assert.deepEqual(imageSize(png(480, 270)), { width: 480, height: 270 })
  assert.deepEqual(imageSize(jpeg(192, 270)), { width: 192, height: 270 })
  assert.deepEqual(imageSize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 64 64"></svg>'), 'a.svg'), { width: 40, height: 40 })
  assert.equal(imageSize(Buffer.from('RIFF....WEBP')), undefined)
})

interface FakeCanvas { calls: { name: string; args: Record<string, unknown> }[]; timeouts: Set<string>; conflicts: Set<string> }

function targetId(value: unknown): string {
  const target = String(value)
  return target.startsWith('https://') ? new URL(target).searchParams.get('layer_id') ?? '' : target
}

/** 假画布：按节点写出导出 HTML 与素材，模拟超时和路径冲突。 */
function fakeHost(root: string, canvas: FakeCanvas, signal = new AbortController().signal) {
  let clock = 0
  const execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const args = input.arguments as Record<string, unknown>
    const tool = input.name.replace('mcp__design_mastergo__', '')
    canvas.calls.push({ name: tool, args })
    assert.equal(args.projectDir, root)
    if (tool === 'get_selection_node') return { isError: false, content: [{ type: 'text', text: rootText }] }
    if (tool === 'get_variables') return { isError: false, content: [{ type: 'text', text: '✅ 变量 3 个' }] }
    if (tool === 'get_screenshot') {
      const id = targetId(args.targetNodeId), path = join(root, 'shots', id.replace(':', '-') + '.png')
      await mkdir(join(root, 'shots'), { recursive: true }); await writeFile(path, png(100, 50))
      return { isError: false, content: [{ type: 'text', text: '- [' + id + '] ' + path }] }
    }
    const id = targetId((args.targetNodeIds as string[])[0]!)
    if (canvas.timeouts.has(id)) return { isError: true, error: { message: '❌ 获取失败: timeout' }, content: [] }
    if (canvas.conflicts.has(id)) return { isError: true, error: { message: '❌ 前端代码落盘失败: 导出资源路径冲突且内容不同: asset/icons/svg_1.svg' }, content: [] }
    const dir = join(root, String(args.outDir))
    await mkdir(join(dir, 'asset/images'), { recursive: true })
    const html = id === '3:28790' ? bannerHtml : '<div data-node-id="' + id + '" data-name="块"><img data-node-id="' + id + '/1" style="width: 100px; height: 50px" src="./asset/images/a.png" /></div>'
    await writeFile(join(dir, 'block.html'), html, 'utf8')
    if (id === '3:28790') {
      for (const [name, width] of [['矩形-59067-3-28806.jpg', 192], ['矩形-59068-3-28802.jpg', 480], ['矩形-59069-3-28804.jpg', 480], ['矩形-59070-3-28805.jpg', 480], ['矩形-59071-3-28803.jpg', 192]] as const) await writeFile(join(dir, 'asset/images', name), jpeg(width, 270))
      await mkdir(join(dir, 'asset/icons'), { recursive: true })
      for (const name of ['svg_d835b5bd.svg', 'svg_3f4d96a2.svg']) await writeFile(join(dir, 'asset/icons', name), '<svg width="16" height="16"></svg>')
    }
    else await writeFile(join(dir, 'asset/images/a.png'), png(100, 50))
    await mkdir(join(root, 'shots'), { recursive: true }); await writeFile(join(root, 'shots', id.replace(':', '-') + '.png'), png(100, 50))
    return { isError: false, content: [{ type: 'text', text: '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + join(dir, 'block.html') + '（图片 1，图标 0，图形 0）\n📌 预览图\n- [1] [' + id + '] ' + join(root, 'shots', id.replace(':', '-') + '.png') }] }
  }
  return { execute, signal, now: () => clock, sleep: async (ms: number) => { clock += ms } }
}

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-reader-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('预读按区块串行导出，标出裁切素材，超时的大区块拆子节点，写出 manifest 与清单骨架', async t => {
  const root = await temporaryRoot(t)
  const canvas: FakeCanvas = { calls: [], timeouts: new Set(['3:28833']), conflicts: new Set() }
  const host = fakeHost(root, canvas)
  const result = await preRead(host, { root, target: { fileId: '200435353859581', pageId: 'M', nodeId: '3:28788' } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const manifest = result.manifest
  assert.equal(manifest.root.nodeId, '3:28788'); assert.equal(manifest.root.height, 5989)
  assert.equal(canvas.calls[0]!.name, 'get_selection_node')
  const routed = new URL(String(canvas.calls[0]!.args.targetNodeId))
  assert.equal(routed.searchParams.get('file'), '200435353859581')
  assert.equal(routed.searchParams.get('page_id'), 'M')
  assert.equal(routed.searchParams.get('layer_id'), '3:28788')
  // 整页参考图是预读的最后一次画布请求：最重，放最后，超时也不耽误前面的读取。
  assert.equal(canvas.calls.at(-2)!.name, 'get_variables')
  assert.equal(canvas.calls.at(-1)!.name, 'get_screenshot')
  assert.equal(new URL(String(canvas.calls.at(-1)!.args.targetNodeId)).searchParams.get('layer_id'), '3:28788')
  assert.ok(canvas.calls.filter(call => call.name === 'get_frontend_code').every(call => (call.args.targetNodeIds as string[]).length === 1 && call.args.writeToFile === true && call.args.frontendFramework === 'html' && String(call.args.outDir).startsWith('.mastergo/export/')))
  const top = manifest.blocks.find(block => block.nodeId === '3:28790')!
  assert.equal(top.status, 'ok'); assert.match(top.html!, /^\.mastergo\/export\/01-顶部-3-28790\/block\.html$/)
  assert.equal(top.screenshot?.status, 'ok')
  // 区块内的组件实例：节点 ID、实例名、尺寸、位置与属性值写进 manifest，供映射表匹配
  const names = top.components!.map(instance => instance.name)
  assert.ok(names.includes('顶栏') && names.includes('顶部搜索栏'), '顶部区块包含顶栏与搜索栏实例')
  const bar = top.components!.find(instance => instance.nodeId === '46:96909')!
  assert.equal(bar.name, '顶栏'); assert.equal(bar.height, 42); assert.deepEqual(bar.props, { '未登陆': true, '已登录': false })
  assert.ok(manifest.blocks.find(block => block.nodeId === '3:73244')?.components?.some(instance => instance.name === '侧边栏'), '区块自身是实例时也登记')
  assert.equal(manifest.blocks.reduce((count, block) => count + (block.components?.length ?? 0), 0), 59, '全部实例都落在某个区块里')
  assert.deepEqual(top.assets.filter(asset => asset.clipped).map(asset => [asset.path.split('/').pop(), asset.clipped, asset.width, asset.cssWidth]), [['矩形-59067-3-28806.jpg', 'left', 192, 480], ['矩形-59071-3-28803.jpg', 'right', 192, 480]])
  // 优惠券通知模块本身不在区块里（子树太大），它的两个子节点各自成块；这里让其中一块超时后再拆
  const coupon = manifest.blocks.find(block => block.nodeId === '3:59592')!
  assert.equal(coupon.status, 'ok')
  assert.equal(manifest.variables.status, 'ok')
  assert.deepEqual(manifest.pending, [])
  const saved = JSON.parse(await readFile(join(root, MANIFEST_PATH), 'utf8')) as Manifest
  assert.equal(saved.blocks.length, manifest.blocks.length)
  const checklist = await readFile(join(root, 'docs/design/implementation-checklist.md'), 'utf8')
  assert.match(checklist, /\| 3:28790 \| 顶部 \|/)
  assert.match(checklist, /矩形-59067-3-28806\.jpg：画布裁掉了左侧/)
  assert.match(checklist, /## 五、待映射组件/)
  assert.ok(saved.blocks.find(block => block.nodeId === '3:28790')!.components!.some(instance => instance.nodeId === '129:96651'))
  const withMapping = manifestSummary(manifest, false, { matched: [] }) as { blocks: { components: { name: string }[] }[]; mapping?: object }
  assert.ok(withMapping.blocks.some(block => block.components.some(instance => instance.name === '顶部搜索栏')))
  assert.deepEqual(withMapping.mapping, { matched: [] })
  assert.ok((await reusableManifest(root, '3:28788', '实现首页')) !== null)
  assert.equal(await reusableManifest(root, '3:28788', '请重新读取设计稿'), null)
  assert.equal(await reusableManifest(root, '9:9', '实现首页'), null)
  const summary = manifestSummary(manifest) as { blocks: { clipped: string[] }[] }
  assert.equal(summary.blocks.length, manifest.blocks.length)
  assert.ok(summary.blocks.some(block => block.clipped.length === 2))
})

test('超时或路径冲突的区块拆成子节点导出，下一请求等待服务端冷却；根节点读不到时不写文件', async t => {
  const root = await temporaryRoot(t)
  // 顶部整块超时 → 拆成「容器 129364」与「banner16:9」；容器冲突 → 再拆成三个实例
  const canvas: FakeCanvas = { calls: [], timeouts: new Set(['3:28790']), conflicts: new Set(['3:28827']) }
  const host = fakeHost(root, canvas)
  const result = await preRead(host, { root, target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const top = result.manifest.blocks.find(block => block.nodeId === '3:28790')!
  assert.equal(top.status, 'timeout'); assert.match(top.error!, /拆成 2 个子节点/)
  assert.ok(result.manifest.blocks.some(block => block.nodeId === '46:96909' && block.status === 'ok' && block.parentId === '3:28827'))
  assert.ok(result.manifest.blocks.some(block => block.nodeId === '3:28791' && block.status === 'ok'))
  const order = canvas.calls.map(call => call.args.targetNodeIds ? targetId((call.args.targetNodeIds as string[])[0]) : call.name)
  assert.deepEqual(order.slice(0, 5), ['get_selection_node', '3:28790', '3:28827', '46:96909', '129:96651'])
  assert.equal(await reusableManifest(root, '3:28788', '实现首页'), null, '有未成功区块时不复用')

  const broken = await preRead({ ...fakeHost(root, { calls: [], timeouts: new Set(), conflicts: new Set() }), execute: async () => ({ isError: true, error: { message: '❌ 获取失败: 请求超时 (120s)' }, content: [] }) }, { root: join(root, 'other'), target: { fileId: 'f', pageId: 'M', nodeId: '3:1' } })
  assert.equal(broken.ok, false)
  if (!broken.ok) { assert.equal(broken.phase, 'root'); assert.match(broken.issue, /打开该文件和页面/) }
  assert.equal(CALL_TIMEOUT_MS, 150_000)
})

test('清单骨架只在缺失时写入，已有内容保留', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, 'docs/design/implementation-checklist.md'), '# 人工清单\n', 'utf8')
  const result = await preRead(fakeHost(root, { calls: [], timeouts: new Set(), conflicts: new Set() }), { root, target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, select: { maxBlocks: 2 } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(await readFile(join(root, 'docs/design/implementation-checklist.md'), 'utf8'), '# 人工清单\n')
  assert.equal(result.manifest.blocks.length, 2); assert.ok(result.manifest.pending.length > 0)
  assert.match(checklistSkeleton(result.manifest), /未导出的节点/)
  assert.doesNotMatch(checklistSkeleton(result.manifest), /stage=compare/)
  assert.match(checklistSkeleton(result.manifest), /stage=verify/)
})

test('工具声称成功但没有 HTML、没有切图或仍引用远程素材时，区块不能标记成功', async t => {
  for (const failure of ['html', 'icon', 'remote']) {
    const root = await temporaryRoot(t)
    const canvas: FakeCanvas = { calls: [], timeouts: new Set(), conflicts: new Set() }
    const original = fakeHost(root, canvas)
    const host = { ...original, execute: async (input: ToolCallInput) => {
      const result = await original.execute(input)
      if (!input.name.endsWith('get_frontend_code')) return result
      const dir = join(root, String((input.arguments as Record<string, unknown>).outDir))
      if (failure === 'html') await rm(join(dir, 'block.html'))
      else if (failure === 'icon') await rm(join(dir, 'asset/icons/svg_d835b5bd.svg'))
      else await writeFile(join(dir, 'block.html'), '<div><img src="https://example.test/missing.svg?token=private" /></div>')
      return result
    } }
    const result = await preRead(host, { root, target: { fileId: 'f', pageId: 'M', nodeId: '3:28788' }, select: { maxBlocks: 1 } })
    assert.equal(result.ok, true)
    if (!result.ok) continue
    assert.equal(result.manifest.blocks[0]!.status, 'error')
    assert.doesNotMatch(result.manifest.blocks[0]!.error ?? '', /token=private/)
    assert.equal(await reusableManifest(root, '3:28788', '实现页面'), null)
  }
})

test('缓存必须匹配文件页面节点及实际资源；优化请求强制重新读取', async t => {
  const root = await temporaryRoot(t), target = { fileId: 'source-file', pageId: 'page-a', nodeId: '3:28788' }
  const result = await preRead(fakeHost(root, { calls: [], timeouts: new Set(), conflicts: new Set() }), { root, target })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.ok(await reusableManifest(root, target.nodeId, '实现页面', target))
  assert.equal(await reusableManifest(root, target.nodeId, '实现页面', { ...target, fileId: 'other-file' }), null)
  assert.equal(await reusableManifest(root, target.nodeId, '实现页面', { ...target, pageId: 'page-b' }), null)
  assert.equal(await reusableManifest(root, target.nodeId, '优化当前节点', target), null)
  await rm(join(root, result.manifest.blocks[0]!.assets[0]!.path))
  assert.equal(await reusableManifest(root, target.nodeId, '实现页面', target), null)
})

test('跨文件节点按完整 goto 链接读取，活动文件变量可明确跳过', async t => {
  const root = await temporaryRoot(t), canvas: FakeCanvas = { calls: [], timeouts: new Set(), conflicts: new Set() }
  const result = await preRead(fakeHost(root, canvas), { root, target: { fileId: 'target-file', pageId: 'page-b', nodeId: '3:28788' }, readVariables: false, select: { maxBlocks: 1 } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  for (const call of canvas.calls) {
    const targets = call.args.targetNodeIds ?? [call.args.targetNodeId]
    for (const target of targets as string[]) {
      const url = new URL(target)
      assert.equal(url.searchParams.get('file'), 'target-file')
      assert.equal(url.searchParams.get('page_id'), 'page-b')
      assert.match(url.searchParams.get('layer_id')!, /^\d+:\d+$/)
    }
  }
  assert.equal(canvas.calls.some(call => call.name === 'get_variables'), false)
  assert.equal(result.manifest.variables.status, 'skipped')
  assert.match(result.manifest.variables.summary!, /活动画布与目标文件不同/)
})
