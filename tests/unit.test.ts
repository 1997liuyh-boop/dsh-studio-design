import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareNarrow, runCompare, type MeasureJob, type MeasureResult, type MeasuredNode } from '../studios/design/src/compare.ts'
import { designPrompt, unitSection, workspaceInstructions } from '../studios/design/src/prompt.ts'
import type { Manifest } from '../studios/design/src/reader.ts'
import type { NodeSpec } from '../studios/design/src/spec.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'
import { projectConvertsRpx, requestedUnit, resolveUnit, rpxSetup, toUnit, unitIssues, unitQuestion, unitValue, withDesignWidth } from '../studios/design/src/unit.ts'

test('需求原文里的基础单位：只认指明单位的说法，数值里的 px 不算', () => {
  assert.equal(requestedUnit('实现这个页面，单位 rpx https://mastergo.com/file/1?layer_id=2:3'), 'rpx')
  assert.equal(requestedUnit('单位：px'), 'px')
  assert.equal(requestedUnit('基础单位用 rpx'), 'rpx')
  assert.equal(requestedUnit('这是移动端稿，使用 rpx'), 'rpx')
  assert.equal(requestedUnit('按 px 实现'), 'px')
  assert.equal(requestedUnit('rpx 单位'), 'rpx')
  assert.equal(requestedUnit('unit: RPX'), 'rpx')
  // 数值与尺寸描述不是单位选择
  assert.equal(requestedUnit('按钮间距改成 24px，容差 2px'), undefined)
  assert.equal(requestedUnit('实现 https://mastergo.com/file/1?layer_id=2:3'), undefined)
  assert.equal(requestedUnit('把 20rpx 的圆角改大一点'), undefined)
  // 两种都提到：不猜，交给提问
  assert.equal(requestedUnit('单位 rpx，弹窗部分使用 px'), undefined)
  assert.equal(unitValue(' RPX '), 'rpx'); assert.equal(unitValue(''), undefined)
  assert.throws(() => unitValue('rem'), /只能是 rpx 或 px/)
})

test('没带单位先问：工具参数只有在工作室刚问过之后才算用户的回答', () => {
  // 需求里写了：直接用，不问
  assert.deepEqual(resolveUnit({ request: '单位 rpx', asked: false }), { unit: 'rpx', source: 'request' })
  // 没写、也没问过：即使模型自己填了 unit 也不接受
  assert.equal(resolveUnit({ request: '实现这个页面', explicit: 'rpx', asked: false }), undefined)
  assert.equal(resolveUnit({ request: '实现这个页面', asked: false }), undefined)
  // 问过之后带回来的参数才算
  assert.deepEqual(resolveUnit({ request: '实现这个页面', explicit: 'px', asked: true }), { unit: 'px', source: 'answer' })
  // 问过但仍没给：继续问
  assert.equal(resolveUnit({ request: '实现这个页面', asked: true }), undefined)
  const question = unitQuestion('px')
  assert.equal(question.question, '本次设计稿使用哪种基础单位？')
  assert.deepEqual(question.options.map(option => option.value), ['px', 'rpx'], '上次用的排第一，但两个选项都在')
  assert.deepEqual(unitQuestion().options.map(option => option.value), ['rpx', 'px'])
  assert.match(question.instructions, /不要自己替用户选/); assert.match(question.instructions, /不要读取 MasterGo/)
  assert.match(workspaceInstructions, /needs=wireframe/)
})

test('换算：750 稿 1px = 1rpx，375 稿 1px = 2rpx；px 原样', () => {
  const mobile = withDesignWidth({ unit: 'rpx', source: 'request' }, 750)
  assert.equal(mobile.factor, 1); assert.equal(toUnit(343, mobile), '343rpx')
  const half = withDesignWidth({ unit: 'rpx', source: 'answer' }, 375)
  assert.equal(half.factor, 2); assert.equal(toUnit(14, half), '28rpx')
  assert.equal(toUnit(343, withDesignWidth({ unit: 'px', source: 'request' }, 1920)), '343px')
  assert.equal(withDesignWidth({ unit: 'rpx', source: 'request' }, undefined).factor, undefined)
  assert.equal(projectConvertsRpx({ 'nuxt.config.ts': "postcss: { plugins: { './postcss/rpx.mjs': {} } }" }, {}), true)
  assert.equal(projectConvertsRpx({ 'nuxt.config.ts': 'export default defineNuxtConfig({})', 'README.md': 'rpx' }, {}), false)
  assert.equal(projectConvertsRpx({}, { 'postcss-rpx-transform': '1.0.0' }), true)
  const setup = rpxSetup()
  assert.match(setup.code, /calc\(' \+ n \+ ' \* var\(--rpx\)\)/); assert.match(setup.register, /min\(100vw, 750px\) \/ 750/)
})

test('提示词【尺寸单位】：rpx 给出换算、图片与文字容器的写法，未接入转换时要求先接入；px 不做整页缩放', () => {
  const ready = unitSection(withDesignWidth({ unit: 'rpx', source: 'request', projectReady: true }, 750), true).join('\n')
  assert.match(ready, /基础单位是 rpx（用户在需求里指定）/); assert.match(ready, /343px → 343rpx/); assert.match(ready, /text-\[length:28rpx\]/)
  assert.match(ready, /不能只写 width \/ height 属性/); assert.match(ready, /自己写 font-size 与 line-height/); assert.match(ready, /已经有 rpx 的转换配置/)
  assert.doesNotMatch(ready, /RebornImage/, '不使用组件库时不提 Reborn')
  const fresh = unitSection(withDesignWidth({ unit: 'rpx', source: 'answer', projectReady: false }, 375), false).join('\n')
  assert.match(fresh, /用户回答工作室提问时选定/); assert.match(fresh, /换算系数 2/); assert.match(fresh, /unit\.setup/); assert.match(fresh, /RebornImage/)
  assert.match(unitSection({ unit: 'px', source: 'request' }, true).join('\n'), /不做整页缩放/)
  assert.deepEqual(unitSection(undefined, true), [])
  const project: Project = { root: '/p', name: 'p', framework: 'Nuxt', platform: 'web', packageManager: 'pnpm', dependencies: {}, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/p', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  const prompt = designPrompt(project, workspace, '实现页面，单位 rpx', 'generate', undefined, [], 'unknown', { path: 'docs/design/mastergo-manifest.json' }, undefined, undefined, { library: 'none', unit: withDesignWidth({ unit: 'rpx', source: 'request', projectReady: false }, 750) })
  assert.match(prompt, /【尺寸单位】本次任务的基础单位是 rpx/)
  assert.doesNotMatch(prompt, /由页面外层统一缩放/, '旧的「外层统一缩放」说法已经换成指向【尺寸单位】')
})

test('check：rpx 任务里的固定像素、只有宽高属性的图片、根字号缩放都算问题', () => {
  const page = `<script setup lang="ts">
useHead({ htmlAttrs: { style: 'font-size: min(13.3334vw, 100px); background-color: #EF4629' } })
</script>
<template>
  <main class="min-h-screen w-[750px]">
    <img src="/a.svg" alt="" width="118" height="130" />
    <img src="/b.svg" alt="" width="81" height="81" />
    <img class="w-[118rpx] h-[130rpx]" src="/c.svg" alt="" width="118" height="130" />
    <span class="text-[length:28rpx] border border-[1px] left-[0px]">文字</span>
  </main>
</template>
<style scoped>
.title { width: 7.5rem; height: 42.16rem; left: 0.44rem; top: 12.22rem; padding: 24px 12px; }
</style>`
  const issues = unitIssues('app/pages/christmas.vue', page, { unit: 'rpx' })
  assert.equal(issues.length, 4)
  assert.match(issues[0]!, /写了 3 处固定像素（750px、24px、12px）/, '0 与 1px 的细线不算')
  assert.match(issues[1]!, /4 处用 rem \/ vw 写尺寸/)
  assert.match(issues[2]!, /用根字号/)
  assert.match(issues[3]!, /2 张图片只写了 width \/ height 属性/)
  // 干净的 rpx 写法与 px 任务都不报
  assert.deepEqual(unitIssues('a.vue', '<template><img class="w-[10rpx] h-[10rpx]" width="10" height="10" src="/a.svg" alt="" /><p class="text-[length:28rpx] leading-[40rpx] border-[1px]">字</p></template>', { unit: 'rpx' }), [])
  assert.deepEqual(unitIssues('app/pages/christmas.vue', page, { unit: 'px' }), [])
})

const node = (x: number, y: number, width: number, height: number): MeasuredNode => ({ rect: { x, y, width, height } })

test('小屏复测：没有等比缩小的节点报 narrow-size，尺寸对而位置不对报 narrow-position，文字节点只提示', () => {
  const spec = (id: string, extra: Partial<NodeSpec> = {}): [string, { block: string; spec: NodeSpec }] => [id, { block: '1:1', spec: { id, tag: 'div', ...extra } }]
  const base = new Map<string, MeasuredNode>([['0:1', node(0, 0, 750, 4216)], ['1:1', node(44, 1441, 662, 652)], ['1:2', node(585, 1479, 118, 130)], ['1:3', node(100, 200, 300, 40)], ['1:4', node(20, 3000, 200, 50)], ['1:5', node(60, 60, 88, 31)]])
  const narrow = {
    '0:1': node(0, 0, 375, 2108), '1:1': node(22, 720.5, 331, 326),
    // 图片只写了 width / height 属性：完全没缩
    '1:2': node(292.5, 739.5, 118, 130),
    // 尺寸缩了，位置没跟着缩
    '1:3': node(100, 200, 150, 20),
    '1:4': node(10, 1500, 100, 25),
    // 文字：字宽受字体影响，只提示
    '1:5': node(30, 30, 60, 22),
  }
  const outcome = compareNarrow(base, narrow, { baseWidth: 750, narrowWidth: 375, rootId: '0:1', specs: new Map([spec('1:1'), spec('1:2', { tag: 'img' }), spec('1:3'), spec('1:4'), spec('1:5', { tag: 'span', text: '剩余次数' })]) })
  assert.equal(outcome.compared, 5); assert.equal(outcome.failures, 2)
  const size = outcome.differences.find(item => item.node === '1:2')!
  assert.equal(size.field, 'narrow-size'); assert.equal(size.level, 'fail'); assert.match(size.actual, /完全没有缩小/); assert.match(size.expected, /应为 59px×65px/)
  const position = outcome.differences.find(item => item.node === '1:3')!
  assert.equal(position.field, 'narrow-position'); assert.match(position.expected, /left 50px、top 100px/)
  assert.equal(outcome.differences.find(item => item.node === '1:5')!.level, 'hint')
  assert.equal(outcome.differences.some(item => item.node === '1:1' || item.node === '1:4'), false, '等比缩小的节点不报')
})

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-unit-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('完整审计：rpx 任务多测一轮 375 宽；页面没缩放、横向溢出算问题；文字被隐藏或裁掉算失败', async t => {
  const root = await temporaryRoot(t)
  const manifest = {
    schemaVersion: 1, generatedAt: new Date().toISOString(), source: { fileId: '1', pageId: '1:0', nodeId: '0:1' },
    root: { nodeId: '0:1', name: '主会场', width: 750, height: 1000, html: '.mastergo/export/00-root/root.html' }, selection: { rule: 'leaf-or-small-subtree', maxBlocks: 120 },
    blocks: [{ nodeId: '1:1', name: '容器 19', tag: 'div', depth: 1, descendants: 2, instances: 0, index: 1, dir: '.mastergo/export/01', assets: [], status: 'ok', durationMs: 1, width: 112, height: 96,
      spec: [{ id: '1:1', tag: 'div', width: 112, height: 96 }, { id: '1:2', tag: 'span', text: '剩余次数', fontSize: 22, parent: '1:1' }, { id: '1:3', tag: 'span', text: '开启1次', fontSize: 36, parent: '1:1' }] }],
    variables: { status: 'skipped' }, pending: [], timing: { startedAt: '', finishedAt: '', calls: 0 }, signals: [],
  } as unknown as Manifest
  const jobs: MeasureJob[] = []
  const text = (rect: MeasuredNode['rect'], fontSize: string, extra: Partial<MeasuredNode>): MeasuredNode => ({ rect, styles: { fontSize }, ...extra })
  const measurer = async (job: MeasureJob): Promise<MeasureResult> => {
    jobs.push(job)
    const nodes = { '1:1': node(15, 100, 112, 96), '1:2': text({ x: 27, y: 160, width: 88, height: 62 }, '22px', { text: '剩余次数', visibleRatio: 0.5 }), '1:3': text({ x: 0, y: 0, width: 0, height: 0 }, '36px', { text: '开启1次', hidden: true, visibleRatio: 0 }) }
    return { warnings: [], blocks: [{ nodeId: '1:1', nodes }], ...(job.narrow ? { narrow: { width: job.narrow.width, documentWidth: 750, nodes: { '0:1': node(0, 0, 750, 1000), ...nodes } } } : {}) }
  }
  const result = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 1, unit: { unit: 'rpx', source: 'request', designWidth: 750, factor: 1 } })
  assert.deepEqual(jobs[0]!.narrow, { width: 375, ids: ['0:1', '1:1', '1:2', '1:3'] })
  assert.ok(result.issues.some(issue => /375 宽的视口下页面内容宽 750px，出现横向滚动/.test(issue)))
  assert.equal(result.summary.narrow?.width, 375); assert.ok(result.summary.narrow!.failures >= 1)
  const fields = result.differences.map(item => item.node + ' ' + item.field)
  assert.ok(fields.includes('1:3 text-hidden'), '「开启1次」被隐藏')
  assert.ok(fields.includes('1:2 text-clipped'), '「剩余次数」被裁掉一半')
  assert.ok(fields.includes('1:1 narrow-size'), '容器在 375 宽下没有缩小')
  assert.match(result.differences.find(item => item.field === 'text-clipped')!.actual, /只露出 50%/)
  // px 任务不做小屏复测
  jobs.length = 0
  const desktop = await runCompare({ root, manifest, url: 'http://localhost:3000/', measurer, round: 1, unit: { unit: 'px', source: 'request' } })
  assert.equal(jobs[0]!.narrow, undefined); assert.equal(desktop.summary.narrow, undefined)
})
