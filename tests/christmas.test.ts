import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checklistSkeleton, manifestSummary, preRead, type Manifest } from '../studios/design/src/reader.ts'
import { christmasHost, christmasTarget } from './christmas-fixture.ts'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-christmas-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** 同一份夹具只预读一次，各条断言共用结果。 */
let cached: Promise<{ root: string; manifest: Manifest }> | undefined
function christmas(t: TestContext): Promise<{ root: string; manifest: Manifest }> {
  cached ??= (async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'design-christmas-')))
    const { host } = christmasHost(root)
    const result = await preRead(host, { root, target: christmasTarget })
    assert.ok(result.ok, result.ok ? '' : result.issue)
    return { root, manifest: result.manifest }
  })()
  t.after(async () => { const value = await cached; if (value) await rm(value.root, { recursive: true, force: true }) })
  return cached
}

test('christmas：文件名带括号的导出素材不再被判成缺失', async t => {
  const { manifest } = await christmas(t)
  const failed = manifest.blocks.filter(block => block.status !== 'ok')
  assert.deepEqual(failed.map(block => block.nodeId + ' ' + block.error), [], '59 个区块全部导出成功')
  assert.equal(manifest.blocks.length, 59)
  const hero = manifest.blocks.find(block => block.nodeId === '53:580')!
  assert.equal(hero.assets[0]!.path.split('/').pop(), '圣诞终稿5)-拷贝-53-580.jpg')
  assert.equal(hero.assets[0]!.width, 750); assert.equal(hero.assets[0]!.flattened, undefined, '没被裁切的主视觉照样式摆放')
  assert.equal(manifest.blocks.find(block => block.nodeId === '53:545')!.assets[0]!.path.split('/').pop(), '圣诞终稿2-(1)-拷贝-53-545.jpg')
})

test('christmas：被蒙版或画板裁切过的位图记为已裁切合成，规格改成可见区，不再判成「设计稿放大的小图」', async t => {
  const { manifest } = await christmas(t)
  const asset = (name: string) => manifest.blocks.flatMap(block => block.assets).find(item => item.path.endsWith(name))!
  // 旋转 90° 后被蒙版组裁切：文件已是横向的 625×315，样式却写 354×629 + rotate(90deg) + opacity 0.1
  const texture = asset('image-55-19608.png')
  assert.deepEqual(texture.flattened, { basis: '55:26989', left: 4, top: 0, width: 625, height: 315, clippedBy: '55:26989', rotated: true, opacityBaked: true })
  assert.equal(texture.partial, undefined); assert.equal(texture.scaledByDesign, undefined); assert.equal(texture.recovery, undefined)
  // 只被父容器裁掉上下：662×993 的图只导出了可见的 662×597
  assert.deepEqual(asset('image-55-03509.png').flattened, { basis: '55:03507', left: 0.4, top: 0, width: 662, height: 597, clippedBy: '55:03507' })
  // 区块自己就是图片节点：祖先只在根结构里
  assert.deepEqual(asset('image-55-1189.png').flattened, { basis: '55:2031', left: 0, top: 0, width: 662, height: 652, clippedBy: '55:2031' })
  assert.equal(asset('image-55-28859.png').flattened?.rotated, true); assert.equal(asset('image-55-28859.png').flattened?.opacityBaked, true)
  // 被页面根裁掉顶上 22px 的叠图
  assert.deepEqual(asset('圣诞终稿3-53-557.jpg').flattened, { basis: '33:7714', left: 0, top: 0, width: 750, height: 1602, clippedBy: '33:7714' })
  // 规格表跟着改：照它写不会再旋转、拉伸或重复乘一次不透明度
  const spec = manifest.blocks.find(block => block.nodeId === '55:26989')!.spec!.find(node => node.id === '55:19608')!
  assert.equal(spec.flattened, true); assert.equal(spec.left, 4); assert.equal(spec.top, 0); assert.equal(spec.width, 625); assert.equal(spec.height, 315)
  assert.equal(spec.rotate, undefined); assert.equal(spec.opacity, undefined); assert.equal(spec.anchor, undefined)
  // 没有被裁切的图不受影响
  assert.equal(asset('facebook-55-09985.png').flattened, undefined)
  const summary = manifestSummary(manifest) as { blocks: { nodeId: string; flattened: { node: string }[] }[] }
  assert.deepEqual(summary.blocks.find(block => block.nodeId === '55:26989')!.flattened.map(item => item.node), ['55:19608'])
  assert.match(checklistSkeleton(manifest), /image-55-19608\.png：导出文件已是裁切并旋转后的可见区 625×315/)
})

test('christmas：已裁切位图不占补导出的画布请求', async t => {
  const root = await temporaryRoot(t)
  const { host, canvas } = christmasHost(root)
  await preRead(host, { root, target: christmasTarget, select: { maxBlocks: 59 } })
  const exports = canvas.calls.filter(call => call.name === 'get_frontend_code')
  assert.equal(exports.length, 59, '每个区块导出一次，没有为已裁切位图再按节点导出')
})
