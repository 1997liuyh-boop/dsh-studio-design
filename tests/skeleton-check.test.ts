/**
 * 骨架自检：预读把骨架渲染出来和画布的整页参考图比，画得不对、里面又没有文字的节点换成节点整图（确认变好了才留），其余的记下来。
 * 真实稿的情形：标题是图片蒙版叠出来的，设计数据里看不出来，骨架画成几块色块；同一个标题还有一份组件实例叠在上面。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodePng, type Image } from '../studios/design/src/compare.ts'
import { designTree, parseDsl, type DesignTreeNode } from '../studios/design/src/designDsl.ts'
import type { SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { restoreBrief } from '../studios/design/src/brief.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import { clippedBleed, preRead, SELF_CHECK_SHOT_PATH } from '../studios/design/src/reader.ts'
import { CHECK_HIGH, checkSkeleton, coarseMismatch, describeSelfCheck, improved, type CheckBox } from '../studios/design/src/skeletonCheck.ts'
import { christmasDslText, christmasHost, christmasTarget } from './christmas-fixture.ts'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-selfcheck-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const canvasOf = (width: number, height: number, value = 255): Image => { const data = new Uint8Array(width * height * 4).fill(value); for (let i = 3; i < data.length; i += 4) data[i] = 255; return { width, height, data } }
const paint = (image: Image, box: CheckBox, value: number) => {
  for (let y = Math.max(0, Math.round(box.y)); y < Math.min(image.height, Math.round(box.y + box.height)); y += 1) for (let x = Math.max(0, Math.round(box.x)); x < Math.min(image.width, Math.round(box.x + box.width)); x += 1) { const at = (y * image.width + x) * 4; image.data[at] = image.data[at + 1] = image.data[at + 2] = value }
}
const element = (id: string, children: SkeletonElement[] = [], extra: Partial<SkeletonElement> = {}): SkeletonElement => ({ tag: 'div', id, name: id, decls: [], children, ...extra })

test('按小格比：一样的图是 0，抗锯齿级别的差别不算，整块不同才算；两边大小不一样时多出来的部分算不一致', () => {
  const design = canvasOf(200, 200), same = canvasOf(200, 200), box = { x: 0, y: 0, width: 200, height: 200 }
  assert.equal(coarseMismatch(design, box, 1, same, box).ratio, 0)
  // 一条 1px 的细线：落在一格里，平均色差不到阈值
  const hairline = canvasOf(200, 200); paint(hairline, { x: 0, y: 100, width: 200, height: 1 }, 0)
  assert.equal(coarseMismatch(design, box, 1, hairline, box).ratio, 0)
  // 右半边整块不同
  const half = canvasOf(200, 200); paint(half, { x: 100, y: 0, width: 100, height: 200 }, 0)
  assert.ok(Math.abs(coarseMismatch(design, box, 1, half, box).ratio - 0.5) < 0.03)
  // 画布截图是半尺寸：按稿面坐标取格子
  const small = canvasOf(100, 100)
  assert.equal(coarseMismatch(small, box, 0.5, same, box).ratio, 0)
  // 骨架里画成了两倍宽：多出来的一半算不一致
  assert.ok(Math.abs(coarseMismatch(design, { x: 0, y: 0, width: 100, height: 100 }, 1, same, { x: 0, y: 0, width: 200, height: 100 }).ratio - 0.5) < 0.01)
  // 没有可比的范围
  assert.deepEqual(coarseMismatch(design, { x: 0, y: 0, width: 0, height: 10 }, 1, same, box), { ratio: 0, cells: 0 })
  assert.ok(improved(0.8, 0.1)); assert.ok(!improved(0.8, 0.6)); assert.ok(!improved(0.5, CHECK_HIGH)); assert.ok(!improved(0.5, 0.4))
})

test('挑出画得不对的节点：没有文字的整个报出来，有文字的往里找，实例内部的借主组件、借不到就报整个实例', () => {
  const design = canvasOf(800, 1200), actual = canvasOf(800, 1200)
  const boxes = new Map<string, CheckBox>([
    ['root', { x: 0, y: 0, width: 800, height: 1200 }],
    ['1:1', { x: 0, y: 0, width: 200, height: 100 }],                                   // 没有文字、画错了
    ['1:2', { x: 0, y: 200, width: 400, height: 200 }], ['1:3', { x: 0, y: 200, width: 200, height: 100 }], ['1:4', { x: 200, y: 200, width: 200, height: 40 }],   // 有文字的容器，错在里面的图
    ['1:5', { x: 0, y: 500, width: 200, height: 100 }],                                 // 已经是整图，仍然不对
    ['2:1', { x: 300, y: 0, width: 500, height: 100 }], ['2:1/1:1', { x: 300, y: 0, width: 200, height: 100 }], ['2:1/9:9', { x: 500, y: 0, width: 300, height: 100 }],   // 实例：一个子节点的主组件在稿里（实例自己只错了四成，不整个换）
    ['3:1', { x: 400, y: 300, width: 200, height: 100 }], ['3:1/9:8', { x: 400, y: 300, width: 200, height: 100 }],   // 实例：借不到，整个实例没有文字
    ['4:1', { x: 400, y: 600, width: 300, height: 200 }], ['4:1/9:7', { x: 400, y: 600, width: 200, height: 100 }], ['4:1/9:6', { x: 400, y: 700, width: 300, height: 100 }],   // 实例：借不到，实例里有文字
    ['1:6', { x: 0, y: 800, width: 200, height: 100 }],                                 // 画对了
    ['1:7', { x: 0, y: 1000, width: 40, height: 40 }],                                  // 太小，不看
  ])
  for (const id of ['1:1', '1:3', '1:5', '2:1/1:1', '3:1/9:8', '4:1/9:7', '1:7']) paint(actual, boxes.get(id)!, 0)
  const page = element('root', [
    element('1:1'), element('1:2', [element('1:3'), element('1:4', [], { text: '标题文字' })]), element('1:5'),
    element('2:1', [element('2:1/1:1'), element('2:1/9:9')]), element('3:1', [element('3:1/9:8')]),
    element('4:1', [element('4:1/9:7'), element('4:1/9:6', [], { text: '说明' })]), element('1:6'), element('1:7'),
  ])
  const result = checkSkeleton(page, { design, designScale: 1, actual, drawn: boxes, designBoxes: boxes, whole: new Set(['1:5']), twins: new Map([['2:1/1:1', '1:1']]) })
  assert.deepEqual(result.findings.map(finding => [finding.nodeId, finding.fixable, finding.why ?? finding.source]), [
    ['1:1', true, '1:1'], ['1:3', true, '1:3'], ['1:5', false, 'whole'], ['2:1/1:1', true, '1:1'], ['3:1', true, '3:1'], ['4:1/9:7', false, 'instance'],
  ])
  assert.ok(result.similarity > 0.8 && result.similarity < 1)
  // 画对了的页面没有发现
  assert.deepEqual(checkSkeleton(page, { design, designScale: 1, actual: canvasOf(800, 1200), drawn: boxes, designBoxes: boxes }).findings, [])
  assert.match(describeSelfCheck({ status: 'ok', similarity: 1, checked: 12 }).join('；'), /相似度 100%（比了 12 个节点），没有发现画得明显不对的地方/)
  assert.match(describeSelfCheck({ status: 'skipped', note: '没有整页参考图，骨架没法和稿面比' })[0]!, /骨架自检没有做：没有整页参考图/)
})

test('伸到页面外面的节点整图：截到的只有页面里面的那部分，按那部分摆', () => {
  const page = { x: 0, y: 0, width: 750, height: 4000 }
  // 右边伸出去 42.1：图只有 216 宽
  assert.deepEqual(clippedBleed({ x: 534, y: 3709, width: 258.1, height: 235.9 }, page, 216.5, 236), { left: 0, top: 0, right: -42.1, bottom: 0 })
  // 图和整个盒子一样大（没有被裁）：不处理
  assert.equal(clippedBleed({ x: 534, y: 3709, width: 258.1, height: 235.9 }, page, 258, 236), undefined)
  // 整个在页面里面
  assert.equal(clippedBleed({ x: 100, y: 100, width: 200, height: 100 }, page, 150, 100), undefined)
  // 左上角伸出去
  assert.deepEqual(clippedBleed({ x: -30, y: -10, width: 200, height: 100 }, page, 170, 90), { left: -30, top: -10, right: 0, bottom: 0 })
})

/** 假浏览器：照设计数据的盒子给出各节点的位置；画面是白底，broken 里的节点在预览页没有用上它的整图时画成黑块，stubborn 里的始终是黑块。 */
function fakeBrowser(tree: { root: DesignTreeNode; nodes: ReadonlyMap<string, DesignTreeNode> }, broken: readonly string[], stubborn: readonly string[]) {
  const root = tree.root.box, calls: string[] = []
  const boxOf = (id: string): CheckBox => { const box = tree.nodes.get(id)!.box; return { x: box.x - root.x, y: box.y - root.y, width: box.width, height: box.height } }
  const snapshot = async (preview: { url: string; width: number }) => {
    const html = await readFile(fileURLToPath(preview.url), 'utf8')
    calls.push(html)
    const image = canvasOf(Math.round(root.width), Math.round(root.height))
    for (const id of broken) if (!html.includes('whole/' + id.replace(/[^A-Za-z0-9]+/g, '-') + '.')) paint(image, boxOf(id), 0)
    for (const id of stubborn) paint(image, boxOf(id), 0)
    return { image: encodePng(image), boxes: [...tree.nodes.keys()].map(id => ({ id, ...boxOf(id) })) }
  }
  return { snapshot, calls, boxOf }
}

test('预读：画得不对的节点换成节点整图，换了没变好的换回并记下来，有文字的只记下来；结论写进还原方案与还原说明', async t => {
  const tree = designTree(parseDsl(christmasDslText)!)
  // 先不带自检读一遍，从骨架里挑节点：没有文字、不是整图的叶子两个（一个能修好、一个修不好），再加一段文字。
  const plain = await temporaryRoot(t)
  const first = await preRead(christmasHost(plain).host, { root: plain, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)! })
  assert.ok(first.ok)
  assert.equal(first.manifest.layoutPlan!.selfCheck, undefined)
  const skeleton = JSON.parse(await readFile(join(plain, first.manifest.layoutPlan!.skeletonTree!), 'utf8')).page as SkeletonElement
  const whole = new Set(first.manifest.wholeImages!.map(item => item.nodeId)), rootBox = tree.root.box
  const area = (id: string) => { const box = tree.nodes.get(id)?.box; return box ? box.width * box.height : 0 }
  const inside = (id: string) => { const box = tree.nodes.get(id)!.box; return box.x >= rootBox.x && box.y >= rootBox.y && box.x + box.width <= rootBox.x + rootBox.width && box.y + box.height <= rootBox.y + rootBox.height }
  const others: string[] = []
  const collect = (node: SkeletonElement) => { if (node.id && tree.nodes.has(node.id)) others.push(node.id); node.children.forEach(collect) }
  skeleton.children.forEach(collect)
  const overlap = (a: string, b: string) => { const p = tree.nodes.get(a)!.box, q = tree.nodes.get(b)!.box; return Math.max(0, Math.min(p.x + p.width, q.x + q.width) - Math.max(p.x, q.x)) * Math.max(0, Math.min(p.y + p.height, q.y + q.height) - Math.max(p.y, q.y)) }
  const picks: { id: string; text: boolean; ancestors: string[] }[] = []
  const walk = (node: SkeletonElement, ancestors: string[]) => {
    if (node.id && !node.id.includes('/') && tree.nodes.has(node.id) && !node.children.length && area(node.id) >= 6_400 && area(node.id) <= 200_000 && inside(node.id) && !whole.has(node.id) && !ancestors.some(id => whole.has(id))
      // 和骨架里别的节点（父容器、叠在一起的装饰）重叠的部分都不到对方的三成：涂黑它不会让别的节点也「差得很多」
      && others.every(id => id === node.id || overlap(node.id!, id) < area(id) * 0.3)) picks.push({ id: node.id, text: node.text !== undefined && node.text.trim() !== '', ancestors })
    for (const child of node.children) walk(child, node.id ? [...ancestors, node.id] : ancestors)
  }
  for (const child of skeleton.children) walk(child, [])
  const apart = (a: string, b: string) => { const p = tree.nodes.get(a)!.box, q = tree.nodes.get(b)!.box; return p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y }
  const graphics = picks.filter(pick => !pick.text), fixableId = graphics[0]?.id
  if (process.env.SELFCHECK_DEBUG) console.log('候选：图 ' + graphics.map(pick => pick.id).join(' ') + '；字 ' + picks.filter(pick => pick.text).map(pick => pick.id).join(' '))
  const stubbornId = graphics.find(pick => pick.id !== fixableId && apart(pick.id, fixableId!))?.id
  const textId = picks.find(pick => pick.text && apart(pick.id, fixableId!) && apart(pick.id, stubbornId!))?.id
  assert.ok(fixableId && stubbornId && textId, '夹具里要有两个没有文字的叶子和一段文字：' + [fixableId, stubbornId, textId].join(' / '))

  const root = await temporaryRoot(t), canvas = { calls: [] as { name: string; args: Record<string, unknown> }[] }
  const browser = fakeBrowser(tree, [fixableId!], [stubbornId!, textId!])
  const result = await preRead(christmasHost(root, canvas).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, snapshot: browser.snapshot })
  assert.ok(result.ok)
  const manifest = result.manifest, check = manifest.layoutPlan!.selfCheck!
  assert.equal(check.status, 'ok')
  // 能修好的：换成整图，记进节点整图与数据异常，骨架里是那张图
  const slug = (id: string) => id.replace(/[^A-Za-z0-9]+/g, '-')
  assert.deepEqual(check.fixed!.map(item => [item.nodeId, item.before, item.after, item.image]), [[fixableId, 1, 0, '.mastergo/export/whole/' + slug(fixableId!) + '.png']])
  const entry = manifest.wholeImages!.find(item => item.nodeId === fixableId)!
  assert.equal(entry.selfCheck, true); assert.equal(entry.status, 'ok')
  assert.match(manifest.anomalies!.find(item => item.nodeId === fixableId && item.kind === 'skeleton-mismatch')!.detail, /照设计数据画出来和稿面对不上（按小格比有 100% 不一致.*已换成节点整图/)
  const preview = await readFile(join(root, manifest.layoutPlan!.skeletonPreview!), 'utf8')
  assert.ok(preview.includes('/.mastergo/export/whole/' + slug(fixableId!) + '.png'))
  assert.ok((await stat(join(root, entry.image!))).size > 0)
  // 修不好的：换回，图不留在导出目录里，骨架照旧；连同有文字的那处一起记下来，各有一张对照图
  assert.ok(!manifest.wholeImages!.some(item => item.nodeId === stubbornId))
  assert.ok(!preview.includes('whole/' + slug(stubbornId!) + '.'))
  await assert.rejects(stat(join(root, '.mastergo/export/whole/' + slug(stubbornId!) + '.png')))
  const flagged = new Map(check.flagged!.map(item => [item.nodeId, item] as const))
  assert.deepEqual([...flagged.keys()].sort(), [stubbornId, textId].sort())
  assert.equal(flagged.get(stubbornId!)!.reason, '换成节点整图后仍然对不上，已换回')
  assert.equal(flagged.get(textId!)!.reason, '里面有文字，没有自动换成整图')
  for (const item of check.flagged!) assert.ok((await stat(join(root, item.pair!))).size > 0)
  assert.ok((await stat(join(root, SELF_CHECK_SHOT_PATH))).size > 0); assert.equal(check.image, SELF_CHECK_SHOT_PATH)
  // 画布：两个节点各截一张 2 倍图；浏览器：自检前、换图后、换回后各一次
  const shots = canvas.calls.filter(call => call.name === 'get_screenshot' && call.args.scale === 2).map(call => String(call.args.targetNodeId))
  for (const id of [fixableId!, stubbornId!]) assert.ok(shots.some(target => target.includes(encodeURIComponent(id)) || target === id), id)
  assert.ok(!shots.some(target => target.includes(encodeURIComponent(textId!))))
  assert.equal(browser.calls.length, 3)
  // 临时的预览页不留下
  await assert.rejects(stat(join(root, 'docs/design/.self-check-preview.html')))
  // 还原方案与还原说明
  const brief = restoreBrief({ manifest, project: { framework: 'Vue', dependencies: {} }, unit: { unit: 'rpx', proposed: true }, plain: true })
  assert.match(brief.markdown, /骨架自检：工作室把骨架渲染出来和整页参考图比过，按小格比相似度 \d+%/)
  assert.match(brief.markdown, /有 1 处照设计数据画出来和稿面对不上，已自动换成节点整图/)
  assert.match(brief.markdown, /还有 2 处差得多、没有自动处理.*对照图（左稿面、右骨架）在 docs\/design\/self-check\//)
  const prompt = restorePrompt({ request: '实现主会场', rootId: manifest.root.nodeId, brief, unit: { unit: 'rpx' }, imageInput: 'supported', hasSkeleton: true, selfCheck: check })
  assert.match(prompt, /骨架自检：工作室把骨架渲染出来和整页参考图比过，有 1 处.*骨架里已经换成节点整图：照骨架里的那张图用/)
  assert.match(prompt, /骨架自检还发现 2 处骨架画出来和稿面差得多、没能自动处理.*这几处不要照抄骨架：先看对照图/)
  assert.ok(prompt.includes(flagged.get(textId!)!.pair!))
})

test('预读：骨架和参考图一致时什么都不换；没有整页参考图时不比，并说明原因', async t => {
  const tree = designTree(parseDsl(christmasDslText)!)
  const root = await temporaryRoot(t), canvas = { calls: [] as { name: string; args: Record<string, unknown> }[] }
  const browser = fakeBrowser(tree, [], [])
  const clean = await preRead(christmasHost(root, canvas).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, snapshot: browser.snapshot })
  assert.ok(clean.ok)
  const check = clean.manifest.layoutPlan!.selfCheck!
  assert.deepEqual([check.status, check.similarity, check.fixed, check.flagged], ['ok', 1, undefined, undefined])
  assert.ok(check.checked! > 20); assert.equal(browser.calls.length, 1)
  assert.ok(!clean.manifest.wholeImages!.some(item => item.selfCheck)); assert.ok(!clean.manifest.anomalies!.some(item => item.kind === 'skeleton-mismatch'))
  // 画布截不了图：没有整页参考图
  const bare = await temporaryRoot(t), silent = fakeBrowser(tree, [], [])
  const blind = await preRead(christmasHost(bare, { calls: [], noScreenshots: true }).host, { root: bare, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, snapshot: silent.snapshot })
  assert.ok(blind.ok)
  assert.deepEqual(blind.manifest.layoutPlan!.selfCheck, { status: 'skipped', note: '没有整页参考图，骨架没法和稿面比' })
  assert.equal(silent.calls.length, 0)
  // 浏览器没截到
  const third = await temporaryRoot(t)
  const failed = await preRead(christmasHost(third).host, { root: third, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, snapshot: async () => undefined })
  assert.ok(failed.ok)
  assert.equal(failed.manifest.layoutPlan!.selfCheck!.note, '浏览器没有截到骨架的预览页，没有比')
})
