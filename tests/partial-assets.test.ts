import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { preRead, scanAssets, checklistSkeleton, manifestSummary } from '../studios/design/src/reader.ts'
import { templateIssues } from '../studios/design/src/review.ts'
import { compareNode, type MeasuredNode } from '../studios/design/src/compare.ts'
import type { ToolCallInput, ToolCallOutcome } from '../studios/design/src/host.ts'

/** 只含尺寸所需字节的 PNG 头。 */
function png(width: number, height: number): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return head
}
/** 只含尺寸所需字节的 JPEG 头。 */
function jpeg(width: number, height: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03, 0x01, 0x11, 0x00])
}
const rootText = '- 节点: 页 (9:0)\n代码内容：\n<div data-node-id="9:0" data-name="页" style="width: 1920px; height: 600px"><div data-node-id="9:10" data-name="站点墙" style="width: 1440px"><img data-node-id="9:1" data-name="logo" style="width: 193px; height: 20px" src="./x.png" /></div></div>'
const blockHtml = '<div data-node-id="9:10" data-name="站点墙" style="width: 1440px"><img data-node-id="9:1" data-name="logo" style="width: 193px; height: 20px" src="./asset/images/logo.jpg" /><img data-node-id="9:2" data-name="全图" style="width: 100px; height: 50px" src="./asset/images/ok.jpg" /><img data-node-id="9:5/3:7" data-name="实例内图" style="width: 180px; height: 28px" src="./asset/images/inner.png" /><img data-node-id="9:6" data-name="小图放大" style="width: 296px; height: 386px" src="./asset/images/small.jpg" /><img data-node-id="9:7/3:1" data-name="站点logo" style="width: 193px; height: 20px" src="./asset/images/tiny.png" /></div>'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-partial-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** 假画布：区块导出给缩略 logo；按 logo 节点单独导出时给全图。 */
function fakeHost(root: string, calls: string[]) {
  const execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const args = input.arguments as Record<string, unknown>, tool = input.name.replace('mcp__design_mastergo__', '')
    if (tool === 'get_selection_node') return { isError: false, content: [{ type: 'text', text: rootText }] }
    if (tool === 'get_variables') return { isError: false, content: [{ type: 'text', text: '变量' }] }
    if (tool === 'get_screenshot') {
      // 2 倍截图：9:7 给 386×40（取代缩略图），9:6 仍是 193×385（设计稿本身放大）。
      const id = new URL(String(args.targetNodeId)).searchParams.get('layer_id')!
      const path = join(root, 'shots', id.replace(':', '-') + '@2x.png')
      await mkdir(join(root, 'shots'), { recursive: true })
      await writeFile(path, png(id === '9:7' ? 386 : 193, id === '9:7' ? 40 : 385))
      return { isError: false, content: [{ type: 'text', text: '- [' + id + '] ' + path }] }
    }
    const id = new URL(String((args.targetNodeIds as string[])[0])).searchParams.get('layer_id')!
    calls.push(id)
    const dir = join(root, String(args.outDir))
    await mkdir(join(dir, 'asset/images'), { recursive: true })
    if (id === '9:1') { await writeFile(join(dir, 'asset/images/logo-full.jpg'), jpeg(772, 80)); await writeFile(join(dir, 'logo.html'), '<img data-node-id="9:1" src="./asset/images/logo-full.jpg" />') }
    // 按实例导出：同名文件是全图，另有一张更大的无关图，应取同名的那张。
    else if (id === '9:5') { await writeFile(join(dir, 'asset/images/inner.png'), jpeg(360, 56)); await writeFile(join(dir, 'asset/images/other.png'), jpeg(900, 900)); await writeFile(join(dir, 'logo.html'), '<img data-node-id="9:5/3:7" src="./asset/images/inner.png" />') }
    // 小图单独导出仍是 193×385：设计稿本身放大。
    else if (id === '9:6') { await writeFile(join(dir, 'asset/images/small.jpg'), jpeg(193, 385)); await writeFile(join(dir, 'logo.html'), '<img data-node-id="9:6" src="./asset/images/small.jpg" />') }
    else if (id === '9:7') { await writeFile(join(dir, 'asset/images/tiny.png'), png(24, 20)); await writeFile(join(dir, 'logo.html'), '<img data-node-id="9:7/3:1" src="./asset/images/tiny.png" />') }
    else { await writeFile(join(dir, 'block.html'), blockHtml); await writeFile(join(dir, 'asset/images/logo.jpg'), jpeg(24, 20)); await writeFile(join(dir, 'asset/images/ok.jpg'), jpeg(100, 50)); await writeFile(join(dir, 'asset/images/inner.png'), jpeg(23, 28)); await writeFile(join(dir, 'asset/images/small.jpg'), jpeg(193, 385)); await writeFile(join(dir, 'asset/images/tiny.png'), png(24, 20)) }
    return { isError: false, content: [{ type: 'text', text: '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + join(dir, id === '9:1' ? 'logo.html' : 'block.html') + '（图片 1，图标 0，图形 0）' }] }
  }
  return { execute, signal: new AbortController().signal, now: () => 0, sleep: async () => {} }
}

test('导出像素不足稿面九成的位图标 partial，并按节点补导出全图', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, '.mastergo/export/b/asset/images'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/b/block.html'), blockHtml)
  await writeFile(join(root, '.mastergo/export/b/asset/images/logo.jpg'), jpeg(24, 20))
  await writeFile(join(root, '.mastergo/export/b/asset/images/ok.jpg'), jpeg(100, 50))
  await writeFile(join(root, '.mastergo/export/b/asset/images/inner.png'), jpeg(23, 28))
  await writeFile(join(root, '.mastergo/export/b/asset/images/small.jpg'), jpeg(193, 385))
  await writeFile(join(root, '.mastergo/export/b/asset/images/tiny.png'), png(24, 20))
  const assets = await scanAssets(root, '.mastergo/export/b', ['.mastergo/export/b/block.html'])
  const logo = assets.find(asset => asset.path.endsWith('logo.jpg'))!, ok = assets.find(asset => asset.path.endsWith('ok.jpg'))!
  assert.equal(logo.partial, 0.12); assert.equal(logo.usedBy, '9:1')
  assert.equal(ok.partial, undefined)

  const calls: string[] = []
  const result = await preRead(fakeHost(root, calls), { root, target: { fileId: 'f', pageId: 'M', nodeId: '9:0' } })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(calls, ['9:10', '9:5', '9:1', '9:6', '9:7'], '区块导出后按素材路径顺序对每张 partial 图补导出一次；实例内部节点按实例 ID 导出')
  const block = result.manifest.blocks[0]!
  const recovered = block.assets.find(asset => asset.path.endsWith('logo.jpg'))!
  assert.equal(recovered.fullWidth, 772); assert.equal(recovered.fullHeight, 80)
  const inner = block.assets.find(asset => asset.path.endsWith('inner.png'))!
  assert.match(inner.fullImage!, /\/full\/9-5\/asset\/images\/inner\.png$/, '同名文件优先于更大的无关图'); assert.equal(inner.fullWidth, 360)
  const small = block.assets.find(asset => asset.path.endsWith('small.jpg'))!
  assert.equal(small.scaledByDesign, true); assert.equal(small.fullImage, undefined); assert.match(small.recovery!, /设计稿把它放大/)
  const tiny = block.assets.find(asset => asset.path.endsWith('tiny.png'))!
  assert.match(tiny.fullImage!, /\/full\/9-7\/preview\.png$/, '导出仍是缩略图时用 2 倍截图'); assert.equal(tiny.fullWidth, 386); assert.match(tiny.recovery!, /2 倍截图/)
  assert.match(recovered.fullImage!, /\/full\/9-1\/asset\/images\/logo-full\.jpg$/)
  assert.ok(await readFile(join(root, recovered.fullImage!)))
  const checklist = checklistSkeleton(result.manifest)
  assert.match(checklist, /logo\.jpg：导出只有 24×20（稿面 193×20，12%），已按节点补导出全图/)
  const summary = manifestSummary(result.manifest) as { blocks: { partial: { path: string; fullImage?: string }[] }[] }
  assert.equal(summary.blocks[0]!.partial.length, 4); assert.ok(summary.blocks[0]!.partial[0]!.fullImage)
})

test('check：partial 图用 cover / fill 拉伸算问题；compare：位图放大超过 1.25 倍算 stretch', () => {
  const found = templateIssues('a.vue', '<template><img src="/x/logo.jpg" class="h-5 w-[193px] object-cover" /><img src="/x/ok.jpg" class="object-cover" /><img src="/x/logo.jpg" style="object-fit: none" /></template>', [], ['/x/logo.jpg'])
  assert.equal(found.issues.length, 1); assert.match(found.issues[0]!, /导出像素只有稿面盒子的一部分/)
  const root: MeasuredNode = { rect: { x: 0, y: 0, width: 1440, height: 300 } }
  const stretched: MeasuredNode = { rect: { x: 10, y: 10, width: 193, height: 20 }, image: { src: 'http://localhost/logo.jpg', naturalWidth: 24, naturalHeight: 20, objectFit: 'cover' } }
  const diffs = compareNode('9:10', { id: '9:1', tag: 'img', width: 193, height: 20 }, stretched, root, undefined, undefined)
  assert.deepEqual(diffs.map(item => item.field + ':' + item.level), ['stretch:fail'])
  assert.match(diffs[0]!.actual, /放大 8 倍/)
  const svg: MeasuredNode = { ...stretched, image: { ...stretched.image!, src: 'http://localhost/icon.svg' } }
  assert.deepEqual(compareNode('9:10', { id: '9:1', tag: 'img', width: 193, height: 20 }, svg, root, undefined, undefined), [])
  const none: MeasuredNode = { ...stretched, image: { ...stretched.image!, objectFit: 'none' } }
  assert.deepEqual(compareNode('9:10', { id: '9:1', tag: 'img', width: 193, height: 20 }, none, root, undefined, undefined), [])
  // 设计稿本身放大的位图不算拉伸。
  assert.deepEqual(compareNode('9:10', { id: '9:1', tag: 'img', width: 193, height: 20 }, stretched, root, undefined, undefined, { designScaled: new Set(['logo.jpg']) }), [])
})
