/**
 * 0.15.0 的回归：少用定位、页面由工作室写出。
 * 垫底的装饰图层合成一张图写进容器背景；带位置尺寸的背景图写成 Tailwind 认得的任意属性；
 * 确认方案后页面骨架直接落盘成页面文件；比对不再要求合成掉的图层带标记，骨架里有而页面上没有的节点算失败。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { declClass, skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { applyBackdrops, backdropGroups, type BackdropShot } from '../studios/design/src/skeletonBackdrop.ts'
import { writeSkeletonPage } from '../studios/design/src/skeletonAssets.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import { runCompare, type MeasureJob, type MeasureResult, type MeasuredNode } from '../studios/design/src/compare.ts'

type Decls = [string, string][]
const el = (id: string | undefined, decls: Decls, children: SkeletonElement[] = [], extra: Partial<SkeletonElement> = {}): SkeletonElement => ({ tag: 'div', ...(id ? { id } : {}), decls, children, ...extra })
const behind = (id: string, extra: Partial<SkeletonElement> = {}, more: Decls = [], children: SkeletonElement[] = []) => el(id, [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['z-index', '-1'], ['width', '100px'], ['height', '40px'], ...more], children, extra)
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const shot = (key: string, inside: boolean): BackdropShot => ({ key, path: '.mastergo/export/backdrop/' + key + '.png', left: 15, top: 72, width: 672, height: 312, inside })

/** 一个卡片：底下垫着一块底色、一张光效图，上面是一行文字。 */
const card = () => el('card', [['position', 'relative'], ['isolation', 'isolate'], ['background', '#FFF3E5'], ['padding', '20px']], [
  behind('glow', { tag: 'img', graphic: true }),
  behind('plate', {}, [['background', '#FFFFFF']], [el('plate-line', [['height', '1px']])]),
  el('title', [], [], { tag: 'span', text: '标题' }),
])

test('带图片、位置尺寸的背景写成任意属性：bg-[url(…)_…] 会被 Tailwind 4 编译成无效的 background-color', () => {
  const unit = (px: number) => px + 'px'
  assert.equal(declClass(['background', 'url(/design/a/b.png) 15px 72px / 672px 312px no-repeat'], unit), '[background:url(/design/a/b.png)_15px_72px_/_672px_312px_no-repeat]')
  assert.match(declClass(['background', 'url(/design/a/b.png) 0px 0px / 100px 50px no-repeat, #FFF3E5'], unit), /^\[background:url\(/)
  // 纯色与渐变照旧用 bg-[…]：这两种 Tailwind 认得出类型
  assert.equal(declClass(['background', '#FFF3E5'], unit), 'bg-[#FFF3E5]')
  assert.match(declClass(['background', 'linear-gradient(180deg, #091F38 0%, #0D489C 100%)'], unit), /^bg-\[linear-gradient/)
})

test('垫底层分组：同一个容器里连着的、不带文字的垫底层成一组，组里至少有一张图', () => {
  const groups = backdropGroups(card())
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0]!.layers, ['glow', 'plate'])
  // 合成掉的图层连同里面的节点都记下来：比对时这些节点在页面上没有元素
  assert.deepEqual(groups[0]!.nodes, ['glow', 'plate', 'plate-line'])
  assert.equal(groups[0]!.base, true)
  // 只有一层、或全是纯色块：不合成（一层不省定位，纯色块本来就能写成背景）
  assert.deepEqual(backdropGroups(el('one', [], [behind('only', { tag: 'img', graphic: true }), el('t', [], [], { text: '字' })])), [])
  assert.deepEqual(backdropGroups(el('plain', [], [behind('a', {}, [['background', '#000']]), behind('b', {}, [['background', '#111']])])), [])
  // 带文字的、带混合模式的图层不进组：文字要留在页面上，混合模式合成后结果会变
  assert.deepEqual(backdropGroups(el('worded', [], [behind('pic', { tag: 'img', graphic: true }), behind('label', {}, [], [el('word', [], [], { text: '限时' })])])), [])
  assert.deepEqual(backdropGroups(el('blend', [], [behind('pic', { tag: 'img', graphic: true }), behind('light', { tag: 'img', graphic: true }, [['mix-blend-mode', 'screen']])])), [])
})

test('合成之后：图层换成容器的一层背景，容器不再需要定位上下文；伸出容器的换成一张定位的图', () => {
  const inside = applyBackdrops(card(), new Map([['glow', shot('glow', true)]]))
  assert.deepEqual(inside.page.children.map(child => child.id), ['title'])
  assert.equal(value(inside.page, 'background'), 'url(/.mastergo/export/backdrop/glow.png) 15px 72px / 672px 312px no-repeat, #FFF3E5')
  assert.equal(value(inside.page, 'position'), undefined); assert.equal(value(inside.page, 'isolation'), undefined)
  assert.deepEqual(inside.merged, [{ image: '.mastergo/export/backdrop/glow.png', nodes: ['glow', 'plate', 'plate-line'] }])
  // 写成 Vue 模板后是一条任意属性，不带任何 absolute
  const vue = skeletonVue(inside.page, px => px + 'px')
  assert.match(vue, /\[background:url\(\/\.mastergo\/export\/backdrop\/glow\.png\)_15px_72px_\/_672px_312px_no-repeat,#FFF3E5\]/)
  assert.doesNotMatch(vue, /absolute/)
  // 合成图伸出了容器：不能写成背景（背景画不到盒子外面），留一张定位的图，三层变一层
  const outside = applyBackdrops(card(), new Map([['glow', shot('glow', false)]]))
  assert.deepEqual(outside.page.children.map(child => child.tag + ':' + (child.id ?? child.name)), ['img:装饰合成图', 'span:title'])
  assert.equal(value(outside.page, 'background'), '#FFF3E5'); assert.equal(value(outside.page, 'position'), 'relative')
  assert.equal(value(outside.page.children[0]!, 'z-index'), '-1')
  // 没拿到合成图的组保持原样
  const untouched = applyBackdrops(card(), new Map())
  assert.deepEqual(untouched.page.children.map(child => child.id), ['glow', 'plate', 'title']); assert.deepEqual(untouched.merged, [])
})

test('页面骨架直接写成页面文件：不覆盖已有文件，不写到项目外面', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'skeleton-page-')))
  try {
    await mkdir(join(root, 'docs/design'), { recursive: true })
    await writeFile(join(root, 'docs/design/layout-skeleton.vue'), '<!-- 页面骨架 -->\n<template>\n  <main data-design="1:1" class="flex flex-col"><span data-design="1:2">标题</span></main>\n</template>\n')
    const written = await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', '.\\app\\pages\\activity.vue', '圣诞活动', '1:1')
    assert.deepEqual(written, { path: 'app/pages/activity.vue', written: true })
    const page = await readFile(join(root, 'app/pages/activity.vue'), 'utf8')
    assert.match(page, /^<script setup lang="ts">\n\/\/ 圣诞活动：设计工作室按设计稿（节点 1:1）生成的页面结构/)
    assert.match(page, /<\/script>\n\n<template>\n {2}<main data-design="1:1" class="flex flex-col"><span data-design="1:2">标题<\/span><\/main>\n<\/template>\n$/)
    assert.doesNotMatch(page, /页面骨架 -->/)
    // 再写一次：文件已经在了，不覆盖
    await writeFile(join(root, 'app/pages/activity.vue'), '用户改过的页面')
    assert.deepEqual(await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', 'app/pages/activity.vue', '圣诞活动', '1:1'), { path: 'app/pages/activity.vue', written: false, reason: 'exists' })
    assert.equal(await readFile(join(root, 'app/pages/activity.vue'), 'utf8'), '用户改过的页面')
    // 项目外面、不是 .vue、依赖目录里：都不写
    for (const bad of ['../outside.vue', 'app/pages/activity.ts', 'node_modules/x/page.vue', '.mastergo/page.vue']) assert.equal((await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', bad, 'x', '1:1')).reason, 'invalid', bad)
    assert.equal((await writeSkeletonPage(root, 'docs/design/missing.vue', 'app/pages/other.vue', 'x', '1:1')).reason, 'no-skeleton')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('还原说明：页面已经写好时不再让模型把骨架抄成页面', () => {
  const brief = { layout: { skeleton: 'docs/design/layout-skeleton.vue', outline: [] }, slices: { path: 'docs/design/slices.md', pending: [], whole: 1, bitmap: 2, vector: 3 }, conventions: { framework: 'Nuxt 4', styles: 'Tailwind', components: '每个区块一个组件', unit: 'rpx（稿面 1px = 2rpx）' }, markdown: '' }
  const input = { request: '还原', rootId: '1:1', brief: brief as never, unit: { unit: 'rpx' }, imageInput: 'unsupported' as const, hasSkeleton: true, placed: { dir: 'public/design/1-1', base: '/design/1-1', files: 6, missing: [] } }
  const written = restorePrompt({ ...input, page: { path: 'app/pages/activity.vue', written: true }, backdrops: 3 })
  assert.match(written, /1\. 页面已经由工作室写好：app\/pages\/activity\.vue（照页面骨架 docs\/design\/layout-skeleton\.vue 原样生成）/)
  assert.match(written, /不要重写这份文件，也不要照着它另敲一份/)
  assert.match(written, /把对应的那段模板原样搬进组件，class 与 data-design 不动/)
  assert.doesNotMatch(written, /用复制命令把骨架整份拷成页面/)
  assert.match(written, /有 3 处垫在内容下面的装饰图层，工作室已经各合成了一张图/)
  // 背景图不再是 bg-[url(…)] 的写法，说明里也不再这样称呼
  assert.doesNotMatch(written, /bg-\[url/); assert.match(written, /骨架里图片的 src 与背景里的 url\(…\) 已经是能直接用的地址/)
  // 文件已存在：没有覆盖，交代两种情况怎么办
  const exists = restorePrompt({ ...input, page: { path: 'app/pages/activity.vue', written: false, reason: 'exists' } })
  assert.match(exists, /1\. app\/pages\/activity\.vue 已经存在，这次保留它、在它上面修改/); assert.match(exists, /带 overwrite=true，不要自己覆盖/)
  assert.doesNotMatch(exists, /装饰图层，工作室已经各合成/)
  // 没给页面路径（修改已有页面等）：照旧从骨架拷
  assert.match(restorePrompt(input), /1\. 起点是页面骨架 docs\/design\/layout-skeleton\.vue/)
})

test('比对：合成进背景的图层不要求标记；骨架里有、页面上没有的节点算失败', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'skeleton-check-')))
  try {
    await mkdir(join(root, 'docs/design'), { recursive: true })
    // 骨架里有卡片、标题与一个纯容器；光效图已经合成进卡片背景，骨架里没有它
    await writeFile(join(root, 'docs/design/layout-skeleton.vue'), '<template><div data-design="1:2"><span data-design="1:4">标题</span><div data-design="1:5"></div></div></template>')
    const spec = [
      { id: '1:2', name: '卡片', tag: 'div', width: 700, height: 200 },
      { id: '1:4', name: '标题', tag: 'span', text: '标题', parent: '1:2' },
      { id: '1:5', name: '按钮组', tag: 'div', parent: '1:2' },
      { id: '1:6', name: '光效', tag: 'img', bitmap: 'image', parent: '1:2' },
    ]
    const manifest = (backdrops?: object[]) => ({ schemaVersion: 1, generatedAt: '', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' }, root: { nodeId: '1:1', name: '页面', width: 750, height: 1000, html: '' }, selection: { rule: '', maxBlocks: 10 }, variables: { status: 'ok' }, pending: [],
      layoutPlan: { path: 'docs/design/layout-plan.md', preview: '', census: { flex: 1, stack: 0, row: 0, grid: 0, overlay: 0 }, skeleton: 'docs/design/layout-skeleton.vue', ...(backdrops ? { backdrops } : {}) },
      blocks: [{ nodeId: '1:2', name: '卡片', tag: 'div', depth: 1, index: 1, dir: '.mastergo/export/1-2', assets: [], status: 'ok', width: 700, height: 200, spec }] })
    const node = (extra: Partial<MeasuredNode> = {}): MeasuredNode => ({ rect: { x: 0, y: 0, width: 700, height: 200 }, styles: { position: 'static' }, ...extra })
    const measurer = (ids: string[]) => async (job: MeasureJob): Promise<MeasureResult> => ({ warnings: [], blocks: job.blocks.map(item => ({ nodeId: item.nodeId, nodes: Object.fromEntries(ids.map(id => [id, node(id === '1:4' ? { text: '标题' } : {})])) })) })
    const missing = (result: Awaited<ReturnType<typeof runCompare>>) => result.differences.filter(item => item.field === 'data-design').map(item => item.node)
    const merged = [{ image: '.mastergo/export/backdrop/1-6.png', nodes: ['1:6'] }]
    // 页面与骨架一致：光效已经在背景里，不报缺标记
    const complete = await runCompare({ root, manifest: manifest(merged) as never, url: 'http://localhost:3000/', measurer: measurer(['1:2', '1:4', '1:5']), round: 1, library: 'none' })
    assert.deepEqual(missing(complete), [])
    // 清单里没有记合成时，这张图缺标记照旧算失败
    const plain = await runCompare({ root, manifest: manifest() as never, url: 'http://localhost:3000/', measurer: measurer(['1:2', '1:4', '1:5']), round: 1, library: 'none' })
    assert.deepEqual(missing(plain), ['1:6'])
    // 改写时丢了骨架里的「按钮组」：点名，并告诉从哪里搬回来
    const dropped = await runCompare({ root, manifest: manifest(merged) as never, url: 'http://localhost:3000/', measurer: measurer(['1:2', '1:4']), round: 1, library: 'none' })
    assert.deepEqual(missing(dropped), ['1:5'])
    const lost = dropped.differences.find(item => item.field === 'data-design' && item.node === '1:5')!
    assert.equal(lost.level, 'fail'); assert.match(lost.actual, /从页面骨架 docs\/design\/layout-skeleton\.vue 里把它原样搬回来/)
    // 用组件库还原时页面不是从骨架来的：纯容器不在页面上不算失败
    const library = await runCompare({ root, manifest: manifest(merged) as never, url: 'http://localhost:3000/', measurer: measurer(['1:2', '1:4']), round: 1, library: 'reborn' })
    assert.ok(!missing(library).includes('1:5'))
  } finally { await rm(root, { recursive: true, force: true }) }
})
