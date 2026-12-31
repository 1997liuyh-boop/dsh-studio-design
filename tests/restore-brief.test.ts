// 五步流程：还原方案（布局 + 切图 + 写法与单位，一次确认）、切图清单、还原说明、过程日志
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { restoreBrief, sliceList, sliceMarkdown, SLICES_PATH } from '../studios/design/src/brief.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import { JOURNAL_PATH, appendJournal, describeOutcome } from '../studios/design/src/journal.ts'
import { workspaceInstructions } from '../studios/design/src/prompt.ts'
import type { Manifest } from '../studios/design/src/reader.ts'

/** 一份最小的预读清单：一张蒙版整图导出成功、一张没导出来，两张位图、一个图标，另有一张被整图盖住的碎片。 */
const manifest = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, generatedAt: '2026-12-03T00:00:00.000Z', source: { fileId: 'f', pageId: 'p', nodeId: '1:1' },
  root: { nodeId: '1:1', name: '圣诞活动', width: 375, height: 4091, html: '.mastergo/export/root.html' },
  blocks: [
    { nodeId: '1:2', name: '主视觉', status: 'ok', assets: [
      { path: '.mastergo/export/b1/hero.png', kind: 'image', width: 750, height: 900, usedBy: '1:20' },
      { path: '.mastergo/export/b1/piece.png', kind: 'image', width: 80, height: 80, usedBy: '1:31' },
      { path: '.mastergo/export/b1/gift.svg', kind: 'icon', width: 44, height: 44, usedBy: '1:22' },
      { path: '.mastergo/export/b1/gift.svg', kind: 'icon', width: 44, height: 44, usedBy: '1:22' },
      { path: '.mastergo/export/b1/data.json', kind: 'data', usedBy: '1:23' },
    ] },
    { nodeId: '1:3', name: '优惠券', status: 'ok', assets: [{ path: '.mastergo/export/b2/coupon.png', kind: 'image', width: 300, height: 160, usedBy: '1:40' }] },
  ],
  pending: [],
  wholeImages: [
    { nodeId: '1:30', name: '标题', reason: 'recommended', status: 'ok', image: '.mastergo/export/whole/1-30.png', width: 320, height: 96, covers: ['.mastergo/export/b1/piece.png'] },
    { nodeId: '1:50', name: '雪花蒙版', reason: 'recommended', status: 'failed', note: '导出超时' },
  ],
  anomalies: [{ kind: 'custom-font', nodeId: '1:1', name: 'Mochiy Pop One' }, { kind: 'custom-font', nodeId: '1:9', name: '别的节点的字体不算' }],
  aliases: { '1:40': { alias: '满减券' } },
  layoutPlan: {
    path: 'docs/design/layout-plan.md', preview: 'docs/design/layout-plan.html', census: { flex: 12, stack: 3, row: 4, grid: 1, overlay: 2 },
    skeleton: 'docs/design/layout-skeleton.vue', skeletonPreview: 'docs/design/layout-skeleton.html', skeletonCensus: { elements: 207, absolute: 41, fixedWidth: 30, fixedHeight: 12, text: 60 },
    outline: ['- 页面「圣诞活动」375×4091：纵向文档流，内边距 0 16', '  - 〔流式 1〕主视觉 375×640：舞台，底部控件贴底', '  - 〔流式 2〕优惠券：grid 2 列，间距 12'],
    unit: { unit: 'rpx', factor: 2, proposed: true },
  },
  slices: { path: SLICES_PATH, total: 4, pending: 1 },
  ...extra,
}) as unknown as Manifest

const project = { framework: 'Nuxt', dependencies: { nuxt: '^4.0.0', '@nuxtjs/tailwindcss': '^6.0.0' } }

test('切图清单：一个节点一行，整图盖住的碎片不再单列，没导出的整图进「还缺的图」', () => {
  const list = sliceList(manifest())
  assert.deepEqual(list.rows.map(row => [row.nodeId, row.kind]), [['1:30', 'whole'], ['1:20', 'bitmap'], ['1:22', 'vector'], ['1:40', 'bitmap']])
  assert.equal(list.rows.find(row => row.nodeId === '1:40')?.name, '满减券', '图层名是自动生成的，用别名')
  assert.equal(list.rows[0].size, '320×96')
  assert.deepEqual(list.pending, [{ nodeId: '1:50', name: '雪花蒙版', reason: '导出超时' }])
  assert.deepEqual(list.fonts, ['Mochiy Pop One'])
  const text = sliceMarkdown(list)
  assert.match(text, /\| 1:30 \| 标题 \| 节点整图 \| 320×96 \| `\.mastergo\/export\/whole\/1-30\.png` \|/)
  assert.match(text, /## 还缺的图/); assert.match(text, /雪花蒙版（1:50）：导出超时/)
  assert.doesNotMatch(text, /piece\.png/); assert.doesNotMatch(text, /data\.json/)
})

test('还原方案：布局、切图、写法与单位合成一页，单位是建议时请用户确认', () => {
  const brief = restoreBrief({ manifest: manifest(), project, unit: { unit: 'rpx', factor: 2, designWidth: 375, proposed: true }, plain: true, rules: 'docs/design-rules.md' })
  const text = brief.markdown
  for (const heading of ['## 还原方案（请确认）', '### 一、布局', '### 二、切图', '### 三、框架与写法']) assert.ok(text.includes(heading), heading)
  assert.ok(text.indexOf('### 一、布局') < text.indexOf('### 二、切图') && text.indexOf('### 二、切图') < text.indexOf('### 三、框架与写法'))
  assert.match(text, /〔流式 2〕优惠券：grid 2 列/)
  assert.match(text, /共 207 个元素，其中 41 个定位/)
  assert.match(text, /直接用图的节点共 4 个：节点整图 1、位图 2、图形 1/)
  assert.match(text, /还缺 1 张：雪花蒙版（1:50）/)
  assert.match(text, /设计稿之外另有切图（摆在画板外面的，或单独发的文件）时，一行一条告诉我它对应稿面的哪个节点/, '公司习惯把切图放在设计稿外面：让用户按固定写法告诉我们哪张对应哪个节点')
  assert.match(text, /`切图 <稿面节点名或节点 ID>：<来源>`/)
  assert.match(text, /单位：rpx（移动端稿.*设计稿宽 375px，稿面 1px = 2rpx）——这是按设计稿宽度给的建议，请确认或改成 px/)
  assert.match(text, /样式写 Tailwind 类/); assert.match(text, /遵守 `docs\/design-rules\.md`/)
  assert.match(text, /回复「确认」/)
  assert.equal(brief.conventions.unitProposed, true)
  assert.match(brief.conventions.components, /2 个一级区块各拆一个组件/)
  assert.deepEqual([brief.slices.whole, brief.slices.bitmap, brief.slices.vector], [1, 2, 1])
  assert.equal(brief.layout.skeleton, 'docs/design/layout-skeleton.vue')
})

test('还原方案：用户已经给了单位时不再请他确认单位；没有 Tailwind 的项目写 scoped 样式', () => {
  const brief = restoreBrief({ manifest: manifest(), project: { framework: 'Vue', dependencies: { vue: '^3.5.0' } }, unit: { unit: 'px', proposed: false }, plain: true })
  assert.match(brief.markdown, /单位：px（按稿面像素原样写，不做整页缩放）/)
  assert.doesNotMatch(brief.markdown, /这是按设计稿宽度给的建议/)
  assert.match(brief.conventions.styles, /<style scoped>/)
  assert.doesNotMatch(brief.markdown, /项目规则/)
})

test('还原方案：没读到整份设计数据时明说没有布局方案', () => {
  const brief = restoreBrief({ manifest: manifest({ layoutPlan: undefined }), project, unit: { unit: 'px', proposed: true }, plain: true })
  assert.match(brief.markdown, /没有布局方案与页面骨架/)
  assert.deepEqual(brief.layout.outline, [])
  assert.equal(brief.layout.skeleton, undefined)
})

test('还原说明：只有一页，骨架是唯一的结构来源，不再点名规格表与导出 HTML 当实现依据', () => {
  const brief = restoreBrief({ manifest: manifest(), project, unit: { unit: 'rpx', factor: 2, designWidth: 375, proposed: false }, plain: true })
  const text = restorePrompt({ request: '还原 https://mastergo.com/file/1?layer_id=1:1', rootId: '1:1', brief, unit: { unit: 'rpx', factor: 2, designWidth: 375, projectReady: false }, adjustments: '标题用文字不用整图', imageInput: 'unsupported', hasSkeleton: true })
  assert.ok(text.length < 4500, '还原说明应当只有一页，实际 ' + text.length + ' 字')
  assert.match(text, /【第四步 · 还原】/); assert.match(text, /【第五步 · 比对】/); assert.match(text, /【交付】/)
  assert.match(text, /起点是页面骨架 docs\/design\/layout-skeleton\.vue/)
  assert.match(text, /不要去读或转写 \.mastergo\/export 下的导出 HTML/)
  assert.match(text, /flex \/ grid \/ 文档流的地方不要改成 absolute/)
  assert.match(text, /没写宽度、高度的元素不要补/)
  assert.match(text, /切图只用 docs\/design\/slices\.md 里列的文件/)
  assert.match(text, /【用户确认时的调整】标题用文字不用整图/)
  assert.match(text, /还没有 rpx 的转换配置/)
  assert.match(text, /design_review\(stage=note/); assert.match(text, /docs\/design\/journal\.md/)
  assert.match(text, /你看不了图/)
  assert.match(text, /history\.restored/)
  // 能看图的模型：看并排对照图
  assert.match(restorePrompt({ request: 'x', rootId: '1:1', brief, unit: { unit: 'rpx' }, imageInput: 'supported', hasSkeleton: true }), /page\.sideImage/); for (const expected of [/【交付】每次还原完都要给用户一张对比效果图/, /docs\/design\/compare\/page-side\.png/, /没有拿到对比图不算完成/]) assert.match(text, expected) // 交付：每次还原完都要把对比效果图给用户
  // 没有骨架：退回规格表，但仍然不许转写导出 HTML
  const bare = restorePrompt({ request: 'x', rootId: '1:1', brief: restoreBrief({ manifest: manifest({ layoutPlan: undefined }), project, unit: { unit: 'px', proposed: false }, plain: true }), unit: { unit: 'px' }, imageInput: 'unknown', hasSkeleton: false })
  assert.match(bare, /这次没有页面骨架/); assert.match(bare, /不要把 \.mastergo\/export 下的导出 HTML 转写成页面/)
})

test('调用指引：先评估布局、用户通过白膜后带 confirm 再调用，报错用 note 记', () => {
  assert.match(workspaceInstructions, /needs=wireframe/)
  assert.match(workspaceInstructions, /confirm=true/)
  assert.match(workspaceInstructions, /adjustments/)
  assert.match(workspaceInstructions, /stage=note/)
  assert.doesNotMatch(workspaceInstructions, /needs=unit/)
})

test('过程日志：按时间追加，报错与补记有各自的标记，内容压成一行', async t => {
  const root = await mkdtemp(join(tmpdir(), 'design-journal-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const at = new Date(2026, 11, 3, 9, 5, 7)
  await appendJournal(root, 'step', '第一至三步 · 还原方案已给出，等用户确认', '节点 1:1', at)
  await appendJournal(root, 'error', '第五步 · 比对 失败', '预览地址不可达\n  at connect', at)
  await appendJournal(root, 'note', 'pnpm build 报错', 'x'.repeat(2000), at)
  const text = await readFile(join(root, JOURNAL_PATH), 'utf8')
  assert.match(text, /^# 还原过程日志/)
  const lines = text.split('\n').filter(line => line.startsWith('- '))
  assert.equal(lines.length, 3)
  assert.match(lines[0], /^- `2026-12-03 09:05:07` ▸ \*\*第一至三步 · 还原方案已给出，等用户确认\*\*：节点 1:1$/)
  assert.match(lines[1], /❌ 报错 \*\*第五步 · 比对 失败\*\*：预览地址不可达 at connect$/)
  assert.match(lines[2], /📝 补记 \*\*pnpm build 报错\*\*/); assert.ok(lines[2].length < 1100, '过长的内容要截断')
  // 写不进去不抛错
  await appendJournal(join(root, 'docs/design/journal.md', 'nested'), 'step', '写不进去也不影响主流程')
})

test('过程日志：比对与检查的结果压成一句话', () => {
  const compared = describeOutcome('compare', { ready: false, round: 3, summary: { failures: 14, pageSimilarity: 0.871, blocking: [{ field: 'layout-mode', count: 2 }] }, history: { restored: { round: 2, files: ['a.vue', 'b.vue'] } } })
  assert.match(compared, /未通过/); assert.match(compared, /第 3 轮，失败 14 条，整页相似度 0\.871/); assert.match(compared, /layout-mode×2/); assert.match(compared, /已把 2 个文件恢复到第 2 轮/)
  const checked = describeOutcome('check', { ready: true, issues: [], fidelity: { status: 'compared', verdict: 'restored', pageSimilarity: 0.93, failures: 2 } })
  assert.match(checked, /通过；自动比对：已还原，整页相似度 0\.93，差异 2 处/)
  assert.match(describeOutcome('check', { ready: false, issues: ['组件 A 用了 div 充当按钮'], fidelity: { status: 'skipped', reason: '预览起不来' } }), /1 个问题，如：组件 A.*自动比对没做成：预览起不来/)
  assert.equal(describeOutcome('plan', {}), 'plan')
})
