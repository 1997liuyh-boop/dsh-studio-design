/**
 * 设计稿之外的切图：用户在需求里写「切图 <稿面节点>[ 背景]：<来源>」，工作室取图并用进骨架。
 * 真实稿的情形：切好的按钮、面板的上中下三段边框、整页背景摆在画板外面，名字和稿面节点对不上，同尺寸的又有好几个。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodePng, type Image } from '../studios/design/src/compare.ts'
import { parseDsl } from '../studios/design/src/designDsl.ts'
import { applyExternalBackgrounds, externalBackgroundValue, requestedSlices, slicePlacement } from '../studios/design/src/externalSlices.ts'
import { declClass, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { restoreBrief, sliceList, sliceMarkdown } from '../studios/design/src/brief.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import { manifestSummary, preRead, reusableManifest } from '../studios/design/src/reader.ts'
import { christmasDslText, christmasHost, christmasTarget } from './christmas-fixture.ts'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-slices-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const solid = (width: number, height: number): Image => ({ width, height, data: new Uint8Array(width * height * 4).fill(200) })
const element = (id: string, decls: [string, string][], children: SkeletonElement[] = [], extra: Partial<SkeletonElement> = {}): SkeletonElement => ({ tag: 'div', id, name: id, decls, children, ...extra })
const layer = (id: string, children: SkeletonElement[] = []) => element(id, [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['z-index', '-1'], ['width', '100px'], ['height', '40px']], children)
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)

test('需求里的切图行：节点 ID 里的冒号不当分隔，链接、节点 ID、项目文件三种来源，背景与三段式', () => {
  const link = 'https://mastergo.com/file/209137020368417?page_id=33%3A03&layer_id=164%3A096576'
  const found = requestedSlices([
    '实现这张活动页 https://mastergo.com/file/209137020368417?page_id=33%3A03&layer_id=164%3A77555',
    '切图 164:77634：' + link,
    '- 切图 「次数按钮」: 164:096445',
    '切图 模块3 背景：下 164:101412、上 164:100980、中 164:101184',
    '切图 模块2（背景）= public/img/panel.png',
    '背景切图 页面：assets\\bg\\page.jpg',
    '切图 用项目里已有的图标，不要另外导出',
    '切图要按 2 倍图',
  ].join('\n'))
  assert.deepEqual(found.map(item => [item.target, item.mode, item.axis, item.sources.map(source => source.kind + ':' + (source.nodeId ?? source.path))]), [
    ['164:77634', 'replace', undefined, ['node:164:096576']],
    ['次数按钮', 'replace', undefined, ['node:164:096445']],
    ['模块3', 'background', 'y', ['node:164:100980', 'node:164:101184', 'node:164:101412']],
    ['模块2', 'background', undefined, ['file:public/img/panel.png']],
    ['页面', 'background', undefined, ['file:assets/bg/page.jpg']],
  ])
  assert.deepEqual([found[0]!.sources[0]!.fileId, found[0]!.sources[0]!.pageId], ['209137020368417', '33:03'])
  assert.deepEqual(found[2]!.sources.map(source => source.part), ['start', 'middle', 'end'], '写了段名的按段名排，不按书写顺序')
  assert.ok(found.every(item => !item.problem))
  // 没写段名的三张按上、中、下；左、中、右是横向的三段
  assert.deepEqual(requestedSlices('切图 面板：1:1 1:2 1:3')[0]!.sources.map(source => [source.nodeId, source.part]), [['1:1', 'start'], ['1:2', 'middle'], ['1:3', 'end']])
  assert.equal(requestedSlices('切图 面板：1:1 1:2 1:3')[0]!.mode, 'background', '三张就是三段式背景')
  assert.equal(requestedSlices('切图 进度条 背景：左=a.png，中=b.png，右=c.png')[0]!.axis, 'x')
  // 图层名本身就叫「背景」：不当成背景模式的后缀
  assert.deepEqual(requestedSlices('切图 背景：164:101641').map(item => [item.target, item.mode]), [['背景', 'replace']])
  // 写得不对的行：能认出来是切图行的指出问题，不取图
  assert.match(requestedSlices('切图 按钮：164:1、164:2')[0]!.problem!, /一个节点对应一张切图/)
  assert.match(requestedSlices('切图 按钮：164:1、桌面上那张')[0]!.problem!, /认不出来/)
  assert.match(requestedSlices('切图 按钮：https://mastergo.com/file/1?page_id=2')[0]?.problem ?? '没有认成切图行', /没有认成切图行/, '没有 layer_id 的链接、又没有别的来源：当普通的话')
  // 同一个节点写两次：以后一次为准；归一后的写法与顺序、空白无关
  assert.deepEqual(requestedSlices('切图 按钮：1:1\n切图 按钮：1:2').map(item => item.sources[0]!.nodeId), ['1:2'])
  assert.equal(requestedSlices('切图  按钮 ： 1:1')[0]!.key, requestedSlices('切图 按钮:1:1')[0]!.key)
  // 一行里连着写了两条
  assert.deepEqual(requestedSlices('切图 按钮：1:1；切图 面板 背景：a.png。').map(item => [item.target, item.mode]), [['按钮', 'replace'], ['面板', 'background']])
})

test('切图按多大摆：和节点差不多大的按盒子，差得多的按自己的尺寸居中；项目里的文件按最接近的倍数折算', () => {
  assert.deepEqual(slicePlacement({ width: 212, height: 188 }, { width: 106, height: 94 }, 2), { width: 106, height: 94, scale: 2, fit: true })
  // 切图带着盒子外的投影：280×99 的图摆在 260×80 的节点上，四边各伸出一点
  assert.deepEqual(slicePlacement({ width: 560, height: 198 }, { width: 260, height: 80 }, 2), { width: 280, height: 99, scale: 2, fit: false, bleed: { left: 10, top: 9.5, right: 10, bottom: 9.5 } })
  // 不知道是几倍图：318×282 对 106×94 的节点是 3 倍图
  assert.deepEqual(slicePlacement({ width: 318, height: 282 }, { width: 106, height: 94 }), { width: 106, height: 94, scale: 3, fit: true })
  assert.equal(slicePlacement({ width: 106, height: 94 }, { width: 106, height: 94 }).scale, 1)
  // 比节点小：居中，伸出量是负的
  assert.deepEqual(slicePlacement({ width: 160, height: 160 }, { width: 100, height: 100 }, 2).bleed, { left: -10, top: -10, right: -10, bottom: -10 })
})

test('外部切图当背景：垫底的图层与容器原来的背景由它代替，内容与压在上面的图层不动', () => {
  const badge = element('badge', [['position', 'absolute'], ['right', '0px'], ['top', '0px'], ['width', '20px'], ['height', '20px']])
  const panel = element('panel', [['display', 'flex'], ['flex-direction', 'column'], ['background', '#fff'], ['box-shadow', '0px 2px 4px #0003'], ['border-radius', '12px']], [
    layer('ribbon', [layer('ribbon-inner')]), layer('stars'), element('title', [], [], { tag: 'p', text: '标题' }), badge,
  ])
  const page = element('root', [], [panel, element('photo', [['width', '10px']], [], { tag: 'img', attrs: { src: '/a.png' } })])
  const three = { nodeId: 'panel', axis: 'y' as const, box: { width: 750, height: 1290 }, images: [{ path: '.mastergo/export/slices/p-bg-1.png', pixelWidth: 1500, pixelHeight: 300 }, { path: '.mastergo/export/slices/p-bg-2.png', pixelWidth: 1500, pixelHeight: 1708 }, { path: '.mastergo/export/slices/p-bg-3.png', pixelWidth: 1500, pixelHeight: 572 }] }
  const { page: next, results } = applyExternalBackgrounds(page, [three, { nodeId: 'photo', box: { width: 10, height: 10 }, images: [{ path: 'x.png' }] }, { nodeId: 'nowhere', box: { width: 1, height: 1 }, images: [{ path: 'y.png' }] }])
  const rebuilt = find(next, 'panel')!
  assert.deepEqual(rebuilt.children.map(child => child.id), ['title', 'badge'])
  assert.deepEqual(rebuilt.decls.map(([property]) => property), ['display', 'flex-direction', 'border-radius', 'background'])
  // 上下两段按容器的宽折成稿面像素、贴两头，中间一段铺在两段之间
  assert.equal(rebuilt.decls.at(-1)![1], 'url(/.mastergo/export/slices/p-bg-1.png) 0px 0px / 100% 150px no-repeat, url(/.mastergo/export/slices/p-bg-3.png) 0px 100% / 100% 286px no-repeat, url(/.mastergo/export/slices/p-bg-2.png) 0px 150px / 100% calc(100% - 436px) no-repeat')
  assert.deepEqual(results.get('panel'), { status: 'ok', layers: ['ribbon', 'stars'], nodes: ['ribbon', 'ribbon-inner', 'stars'], replaced: true })
  assert.equal(results.get('photo')!.status, 'leaf'); assert.equal(results.get('nowhere')!.status, 'missing')
  assert.equal(find(page, 'panel')!.children.length, 4, '不改传进来的元素树')
  // 写成 Tailwind 类：任意属性，空格换下划线，单位换成任务单位
  assert.equal(declClass(rebuilt.decls.at(-1)!, value => value + 'rpx'), '[background:url(/.mastergo/export/slices/p-bg-1.png)_0_0_/_100%_150rpx_no-repeat,url(/.mastergo/export/slices/p-bg-3.png)_0_100%_/_100%_286rpx_no-repeat,url(/.mastergo/export/slices/p-bg-2.png)_0_150rpx_/_100%_calc(100%_-_436rpx)_no-repeat]')
  // 一张：铺满；横向三段；缺尺寸的三段写不了
  assert.equal(externalBackgroundValue({ nodeId: 'a', box: { width: 100, height: 50 }, images: [{ path: 'bg.png' }] }), 'url(/bg.png) 0px 0px / 100% 100% no-repeat')
  assert.equal(externalBackgroundValue({ nodeId: 'a', axis: 'x', box: { width: 300, height: 40 }, images: [{ path: 'l.png', pixelWidth: 40, pixelHeight: 80 }, { path: 'm.png', pixelWidth: 10, pixelHeight: 80 }, { path: 'r.png', pixelWidth: 60, pixelHeight: 80 }] }),
    'url(/l.png) 0px 0px / 20px 100% no-repeat, url(/r.png) 100% 0px / 30px 100% no-repeat, url(/m.png) 20px 0px / calc(100% - 50px) 100% no-repeat')
  assert.equal(applyExternalBackgrounds(page, [{ ...three, images: three.images.map(({ path }) => ({ path })) }]).results.get('panel')!.status, 'size')
})

test('预读：按对应关系取图，整张替换进节点整图、背景写进骨架，还原方案逐条列出；同一批切图再来不重读', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'design-assets'), { recursive: true })
  await writeFile(join(root, 'design-assets/panel.png'), encodePng(solid(300, 140)))
  const request = [
    '实现主会场',
    '切图 53:9469：164:096576',                       // 整张替换：画板外的切图图层
    '切图 55:02833 背景：design-assets/panel.png',     // 当背景：项目里的文件
    '切图 55:03441 背景：164:100980、164:101184、164:101412',
    '切图 按钮：164:096507',                           // 同名图层有两个
    '切图 不存在的图层：164:1',
    '切图 55:1376：design-assets/missing.png',
    '切图 55:2661：../outside.png',
  ].join('\n')
  const canvas = { calls: [] as { name: string; args: Record<string, unknown> }[] }
  const result = await preRead(christmasHost(root, canvas).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, externalSlices: requestedSlices(request) })
  assert.ok(result.ok)
  const manifest = result.manifest, slices = manifest.externalSlices!
  assert.deepEqual(slices.map(slice => [slice.nodeId, slice.mode, slice.status, slice.applied]), [
    ['53:9469', 'replace', 'ok', true], ['55:02833', 'background', 'ok', true], ['55:03441', 'background', 'ok', true], [slices[3]!.nodeId, 'replace', 'ok', true],
    ['不存在的图层', 'replace', 'failed', undefined], ['55:1376', 'replace', 'failed', undefined], ['55:2661', 'replace', 'failed', undefined],
  ])
  // 画板外的切图按文件、页面与节点定位去截 2 倍图
  const shot = canvas.calls.find(call => call.name === 'get_screenshot' && String(call.args.targetNodeId).includes('164%3A096576'))!
  assert.equal(shot.args.scale, 2); assert.match(String(shot.args.targetNodeId), /file=209137020368417.*page_id=33%3A03/)
  // 整张替换：记进节点整图，骨架里是一张图；切图和节点不一样大时按自己的尺寸居中
  const whole = manifest.wholeImages!.find(item => item.nodeId === '53:9469')!
  assert.equal(whole.external, true); assert.equal(whole.image, '.mastergo/export/slices/53-9469-slice.png'); assert.equal(whole.status, 'ok')
  assert.deepEqual(whole.bleed, { left: 7, top: -17, right: 7, bottom: -17 })
  assert.match(slices[0]!.note!, /切图 120×60 和节点 106×94 不一样大/)
  assert.ok(['53:3326', '49:3903'].includes(slices[3]!.nodeId)); assert.match(slices[3]!.note!, /叫「按钮」的图层有 2 个，取了第一个（\d+:\d+）；不是它的话改写节点 ID/)
  assert.match(slices[4]!.note!, /稿面里找不到「不存在的图层」/)
  assert.match(slices[5]!.note!, /项目里没有这个文件/); assert.match(slices[6]!.note!, /文件不在项目目录里|项目里没有这个文件/)
  assert.ok((await stat(join(root, '.mastergo/export/slices/55-02833-bg.png'))).size > 0)
  const preview = await readFile(join(root, manifest.layoutPlan!.skeletonPreview!), 'utf8'), vue = await readFile(join(root, manifest.layoutPlan!.skeleton!), 'utf8')
  assert.match(preview, /<img[^>]+src="\/\.mastergo\/export\/slices\/53-9469-slice\.png"/)
  assert.match(preview, /data-design="55:02833"[^>]*|background: url\(\/\.mastergo\/export\/slices\/55-02833-bg\.png\) 0px 0px \/ 100% 100% no-repeat/)
  assert.ok(preview.includes('url(/.mastergo/export/slices/55-02833-bg.png) 0px 0px / 100% 100% no-repeat'))
  assert.match(vue, /url\(\/\.mastergo\/export\/slices\/55-03441-bg-2\.png\)_0_[\d.]+rpx_\/_100%_calc\(100%_-_[\d.]+rpx\)_no-repeat/)
  // 被背景代替的垫底图层不在骨架里了，比对也不再找它们
  assert.ok(slices[1]!.layers!.length >= 1 && slices[1]!.dropped!.length >= slices[1]!.layers!.length)
  for (const id of slices[1]!.dropped!.slice(0, 5)) assert.ok(!preview.includes('data-design="' + id + '"'), id)
  // 切图清单与还原方案
  const list = sliceList(manifest)
  assert.equal(list.rows.find(row => row.nodeId === '53:9469')!.why, '用户指定的设计稿外切图，整个节点用它')
  assert.equal(list.rows.filter(row => row.kind === 'background').length, 4)
  assert.match(sliceMarkdown(list), /## 设计稿外的切图/)
  const brief = restoreBrief({ manifest, project: { framework: 'Vue', dependencies: {} }, unit: { unit: 'rpx', proposed: true }, plain: true })
  assert.match(brief.markdown, /设计稿外的切图（按需求里写的对应关系）/)
  assert.match(brief.markdown, /（53:9469） 整个换成切图 `\.mastergo\/export\/slices\/53-9469-slice\.png`（来源 164:096576），里面的图层不再画/)
  assert.match(brief.markdown, /（55:03441） 的背景用上、中、下三段切图.*上下两段固定，中间一段随内容拉伸；容器里的内容照常排/)
  assert.match(brief.markdown, /「不存在的图层」 没用上：稿面里找不到/)
  assert.match(brief.markdown, /还有别的切图.*一行一条告诉我/)
  assert.deepEqual([brief.slices.external!.used, brief.slices.external!.failed], [4, 3])
  const prompt = restorePrompt({ request, rootId: manifest.root.nodeId, brief, unit: { unit: 'rpx' }, imageInput: 'unsupported', hasSkeleton: true })
  assert.match(prompt, /设计稿外的切图（用户指定的对应关系）：骨架已经按它写好/); assert.match(prompt, /有 3 条没用上/)
  assert.equal((manifestSummary(manifest) as { externalSlices?: unknown[] }).externalSlices?.length, 7)
  // 同一批切图：沿用清单；多一条、少一条或改了来源：重新读取；确认方案的那次调用不带需求原文，沿用
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify(manifest))
  assert.ok(await reusableManifest(root, '33:7714', request, christmasTarget))
  assert.ok(await reusableManifest(root, '33:7714', '', christmasTarget))
  assert.equal(await reusableManifest(root, '33:7714', request + '\n切图 55:2686：164:5', christmasTarget), null)
  assert.equal(await reusableManifest(root, '33:7714', request.replace('164:096576', '164:096602'), christmasTarget), null)
  assert.equal(await reusableManifest(root, '33:7714', '实现主会场', christmasTarget), null)
})

test('预读：没写切图行的需求不受影响；没有外部切图时还原方案只给写法说明', async t => {
  const root = await temporaryRoot(t)
  const result = await preRead(christmasHost(root).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, externalSlices: requestedSlices('实现主会场，切图用 2 倍图') })
  assert.ok(result.ok)
  assert.equal(result.manifest.externalSlices, undefined)
  assert.ok(!result.manifest.wholeImages!.some(item => item.external))
  const brief = restoreBrief({ manifest: result.manifest, project: { framework: 'Vue', dependencies: {} }, unit: { unit: 'rpx', proposed: true }, plain: true })
  assert.match(brief.markdown, /设计稿之外另有切图（摆在画板外面的，或单独发的文件）时，一行一条告诉我它对应稿面的哪个节点/)
  assert.match(brief.markdown, /`切图 <稿面节点> 背景：<来源>`/)
  assert.equal(brief.slices.external, undefined)
})
