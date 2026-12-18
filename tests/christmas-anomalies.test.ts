import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPlacementsToTree, declaredFontFamilies, parseSectionList, textWidth } from '../studios/design/src/anomalies.ts'
import { checklistSkeleton, designRoot, manifestSummary, parseNodeTree, preRead, requestedWholeImages, reusableManifest, type Manifest } from '../studios/design/src/reader.ts'
import { anomalyIssues, manifestAssets } from '../studios/design/src/review.ts'
import { christmasHost, christmasTarget, magicSections, rootHtml } from './christmas-fixture.ts'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-christmas-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

/** 同一份夹具只预读一次（不带第二条几何通道），各条断言共用结果。 */
let cached: Promise<{ root: string; manifest: Manifest }> | undefined
function christmas(t: TestContext): Promise<{ root: string; manifest: Manifest }> {
  cached ??= (async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'design-christmas-')))
    const result = await preRead(christmasHost(root).host, { root, target: christmasTarget })
    assert.ok(result.ok, result.ok ? '' : result.issue)
    return { root, manifest: result.manifest }
  })()
  t.after(async () => { const value = await cached; if (value) await rm(value.root, { recursive: true, force: true }) })
  return cached
}

const magicGeometry = async () => new Map(magicSections.map(section => [section.id, { x: Number(section.x), y: Number(section.y), width: Number(section.width), height: Number(section.height) }]))

test('christmas：只靠导出结构也能认出没有坐标的实例、被遮住的图层、挤掉文字的描边、蒙版与专用字体', async t => {
  const { manifest } = await christmas(t)
  const anomalies = manifest.anomalies!
  const of = (kind: string) => anomalies.filter(item => item.kind === kind)
  // 「开启1次」按钮：以前被当成备用件隐藏掉
  const button = of('unpositioned')
  assert.deepEqual(button.map(item => item.nodeId), ['53:3326'])
  assert.equal(button[0]!.placement, undefined); assert.match(button[0]!.fix, /不得删除、隐藏/); assert.match(button[0]!.detail, /稿面上是显示的/)
  // 三张被主视觉盖住的旧图：不用实现，素材不用登记
  assert.deepEqual(of('occluded').map(item => item.nodeId), ['53:545', '53:557', '53:563'])
  assert.equal(of('occluded')[0]!.covers?.length, 1)
  // 「剩余次数」「活动规则」「我的奖品」六个胶囊：描边写成 border 后差 4px 放不下
  assert.equal(of('border-squeeze').length, 6)
  assert.match(of('border-squeeze').find(item => item.nodeId === '53:8237')!.detail, /文字「剩余次数」需要约 88px.*内宽只剩 84px/)
  // 纯图形的蒙版组应当整图；带正文的蒙版组不整图；实例内部的合并成每个实例一条
  const masks = of('mask-lost')
  assert.deepEqual(masks.filter(item => item.wholeImage === 'recommended').map(item => item.nodeId).sort(), ['55:03507', '55:26989', '55:28725', '55:28762', '55:28860'])
  assert.equal(masks.find(item => item.nodeId === '55:2031')!.wholeImage, undefined, '里面有 12 段正文的蒙版组不整体出图')
  assert.equal(masks.filter(item => item.nodeId.includes('/')).length, 0, '实例内部节点不单列')
  assert.equal(masks.find(item => item.nodeId === '55:2661')!.wholeImage, 'optional')
  assert.equal(masks.some(item => item.nodeId === '55:28757'), false, '嵌在已整图节点里的蒙版不重复列')
  // 专用字体：两种字体各一条，加上标题字、按钮面、徽章这些装饰组合
  const fonts = of('custom-font')
  assert.deepEqual(fonts.filter(item => !item.wholeImage).map(item => item.name), ['荆南波波黑', 'JiangChengYuanTi'])
  assert.ok(['49:3903', '53:3326', '55:05271', '55:03975', '55:07676', '55:18144'].every(id => fonts.some(item => item.nodeId === id && item.wholeImage === 'optional')))
  assert.equal(of('misplaced').length, 0, '没有第二条通道时不猜翻转件的位置')
  assert.equal(manifest.geometry, undefined)
  // 节点整图：应当整图的排在前面，都按节点 2 倍截图落盘
  const whole = manifest.wholeImages!
  assert.deepEqual(whole.slice(0, 5).map(item => item.reason), Array(5).fill('recommended'))
  const blob = whole.find(item => item.nodeId === '55:26989')!
  assert.equal(blob.status, 'ok'); assert.equal(blob.image, '.mastergo/export/whole/55-26989.png'); assert.equal(blob.pixelWidth, 240); assert.equal(blob.width, 628.71)
  assert.deepEqual(blob.covers?.map(path => path.split('/').pop()), ['image-55-19608.png'])
  assert.match(checklistSkeleton(manifest), /### 数据异常/)
  const summary = manifestSummary(manifest) as { anomalies: unknown[]; wholeImages: { nodeId: string; covers: number }[] }
  assert.equal(summary.anomalies.length, anomalies.length); assert.equal(summary.wholeImages.find(item => item.nodeId === '55:26989')!.covers, 1)
})

test('christmas：有 Magic 区块坐标时补上实例位置、纠正翻转件，规格表与整页骨架按它改写', async t => {
  const root = await temporaryRoot(t)
  const result = await preRead(christmasHost(root).host, { root, target: christmasTarget, geometry: magicGeometry })
  assert.ok(result.ok)
  const manifest = result.manifest
  assert.deepEqual(manifest.geometry, { source: 'magic', status: 'ok', nodes: 107, detail: 'sections' })
  const button = manifest.anomalies!.find(item => item.kind === 'unpositioned')!
  assert.deepEqual(button.placement, { basis: '33:7714', left: 146, top: 1223, width: 280, height: 92, source: 'magic' })
  assert.match(button.fix, /按给出的位置绝对定位/)
  const spec = manifest.blocks.find(block => block.nodeId === '53:3326')!.spec![0]!
  assert.equal(spec.absolute, true); assert.equal(spec.left, 146); assert.equal(spec.top, 1223); assert.equal(spec.parent, '33:7714')
  // 镜像件：导出把它写在右边一个自身宽度的位置
  const mirrored = manifest.anomalies!.find(item => item.kind === 'misplaced' && item.nodeId === '55:4446')!
  assert.match(mirrored.detail, /偏了 118 \/ 0px：节点带水平翻转/)
  assert.equal(mirrored.placement!.basis, '55:02833'); assert.ok(Math.abs(mirrored.placement!.left - 586.35) < 0.1); assert.equal(mirrored.placement!.width, 118)
  assert.ok(manifest.anomalies!.some(item => item.kind === 'misplaced' && item.nodeId === '55:09488'))
  assert.equal(manifest.anomalies!.filter(item => item.kind === 'misplaced').length, 10)
  const tree = designRoot(parseNodeTree(rootHtml))!
  applyPlacementsToTree(tree, manifest.anomalies!)
  assert.match(tree.children.find(child => child.id === '53:3326')!.style!, /position: absolute; left: 146px; top: 1223px/)
  // 通道读不到只是少了校正，预读照常完成
  const second = await temporaryRoot(t)
  const failed = await preRead(christmasHost(second).host, { root: second, target: christmasTarget, geometry: async () => { throw new Error('401 未授权') } })
  assert.ok(failed.ok); assert.deepEqual(failed.manifest.geometry, { source: 'magic', status: 'unavailable', note: '401 未授权' })
  assert.equal(parseSectionList('{"sections":[{"id":"53:3326","x":146,"y":1223,"width":280,"height":92},{"id":"bad"}]}')!.get('53:3326')!.x, 146)
  assert.equal(parseSectionList('不是 JSON'), undefined)
})

test('christmas：用户点名的节点按节点导出整图；截图失败时如实记录', async t => {
  assert.deepEqual(requestedWholeImages('实现页面，单位 rpx\n整图 容器 19、55:1376'), ['容器 19', '55:1376'])
  assert.deepEqual(requestedWholeImages('整图：「按钮」'), ['按钮'])
  assert.deepEqual(requestedWholeImages('整图优先实现'), [])
  const root = await temporaryRoot(t)
  const result = await preRead(christmasHost(root).host, { root, target: christmasTarget, wholeImageNodes: ['容器 19', '55:1376', '不存在的图层'] })
  assert.ok(result.ok)
  const whole = result.manifest.wholeImages!
  assert.deepEqual(whole.slice(0, 3).map(item => [item.nodeId, item.reason, item.status]), [['不存在的图层', 'recommended', 'failed'], ['53:7319', 'recommended', 'ok'], ['55:1376', 'recommended', 'ok']])
  assert.match(whole[1]!.note!, /用户在需求里点名整图/); assert.equal(whole[1]!.covers?.length, 2)
  assert.equal(await reusableManifest(root, '33:7714', '整图 容器 19'), null, '点名整图时不复用旧清单')
  const offline = await temporaryRoot(t)
  const none = await preRead(christmasHost(offline, { calls: [], noScreenshots: true }).host, { root: offline, target: christmasTarget })
  assert.ok(none.ok)
  assert.ok(none.manifest.wholeImages!.every(item => item.status !== 'ok'))
  assert.match(none.manifest.wholeImages![0]!.note!, /截图失败/)
})

test('素材登记：被遮住的图层与已用整图代替的碎片不必登记；check 认出整树转写、藏起没有坐标的节点、对已裁切位图再旋转', async t => {
  const { manifest } = await christmas(t)
  const all = manifestAssets(manifest)
  assert.equal(all.some(path => path.includes('53-545') || path.includes('53-557') || path.includes('53-563')), false, '被盖住的三张旧图不要求登记')
  assert.ok(all.some(path => path.endsWith('image-55-19608.png')))
  assert.equal(manifestAssets(manifest, ['.mastergo/export/whole/55-26989.png']).some(path => path.endsWith('image-55-19608.png')), false, '登记了整图后，它里面的碎片不再要求登记')
  const rules = Array.from({ length: 30 }, (_, index) => '[data-node-id="55:' + index + '"] {\n  left: 1rem;\n}').join('\n')
  const transpiled = '<template><div data-design="53:3326" hidden></div><img class="rotate-90 object-cover" src="/christmas/a.png" alt="" /></template>\n<style scoped>\n' + rules + '\n</style>'
  const issues = anomalyIssues('app/components/christmas/ChristmasMain.vue', transpiled, ['/christmas/a.png'], ['53:3326'])
  assert.equal(issues.length, 4)
  assert.match(issues[0]!, /30 条按节点 ID 写的规则/); assert.match(issues[1]!, /节点 53:3326 被隐藏/); assert.match(issues[2]!, /不能再加 rotate/); assert.match(issues[3]!, /不要用 object-cover/)
  assert.deepEqual(anomalyIssues('a.vue', '<template><img class="w-[625rpx]" src="/christmas/a.png" alt="" /><div data-design="53:3326"></div></template>', ['/christmas/a.png'], ['53:3326']), [])
  assert.equal(textWidth('剩余次数', 22), 88); assert.equal(Math.round(textWidth('5,000', 26)), 72)
  assert.deepEqual(declaredFontFamilies(['@font-face { font-family: "荆南波波黑"; src: url(a.woff2) }']), ['荆南波波黑'])
})
