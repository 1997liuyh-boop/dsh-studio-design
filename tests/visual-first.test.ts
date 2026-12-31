import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodePng, encodePng, runCompare, type Image } from '../studios/design/src/compare.ts'
import { MagicCanvas, type MagicSource } from '../studios/design/src/magicCanvas.ts'
import { preRead, reusableManifest } from '../studios/design/src/reader.ts'
import { summarizeFidelity } from '../studios/design/src/review.ts'
import { analyzeImage, draftFiles, reconcileDraft } from '../studios/design/src/visualDraft.ts'
import { buildSkeleton, skeletonVue } from '../studios/design/src/layoutSkeleton.ts'
import type { DesignTreeNode } from '../studios/design/src/designDsl.ts'

const target = { fileId: '3', pageId: '4', nodeId: '1:1' }
const signal = new AbortController().signal
async function project(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'visual-first-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

function reference(): Image {
  const data = Buffer.alloc(320 * 96 * 4, 255)
  for (let y = 16; y < 80; y++) for (const start of [16, 168]) {
    for (let x = start; x < start + 136; x++) data.set([32, 96, 192], (y * 320 + x) * 4)
  }
  return { width: 320, height: 96, data }
}

test('白模与配色独立于 DSL，实测等宽卡片可纠正错误排布，文本保留流式布局', () => {
  const draft = analyzeImage(reference())
  const files = draftFiles(draft)
  assert.equal(draft.bands[0]?.tiles.length, 2)
  assert.doesNotMatch(files.white, /#2060C0/)
  assert.match(files.style, /#2060C0/)
  assert.match(files.framework, /gap-\[16px\]/)
  const root: DesignTreeNode = {
    id: '1:1', kind: 'frame', name: '卡片行', box: { x: 0, y: 0, width: 320, height: 96 },
    flex: { flexDirection: 'column', gap: '42px', padding: '16px', mainSizing: 'fixed', crossSizing: 'fixed' },
    children: [16, 168].map((x, i) => ({
      id: 'card' + i, kind: 'frame', name: '卡片', fill: '#BBBBBB', box: { x, y: 16, width: 136, height: 64 },
      flex: { flexDirection: 'column', crossSizing: 'fixed', padding: '20px' },
      children: [{ id: 'text' + i, name: '内容', kind: 'text', text: '内容', box: { x: x + 20, y: 36, width: 96, height: 24 } }],
    })),
  }
  const result = reconcileDraft(draft, root)
  assert.equal(result.matched, 2)
  assert.equal(root.flex?.flexDirection, 'row')
  assert.equal(root.flex?.gap, '16px')
  assert.match(result.decisions.join(' '), /底色声明 #BBBBBB，首图主色 #2060C0/)
  const page = buildSkeleton(root, { assets: new Map(), whole: new Map(), flexibleRows: new Set(result.flexibleRows) })
  const vue = skeletonVue(page, n => n + 'px')
  assert.match(vue, /max-w-\[320px\]/)
  assert.match(vue, /flex-1/)
  assert.doesNotMatch(vue, /absolute|w-\[136px\]|h-\[96px\]/)
  root.flex!.gap = '27px'
  root.children![0]!.box.x += 20
  reconcileDraft(draft, root)
  assert.equal(root.flex!.gap, '27px', '有一项边界不可信就不覆盖声明')
})

test('按画面坐标校正逆序的单列，保留图层顺序，重复校正结果稳定', () => {
  const data = Buffer.alloc(180 * 240 * 4, 255)
  const children: DesignTreeNode[] = [12, 88, 164].map((y, i) => {
    for (let j = y; j < y + 64; j++) for (let x = 20; x < 160; x++) data.set([0, 0, 0], (j * 180 + x) * 4)
    return { id: String(i), name: '项目', kind: 'frame', box: { x: 20, y, width: 140, height: 64 } }
  })
  const draft = analyzeImage({ width: 180, height: 240, data })
  const node: DesignTreeNode = {
    id: 'list', name: '列表', kind: 'frame', box: { x: 0, y: 0, width: 180, height: 240 }, children: children.reverse(),
    flex: { flexDirection: 'row', flexWrap: 'nowrap', mainSizing: 'fixed', crossSizing: 'fixed', padding: '6px' },
  }
  reconcileDraft(draft, node)
  assert.deepEqual(node.children!.map(item => item.id), ['2', '1', '0'])
  assert.equal(node.flex?.flexDirection, 'column')
  assert.equal(node.flex?.gap, '12px')
  assert.equal(node.flex?.padding, '12px 20px 12px 20px')
  assert.deepEqual(reconcileDraft(draft, node).decisions, [])
})

test('居中对齐和末尾未排满的空白不能直接改成内边距', () => {
  const draft = analyzeImage(reference())
  for (const [justifyContent, alignItems, padding] of [
    ['center', 'center', '0px'],
    ['flex-start', 'center', '0px 16px'],
    ['flex-start', 'flex-start', '16px 4px 8px 16px'],
  ]) {
    const root: DesignTreeNode = {
      id: 'page', name: '容器', kind: 'frame', box: { x: 0, y: 0, width: 320, height: 96 },
      flex: { flexDirection: 'row', justifyContent, alignItems, padding, gap: '16px', mainSizing: 'fixed', crossSizing: 'fixed' },
      children: [16, 168].map((x, i) => ({
        id: String(i), name: '卡片', kind: 'frame', box: { x, y: 16, width: 136, height: 64 },
      })),
    }
    const result = reconcileDraft(draft, root)
    assert.equal(result.matched, 2)
    assert.equal(root.flex?.padding, padding)
    assert.deepEqual(result.decisions, [])
  }
})

test('近似匹配只提供线索，换行、分散对齐和尺寸不一致的截图不能改写排版', () => {
  const draft = analyzeImage(reference())
  for (const variant of ['rounding', 'wrap', 'distributed', 'size', 'overflow']) {
    const flex = {
      flexDirection: 'column', gap: '30px', mainSizing: 'fixed', crossSizing: 'fixed',
      flexWrap: variant === 'wrap' ? 'wrap' : '', justifyContent: variant === 'distributed' ? 'space-between' : '',
    }
    const parent: DesignTreeNode = {
      id: 'group', name: '组', kind: 'frame', box: { x: 0, y: 0, width: variant === 'overflow' ? 280 : 320, height: 96 }, flex: { ...flex },
      children: [16, 168].map((x, i) => ({
        id: String(i), name: '卡片', kind: 'frame', box: { x, y: 16, width: variant === 'rounding' && i ? 135 : 136, height: 64 },
      })),
    }
    const result = reconcileDraft(draft, { id: 'page', name: '页面', kind: 'frame', box: { x: 0, y: 0, width: variant === 'size' ? 321 : 320, height: 96 }, children: [parent] })
    assert.deepEqual(parent.flex, flex, variant)
    assert.deepEqual(result.flexibleRows, [], variant)
  }
})

test('Magic 渲染和三份草稿先于 DSL 与矢量请求，缺图时停止，草稿丢失后不可复用', async t => {
  const root = await project(t)
  const calls: string[] = []
  const source: MagicSource = {
    render: async () => { calls.push('render'); return encodePng(reference()) },
    dsl: async () => {
      calls.push('dsl')
      for (const file of ['white.html', 'style.html', 'framework.vue', 'visual.json']) {
        assert.ok((await readFile(join(root, '.mastergo/export/00-root-1-1', file))).length)
      }
      return { styles: {}, nodes: [{ id: '1:1', type: 'FRAME', name: '页面', layoutStyle: { width: 320, height: 96 }, children: [
        { id: '1:2', type: 'FRAME', name: '面板', layoutStyle: { relativeX: 16, relativeY: 16, width: 136, height: 64 } },
      ] }] }
    },
    vectors: async () => { calls.push('vectors'); return { svgs: new Map(), props: new Map(), sections: 0, unresolved: 0 } },
    image: async () => Buffer.alloc(0),
  }
  const canvas = new MagicCanvas(source)
  const input = { root, target, visualFirst: true, readVariables: false, dsl: () => canvas.dsl(), magic: () => canvas.summary() }
  const result = await preRead({ execute: canvas.execute, signal }, input)
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(calls.slice(0, 3), ['render', 'dsl', 'vectors'])
  assert.ok(result.manifest.visualPlan)
  assert.ok(await reusableManifest(root, '1:1', '', target, [], 'magic'))
  await rm(join(root, result.manifest.visualPlan.white))
  assert.equal(await reusableManifest(root, '1:1', '', target, [], 'magic'), null)
  calls.length = 0
  const broken = new MagicCanvas({ ...source, render: async () => Buffer.from('invalid') })
  const failure = await preRead({ execute: broken.execute, signal }, input)
  assert.ok(!failure.ok && failure.phase === 'reference')
  assert.deepEqual(calls, [])
})

test('整页参考图逐像素验收能发现相似度为 1 的单通道偏差、缺行和缩放', async t => {
  const root = await project(t)
  const canvas = new MagicCanvas({
    render: async () => encodePng(reference()),
    dsl: async () => ({ styles: {}, nodes: [{ id: '1:1', type: 'FRAME', name: '页面', layoutStyle: { width: 320, height: 96 }, children: [
      { id: '1:2', type: 'FRAME', name: '面板', layoutStyle: { relativeX: 16, relativeY: 16, width: 136, height: 64 } },
    ] }] }),
    vectors: async () => ({ svgs: new Map(), props: new Map(), sections: 0, unresolved: 0 }),
    image: async () => Buffer.alloc(0),
  })
  const read = await preRead({ execute: canvas.execute, signal }, { root, target, visualFirst: true, readVariables: false })
  assert.ok(read.ok)
  const manifest = read.manifest
  const actual = reference()
  const compare = () => runCompare({ root, manifest, round: 1, url: 'http://localhost:3000', measurer: async () => ({
    blocks: manifest.blocks.map(block => ({ nodeId: block.nodeId, nodes: { [block.nodeId]: { rect: { x: 16, y: 16, width: 136, height: 64 } } } })),
    warnings: [], pageShot: { image: encodePng(actual), root: { x: 0, y: 0, width: actual.width, height: actual.height } },
  }) })
  const clean = await compare()
  assert.equal(clean.page?.exact?.mismatched, 0)
  const success = summarizeFidelity(clean)
  assert.ok(success.status === 'compared' && success.verdict === 'restored', JSON.stringify(clean))
  actual.data[4]--
  const changed = await compare()
  assert.equal(changed.page?.similarity, 1)
  assert.equal(changed.page?.exact?.mismatched, 1)
  assert.deepEqual(changed.page?.exact?.bounds, { x: 1, y: 0, width: 1, height: 1 })
  assert.equal(changed.ready, false)
  const diff = decodePng(await readFile(join(root, changed.page!.diffImage!)))
  assert.deepEqual([...diff.data.subarray(4, 8)], [230, 40, 40, 255])
  actual.data[4]++
  actual.height--
  assert.equal((await compare()).ready, false)
  actual.height++
  manifest.root.screenshot!.scale = 0.5
  assert.equal((await compare()).ready, false)
  manifest.root.screenshot!.scale = 1
  actual.data[4]--
  await writeFile(join(root, manifest.root.screenshot!.path!), encodePng(actual))
  const replaced = await compare()
  assert.equal(replaced.ready, false)
  assert.match(replaced.warnings.join(' '), /原图在预读后发生变化/)
})
