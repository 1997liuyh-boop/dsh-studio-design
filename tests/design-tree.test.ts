import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attributeDiff, encodePng, runCompare, type MeasureJob, type MeasureResult } from '../studios/design/src/compare.ts'
import { compactTree, designTree, maskOf, maskShape, parseDsl, treeBoxes } from '../studios/design/src/designDsl.ts'
import { fetchDesignDsl } from '../studios/design/src/magicGeometry.ts'
import { aliasTree, isAutoName, mainText, nodeAlias, sourceFromTree } from '../studios/design/src/naming.ts'
import { designPrompt } from '../studios/design/src/prompt.ts'
import { DESIGN_TREE_PATH, manifestSummary, preRead, reusableManifest, type Manifest } from '../studios/design/src/reader.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'
import { christmasDslText, christmasHost, christmasTarget } from './christmas-fixture.ts'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-tree-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const raw = parseDsl(christmasDslText)!

test('设计数据：整页盒子、翻转、文字描边、蒙版都能读出来；纯矢量子树折成一个节点', () => {
  assert.equal(parseDsl('不是 JSON'), undefined)
  assert.equal(parseDsl('{"dsl":{"styles":{},"nodes":[{"id":"1:1","type":"FRAME"}]}}')!.nodes[0]!.id, '1:1', '包在 dsl 字段里的也认')
  const { root, nodes, total } = designTree(raw)
  assert.equal(root.id, '33:7714'); assert.deepEqual(root.box, { x: 0, y: 0, width: 750, height: 4216 })
  assert.equal(total, 871)
  // 导出结构里没有坐标的实例
  assert.deepEqual(nodes.get('53:3326')!.box, { x: 146, y: 1223, width: 280, height: 92 })
  assert.equal(nodes.get('53:3326')!.kind, 'instance')
  // 镜像件：盒子就是它实际占的位置，不是变换原点
  const mirrored = nodes.get('55:4446')!
  assert.deepEqual(mirrored.box, { x: 585, y: 1479, width: 118, height: 130 }); assert.equal(mirrored.mirror, true); assert.equal(mirrored.kind, 'vector')
  // 旋转 90° 的位图：盒子是旋转后的外接矩形
  const rotated = nodes.get('55:19608')!
  assert.equal(rotated.rotate, 90); assert.deepEqual([rotated.box.width, rotated.box.height], [629, 354]); assert.equal(rotated.kind, 'image'); assert.match(rotated.image!, /^https:\/\/image-resource\.mastergo\.com\//)
  assert.equal(rotated.opacity, 0.1); assert.equal(rotated.blend, 'luminosity')
  // 文字描边与分段样式
  const title = nodes.get('55:03981')!
  assert.deepEqual(title.stroke, { width: 3, align: 'outside', color: '#842521' })
  assert.equal(title.text!.replace(/\s+/g, ''), '聖好禮雙重奏'); assert.equal(title.runs![0]!.family, '荆南波波黑'); assert.equal(title.runs![0]!.size, 36); assert.equal(title.runs![0]!.color, '#FFD056')
  // 形状描边带内外对齐
  assert.deepEqual(nodes.get('53:8237')!.stroke, { width: 2, align: 'inside', color: '#FCF7CF' })
  // 蒙版：不规则路径
  const group = nodes.get('55:26989')!, mask = maskOf(group)!
  assert.equal(mask.id, '55:26935'); assert.equal(maskShape(mask), 'path')
  // 折叠后节点少了三成，近似盒子不进坐标表
  const unique = [...nodes].filter(([id, node]) => node.id === id)
  assert.ok(unique.length < 650 && unique.length > 500, String(unique.length))
  const boxes = treeBoxes(nodes)
  assert.ok(boxes.has('53:3326')); assert.equal([...nodes.values()].filter(node => node.approximate).every(node => !boxes.has(node.id)), true)
})

test('精简设计树：体积降到原始数据的十分之一以内，同组件的实例只展开一份', () => {
  const { root } = designTree(raw)
  const compact = compactTree(root, new Map([['55:4446', '.mastergo/export/21/asset/icons/svg_1110887d.svg']]), new Map([['53:7319', '标签「剩余次数」']])) as { children: Record<string, unknown>[] }
  const text = JSON.stringify(compact)
  assert.ok(text.length < 110_000, '精简后 ' + Math.round(text.length / 1024) + ' KB')
  const find = (node: Record<string, unknown>, id: string): Record<string, unknown> | undefined => node.id === id ? node : ((node.children ?? []) as Record<string, unknown>[]).map(child => find(child, id)).find(Boolean)
  const all = (node: Record<string, unknown>): Record<string, unknown>[] => [node, ...((node.children ?? []) as Record<string, unknown>[]).flatMap(all)]
  assert.equal(find(compact as never, '55:4446')!.asset, '.mastergo/export/21/asset/icons/svg_1110887d.svg')
  assert.equal(find(compact as never, '53:7319')!.alias, '标签「剩余次数」')
  // 盒子相对父节点
  assert.deepEqual(find(compact as never, '53:3326')!.box, [146, 1223, 280, 92])
  const same = all(compact as never).filter(node => node.sameAs)
  assert.ok(same.length >= 6, '重复的奖品实例只记文字与盒子：' + same.length)
  assert.ok(Array.isArray(same[0]!.texts) && !same[0]!.children)
})

test('语义别名：自动命名的图层按角色与主文字起名，重名加序号，有含义的图层名不动', () => {
  assert.ok(isAutoName('容器 19') && isAutoName('组 129766') && isAutoName('蒙版组 17') && isAutoName('矩形 4065') && isAutoName('image') && isAutoName('圣诞终稿5) 拷贝') === false)
  assert.equal(isAutoName('奖品容器'), false); assert.equal(isAutoName('按钮'), false)
  // 主文字：纯数字和单字不算，除非只有它
  assert.equal(mainText([{ text: '88', size: 30 }, { text: '獎品資訊', size: 26 }]), '獎品資訊')
  assert.equal(mainText([{ text: '9', size: 36 }]), '9')
  const { root, nodes } = designTree(raw)
  const aliases = aliasTree(sourceFromTree(root))
  const page = { width: 750, height: 4216 }
  assert.equal(aliases.get('55:19635')!.alias, '主视觉背景图')
  assert.equal(aliases.get('55:26989')!.role, 'mask-graphic')
  assert.match(aliases.get('53:7166')!.alias, /^标题条「單筆訂單實付滿/)
  assert.match(aliases.get('55:07676')!.alias, /「活動規則」/)
  assert.equal(aliases.has('53:3326'), false, '「按钮」是有含义的图层名，不起别名')
  assert.match(nodeAlias(sourceFromTree(nodes.get('53:3326')!), page).alias, /^按钮「開啟1次」$/)
  // 别名不重复
  const names = [...aliases.values()].map(item => item.alias)
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.some(name => /^小装饰 \d+$/.test(name)))
  assert.ok(aliases.size > 150, String(aliases.size))
})

test('预读带上设计数据：规格表补全、异常按真实数据判断、写出设计树与别名、截到整页参考图', async t => {
  const root = await temporaryRoot(t)
  let sectionCalls = 0
  const result = await preRead(christmasHost(root).host, { root, target: christmasTarget, dsl: async () => raw, geometry: async () => { sectionCalls += 1; return undefined } })
  assert.ok(result.ok)
  const manifest = result.manifest
  assert.deepEqual(manifest.geometry, { source: 'magic', status: 'ok', nodes: 871, detail: 'dsl' })
  assert.equal(sectionCalls, 0, '读到整份设计数据后不再单独请求区块坐标')
  const spec = (id: string) => manifest.blocks.flatMap(block => block.spec ?? []).find(node => node.id === id)!
  assert.deepEqual(spec('55:03981').textStroke, { width: 3, align: 'outside', color: '#842521' })
  assert.deepEqual(spec('53:8237').stroke, { width: 2, align: 'inside', color: '#fcf7cf' })
  assert.deepEqual(spec('53:7166').pageBox, [21, 1339, 707, 46])
  assert.equal(spec('55:26989').maskedBy?.shape, 'path'); assert.equal(spec('55:26989').maskedBy?.id, '55:26935')
  assert.equal(spec('53:3326').left, 146); assert.equal(spec('53:3326').component !== undefined || spec('53:3326').pageBox !== undefined, true)
  // 文字描边：以前完全认不出来
  const strokes = manifest.anomalies!.filter(item => item.kind === 'text-stroke')
  assert.ok(strokes.length >= 2)
  const outside = strokes.find(item => /3px 外描边（#842521）/.test(item.detail))!
  assert.match(outside.fix, /-webkit-text-stroke: 6px #842521 加 paint-order: stroke fill/); assert.ok(outside.nodes!.includes('55:03981'))
  // 蒙版：矩形与圆形用 CSS 裁，不规则路径才整图
  const masks = manifest.anomalies!.filter(item => item.kind === 'mask-lost')
  const blob = masks.find(item => item.nodeId === '55:26989')!
  assert.match(blob.detail, /蒙版是不规则路径/); assert.equal(blob.wholeImage, 'recommended')
  assert.ok(masks.some(item => /蒙版是矩形/.test(item.detail) && /overflow-hidden/.test(item.fix) && !item.wholeImage), '规则形状的蒙版不整图')
  // 别名进了区块、异常与整图
  assert.match(manifest.blocks.find(block => block.nodeId === '53:7166')!.alias!, /^标题条/)
  assert.equal(manifest.aliases!['55:26989']!.role, 'mask-graphic'); assert.equal(blob.alias, manifest.aliases!['55:26989']!.alias)
  // 精简设计树：合法 JSON，一个节点一行
  assert.equal(manifest.designTree!.path, DESIGN_TREE_PATH)
  // 预读同时写出布局方案与线框预览，并登记进清单与摘要
  assert.equal(manifest.layoutPlan!.path, 'docs/design/layout-plan.md'); assert.equal(manifest.layoutPlan!.preview, 'docs/design/layout-plan.html')
  assert.ok(manifest.layoutPlan!.census.flex + manifest.layoutPlan!.census.stack > manifest.layoutPlan!.census.overlay, JSON.stringify(manifest.layoutPlan!.census))
  assert.match(await readFile(join(root, 'docs/design/layout-plan.md'), 'utf8'), /^# 布局方案/)
  assert.match(await readFile(join(root, 'docs/design/layout-plan.html'), 'utf8'), /<title>布局方案 · 线框预览/)
  // 页面骨架：Vue 模板与它的预览一起写出，概况登记进清单
  assert.equal(manifest.layoutPlan!.skeleton, 'docs/design/layout-skeleton.vue'); assert.equal(manifest.layoutPlan!.skeletonPreview, 'docs/design/layout-skeleton.html')
  assert.ok(manifest.layoutPlan!.skeletonCensus!.text > 40)
  assert.match(await readFile(join(root, 'docs/design/layout-skeleton.vue'), 'utf8'), /<template>[\s\S]*<main class="mx-auto[^"]*flex flex-col/)
  assert.match(await readFile(join(root, 'docs/design/layout-skeleton.html'), 'utf8'), /<title>页面骨架预览/)
  assert.deepEqual((manifestSummary(manifest) as { layoutPlan?: unknown }).layoutPlan, manifest.layoutPlan)
  // 布局概要：给用户确认用，只有页面根与一级区块，不带图例说明、装饰图层与背景
  const outline = manifest.layoutPlan!.outline!
  assert.ok(outline.length >= 2 && outline.length <= 24, String(outline.length))
  assert.match(outline[0], /^- /); assert.doesNotMatch(outline[0], /\*\*flex\*\*：|线框预览/, '图例说明不算概要')
  assert.ok(outline.slice(1).every(line => /^ {2}- /.test(line) && !/〔(?:图层|背景)/.test(line)), outline.join('\n'))
  // 任务没定单位时，骨架按设计稿宽度选一个并标成建议（这张稿 750 宽：rpx，1px = 1rpx）
  assert.deepEqual(manifest.layoutPlan!.unit, { unit: 'rpx', factor: 1, proposed: true })
  // 切图清单：单独一份文件，登记进清单与摘要
  assert.equal(manifest.slices!.path, 'docs/design/slices.md'); assert.ok(manifest.slices!.total > 0)
  const slices = await readFile(join(root, 'docs/design/slices.md'), 'utf8')
  assert.match(slices, /^# 切图清单/); assert.equal(slices.split('\n').filter(line => /^\| \d/.test(line)).length, manifest.slices!.total)
  assert.deepEqual((manifestSummary(manifest) as { slices?: unknown }).slices, manifest.slices)
  const text = await readFile(join(root, DESIGN_TREE_PATH), 'utf8')
  const tree = JSON.parse(text) as { root: { id: string; children: unknown[] } }
  assert.equal(tree.root.id, '33:7714'); assert.ok(tree.root.children.length > 20)
  assert.ok(text.length < 160_000, Math.round(text.length / 1024) + ' KB'); assert.ok(text.split('\n').length > 500)
  assert.ok(text.includes('"asset":".mastergo/export/'), '矢量节点指向导出的图形文件')
  // 整页参考图
  assert.deepEqual(manifest.root.screenshot, { path: '.mastergo/export/00-root-33-7714/page.png', width: 750, height: 4216, scale: 1, status: 'ok' })
  const summary = manifestSummary(manifest) as { blocks: { nodeId: string; alias?: string }[]; anomalies: { kind: string; nodes?: unknown; nodeCount?: number }[]; designTree: unknown; pageReference: { status: string } }
  assert.equal(summary.pageReference.status, 'ok'); assert.ok(summary.designTree); assert.match(summary.blocks.find(block => block.nodeId === '53:7166')!.alias!, /^标题条/)
  assert.ok(summary.anomalies.filter(item => item.kind === 'text-stroke').every(item => item.nodes === undefined && item.nodeCount! > 0), '摘要里的异常只带节点数')
  // 用别名点名整图
  const second = await temporaryRoot(t)
  const named = await preRead(christmasHost(second).host, { root: second, target: christmasTarget, dsl: async () => raw, wholeImageNodes: [manifest.blocks.find(block => block.nodeId === '53:7166')!.alias!] })
  assert.ok(named.ok); assert.equal(named.manifest.wholeImages![0]!.nodeId, '53:7166'); assert.equal(named.manifest.wholeImages![0]!.status, 'ok')
  // 设计数据读不到：退回区块坐标，再读不到只用导出结构，预读照常完成
  const third = await temporaryRoot(t)
  const fallback = await preRead(christmasHost(third).host, { root: third, target: christmasTarget, dsl: async () => { throw new Error('设计数据有 30 MB，超过整份读取的上限') }, geometry: async () => new Map([['53:3326', { x: 146, y: 1223, width: 280, height: 92 }]]) })
  assert.ok(fallback.ok); assert.equal(fallback.manifest.geometry!.detail, 'sections'); assert.match(fallback.manifest.geometry!.note!, /整份设计数据没有读到/)
  assert.equal(fallback.manifest.designTree, undefined); assert.ok(fallback.manifest.blocks.some(block => block.alias), '没有设计数据时别名按导出结构起')
  // 没有整页参考图字段的旧清单不复用
  const { screenshot: _dropped, ...legacyRoot } = manifest.root
  await writeFile(join(root, 'docs/design/mastergo-manifest.json'), JSON.stringify({ ...manifest, root: legacyRoot }))
  assert.equal(await reusableManifest(root, '33:7714', '还原页面', christmasTarget), null)
})

test('设计数据接口：令牌只进请求头，超过体积上限或令牌无效时给出原因', async () => {
  const calls: string[] = []
  const fetcher = (async (input: URL | string) => { calls.push(String(input)); return new Response(christmasDslText, { status: 200 }) }) as unknown as typeof fetch
  const dsl = await fetchDesignDsl({ fileId: '209137020368417', layerId: '33:7714', token: 'mg_secret', fetcher })
  assert.equal(dsl!.nodes[0]!.id, '33:7714'); assert.equal(calls[0], 'https://mastergo.com/mcp/dsl?fileId=209137020368417&layerId=33%3A7714')
  await assert.rejects(fetchDesignDsl({ fileId: '1', layerId: '1:1', token: 'mg_secret', fetcher: (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch }), /令牌无效/)
  await assert.rejects(fetchDesignDsl({ fileId: '1', layerId: '1:1', token: 'mg_secret', address: 'https://example.com', fetcher }), /只从 https:\/\/mastergo\.com 读取/)
})

function solid(width: number, height: number, color: [number, number, number], patch?: { x: number; y: number; width: number; height: number; color: [number, number, number] }) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const inside = patch && x >= patch.x && x < patch.x + patch.width && y >= patch.y && y < patch.y + patch.height
    const [r, g, b] = inside ? patch!.color : color
    const o = (y * width + x) * 4
    data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255
  }
  return { width, height, data }
}

test('整页图片对比：页面整页截图对设计稿参考图，差异按区块盒子归因，verify 用它而不是隔离预览图', async t => {
  // 归因：只有落在盒子里的不一致才算这个区块的
  const mask = new Uint8Array(20 * 10)
  for (let y = 0; y < 5; y += 1) for (let x = 0; x < 10; x += 1) mask[y * 20 + x] = 1
  const attributed = attributeDiff(mask, 20, 10, [{ nodeId: 'a', name: '左上', box: { x: 0, y: 0, width: 10, height: 5 } }, { nodeId: 'b', name: '右下', box: { x: 10, y: 5, width: 10, height: 5 } }])
  assert.deepEqual(attributed.map(item => item.ratio), [1, 0])
  const root = await temporaryRoot(t)
  await mkdir(join(root, '.mastergo/export/00-root'), { recursive: true })
  // 设计稿：200×300 的浅色页面，按钮区域是橙色；页面上按钮没画出来
  await writeFile(join(root, '.mastergo/export/00-root/page.png'), encodePng(solid(200, 300, [250, 240, 230], { x: 20, y: 100, width: 80, height: 40, color: [240, 120, 20] })))
  const manifest = {
    schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '1:0', nodeId: '0:1' },
    root: { nodeId: '0:1', name: '主会场', width: 200, height: 300, html: '.mastergo/export/00-root/root.html', screenshot: { path: '.mastergo/export/00-root/page.png', width: 200, height: 300, scale: 1, status: 'ok' } },
    selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 },
    blocks: [
      { nodeId: '1:1', name: '按钮', alias: '按钮「開啟1次」', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 1, dir: '.mastergo/export/01', assets: [], status: 'ok', durationMs: 1, width: 80, height: 40, spec: [{ id: '1:1', tag: 'div', width: 80, height: 40, pageBox: [20, 100, 80, 40] }] },
      { nodeId: '1:2', name: '容器 24', tag: 'div', depth: 1, descendants: 0, instances: 0, index: 2, dir: '.mastergo/export/02', assets: [], status: 'ok', durationMs: 1, width: 160, height: 30, spec: [{ id: '1:2', tag: 'div', width: 160, height: 30, pageBox: [20, 200, 160, 30] }] },
    ],
    variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 }, signals: [], anomalies: [],
  } as unknown as Manifest
  const jobs: MeasureJob[] = []
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => {
    jobs.push(job)
    return {
      warnings: [], blocks: [{ nodeId: '1:1', nodes: { '1:1': { rect: { x: 20, y: 120, width: 80, height: 40 } } } }, { nodeId: '1:2', nodes: { '1:2': { rect: { x: 20, y: 220, width: 160, height: 30 } } } }],
      // 页面顶部有 20px 的公共头部：按页面根的矩形裁掉
      ...(job.pageShot ? { pageShot: { image: encodePng(solid(200, 320, [250, 240, 230])), root: { x: 0, y: 20, width: 200, height: 300 } } } : {}),
    }
  }
  const result = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 1 })
  assert.deepEqual(jobs[0]!.pageShot, { rootId: '0:1' })
  assert.ok(result.page)
  assert.equal(result.page!.similarity, Math.round((1 - 3200 / 60000) * 1000) / 1000)
  assert.equal(result.summary.pageSimilarity, result.page!.similarity)
  assert.deepEqual(result.page!.regions.map(region => [region.nodeId, region.name, region.ratio]), [['1:1', '按钮「開啟1次」', 1]])
  assert.equal(result.blocks.find(block => block.nodeId === '1:1')!.page!.similarity, 0)
  assert.equal(result.blocks.find(block => block.nodeId === '1:2')!.page!.similarity, 1)
  assert.match(result.next, /整页图片对比相似度 0\.947/); assert.match(result.next, /按钮「開啟1次」（1:1，100%）/)
  assert.ok(result.differences.some(item => item.field === 'page-pixel' && item.node === '1:1'))
  const side = await readFile(join(root, result.page!.sideImage!))
  assert.ok(side.length > 100)
  // 没有参考图时不请求整页截图
  jobs.length = 0
  const plain = await runCompare({ root, manifest: { ...manifest, root: { ...manifest.root, screenshot: { status: 'skipped', note: '预读预算不足' } } } as Manifest, url: 'http://localhost:3000/', measurer, round: 1 })
  assert.equal(jobs[0]!.pageShot, undefined); assert.equal(plain.page, undefined)
})

test('提示词：有设计树时说明怎么用它、别名只是名字、整页图片对比以 page 为准', () => {
  const project: Project = { root: '/p', name: 'p', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: {}, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/p', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  const prompt = designPrompt(project, workspace, '实现页面，单位 rpx', 'generate', undefined, [], 'unknown', { path: 'docs/design/mastergo-manifest.json' }, undefined, undefined, { library: 'none' })
  assert.match(prompt, /【设计树与别名】/); assert.match(prompt, /docs\/design\/design-tree\.json/); assert.match(prompt, /data-design 只写节点 ID/)
  assert.match(prompt, /整页图片对比/); assert.match(prompt, /以 page 为准/)
})
