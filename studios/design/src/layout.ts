/**
 * 定位偏移的两类根因，原来的逐节点比对都看不到：
 * 1. 区块在整页里的位置——规格比对只在区块内部进行，区块之间的间距、分栏、对齐不对时每个区块各自都「通过」；
 * 2. 一个父容器的 padding / gap 写错，会让它下面所有子节点一起偏同样的距离，差异清单里就是一长串重复的 x / y。
 * 这里提供：按各区块实际尺寸重排设计稿页面结构的骨架页、整页位置比对，以及把一致的偏移归并到共同父容器。
 * 纯计算，不依赖浏览器。
 */
import type { DesignNode } from './reader.ts'
import type { Difference, Rect } from './compare.ts'
import type { NodeSpec } from './spec.ts'

const skipped = new Set(['#root', 'html', 'head', 'body', 'style', 'script', 'title', 'meta', 'link'])
const attribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/**
 * 骨架页：保留设计稿页面结构里各层容器的布局样式（flex 方向、gap、padding、绝对定位），
 * 把每个区块换成一个按实际尺寸定宽定高的空盒子。在设计稿基准宽度下渲染它，各盒子的位置就是区块在稿面整页里的位置。
 * @param root 设计稿根节点（get_selection_node 返回的未展开结构）。
 * @param sizes 区块节点 ID → 该区块的设计尺寸；缺某一维时保留导出样式里的写法。
 */
export function pageSkeleton(root: DesignNode, sizes: ReadonlyMap<string, { width?: number; height?: number }>): string {
  const render = (node: DesignNode): string => {
    if (skipped.has(node.tag)) return node.children.map(render).join('')
    const id = node.id ? ' data-node-id="' + attribute(node.id) + '"' : ''
    const size = node.id ? sizes.get(node.id) : undefined
    if (size) {
      // 区块：尺寸以实测为准，后写的声明覆盖导出样式里的 flex: 1 / align-self: stretch；定位、外边距、层级保留。
      const fixed = [size.width !== undefined ? 'width: ' + size.width + 'px' : '', size.height !== undefined ? 'height: ' + size.height + 'px' : '', size.width !== undefined || size.height !== undefined ? 'flex: none' : '', 'padding: 0', 'overflow: hidden'].filter(Boolean).join('; ')
      return '<div' + id + ' style="' + attribute((node.style ? node.style + '; ' : '') + fixed) + '"></div>'
    }
    // 没有尺寸信息的叶子（未导出或导出失败的节点）按导出样式原样占位，容器继续往下排。
    return '<div' + id + (node.style ? ' style="' + attribute(node.style) + '"' : '') + '>' + node.children.map(render).join('') + '</div>'
  }
  return '<!doctype html><html><head><meta charset="utf-8"><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0}</style></head><body>' + render(root) + '</body></html>'
}

/** 一个区块在设计稿整页与实现页面里的位置，坐标都相对各自的页面根。 */
export interface PlacedBlock { nodeId: string; name: string; design: Rect; actual: Rect }

export interface LayoutOutcome {
  differences: Difference[]
  /** 实现页面相对设计稿的整体偏移（页面根没有标记时取最上方区块的纵向偏移）。 */
  offset: { x: number; y: number }
  compared: number
}

const round1 = (value: number) => Math.round(value * 10) / 10
const px = (value: number) => round1(value) + 'px'
/** 整页位置差异的排序权重：区块放错位置比区块内部任何单项都显眼。 */
const LAYOUT_WEIGHT = 600
/** 合并项的排序权重：它是一批节点偏移的共同原因，排在所有单节点差异前面、整页位置之后。 */
const COLLAPSED_WEIGHT = 550

/**
 * 整页位置比对。纵向按「与正上方区块的间距」比，横向按到页面左缘的距离比：
 * 上面某个区块高了 40px，下面所有区块都会低 40px，但它们与上方区块的间距没变，就只在出问题的地方报一次。
 * @param rootMeasured 实现页面上是否找到了标记设计稿根节点的元素；没有时坐标相对文档左上角，整体纵向偏移只作提示。
 */
export function compareLayout(blocks: readonly PlacedBlock[], options: { tolerance: number; rootMeasured: boolean; rootId: string; /** 页面根下的区块大多是绝对定位、互相叠放（活动页、运营页）：纵向直接比到页面顶部的距离，不比「与上方区块的间距」。 */ absolute?: boolean }): LayoutOutcome {
  const { tolerance } = options
  const differences: Difference[] = []
  if (!blocks.length) return { differences, offset: { x: 0, y: 0 }, compared: 0 }
  const sorted = [...blocks].sort((a, b) => a.design.y - b.design.y || a.design.x - b.design.x)
  // 页面根没标记时，最上方区块的纵向偏移当作稿面之外的内容（公共头部等），只提示一次。
  const offset = { x: 0, y: options.rootMeasured ? 0 : round1(sorted[0]!.actual.y - sorted[0]!.design.y) }
  if (Math.abs(offset.y) > tolerance) differences.push({ block: sorted[0]!.nodeId, node: options.rootId, name: '整页', field: 'page-y', expected: '第一个区块距页面顶部 ' + px(sorted[0]!.design.y), actual: px(sorted[0]!.actual.y) + '（页面整体比稿面低 ' + px(offset.y) + '：稿面之外的内容，如布局里的公共头部；给对应设计稿根节点的元素加 data-design="' + options.rootId + '" 后按它对齐，这条提示才会变成确定的结论）', delta: Math.abs(offset.y), level: 'hint', weight: 0 })
  const overlap = (a: Rect, b: Rect) => Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  // 叠放的页面里「正上方的区块」没有意义：一个区块错位，所有以它为参照的区块都会被连带报错，稿面与页面取到的参照还可能不是同一个。
  // 这时每个区块各自对页面顶部比；多个区块偏了同样的距离时合并成一条。
  if (options.absolute) {
    const moved = sorted.map(block => ({ block, signed: round1(block.actual.y - offset.y - block.design.y) })).filter(item => Math.abs(item.signed) > tolerance)
    const byDelta = new Map<number, typeof moved>()
    for (const item of moved) { const key = Math.round(item.signed); byDelta.set(key, [...(byDelta.get(key) ?? []), item]) }
    for (const items of byDelta.values()) {
      const first = items[0]!, delta = Math.abs(first.signed)
      if (items.length >= 3) differences.push({ block: first.block.nodeId, node: options.rootId, name: '整页', field: 'page-y', expected: items.length + ' 个区块到页面顶部的距离（如「' + first.block.name + '」距顶 ' + px(first.block.design.y) + '）', actual: '一致偏' + (first.signed > 0 ? '下' : '上') + ' ' + px(delta) + '（' + items.slice(0, 4).map(item => item.block.name).join('、') + (items.length > 4 ? ' 等' : '') + '：它们共同的定位容器位置不对，或页面根上方多了 / 少了内容）', delta: round1(delta), signed: first.signed, level: 'fail', weight: LAYOUT_WEIGHT + delta + 20, count: items.length, nodes: items.slice(0, 12).map(item => item.block.nodeId) })
      else for (const item of items) differences.push({ block: item.block.nodeId, node: item.block.nodeId, name: item.block.name, field: 'page-y', expected: '距页面顶部 ' + px(item.block.design.y), actual: px(item.block.actual.y - offset.y) + '（偏' + (item.signed > 0 ? '下' : '上') + ' ' + px(Math.abs(item.signed)) + '：它在文档流里时看它上方内容的高度与间距，它是压在画面上的图层时核对 top）', delta: round1(Math.abs(item.signed)), signed: item.signed, level: 'fail', weight: LAYOUT_WEIGHT + Math.abs(item.signed) })
    }
  }
  else for (const block of sorted) {
    // 正上方的区块：底边不低于当前区块顶边（留容差）、水平方向有交叠，取底边最靠下的一个。
    let above: PlacedBlock | undefined
    for (const other of sorted) {
      if (other === block || other.design.y + other.design.height > block.design.y + tolerance || overlap(other.design, block.design) <= 0) continue
      if (!above || other.design.y + other.design.height > above.design.y + above.design.height) above = other
    }
    if (above) {
      const expected = block.design.y - (above.design.y + above.design.height), actual = block.actual.y - (above.actual.y + above.actual.height)
      const delta = Math.abs(expected - actual)
      if (delta > tolerance) differences.push({ block: block.nodeId, node: block.nodeId, name: block.name, field: 'page-y', expected: '与上方区块「' + above.name + '」间距 ' + px(expected), actual: px(actual) + '（' + (actual > expected ? '多' : '少') + ' ' + px(delta) + '：看两者共同父容器的 gap / padding，或这两个区块自己的 margin）', delta: round1(delta), signed: round1(actual - expected), level: 'fail', weight: LAYOUT_WEIGHT + delta })
    } else {
      const expected = block.design.y, actual = block.actual.y - offset.y
      const delta = Math.abs(expected - actual)
      if (delta > tolerance) differences.push({ block: block.nodeId, node: block.nodeId, name: block.name, field: 'page-y', expected: '距页面顶部 ' + px(expected), actual: px(actual) + '（上方没有别的区块：看页面根或所在列容器的 padding-top）', delta: round1(delta), signed: round1(actual - expected), level: 'fail', weight: LAYOUT_WEIGHT + delta })
    }
  }
  // 横向：到页面左缘的距离。多个区块偏了同样的距离，多半是内容栏的宽度、左右内边距或居中方式不对，合并成一条。
  const shifted = sorted.map(block => ({ block, signed: round1(block.actual.x - block.design.x) })).filter(item => Math.abs(item.signed) > tolerance)
  const groups = new Map<number, typeof shifted>()
  for (const item of shifted) { const key = Math.round(item.signed); groups.set(key, [...(groups.get(key) ?? []), item]) }
  for (const items of groups.values()) {
    const first = items[0]!, delta = Math.abs(first.signed)
    if (items.length >= 3) differences.push({ block: first.block.nodeId, node: options.rootId, name: '整页', field: 'page-x', expected: items.length + ' 个区块的左缘位置（如「' + first.block.name + '」距页面左缘 ' + px(first.block.design.x) + '）', actual: '一致偏' + (first.signed > 0 ? '右' : '左') + ' ' + px(delta) + '（' + items.slice(0, 4).map(item => item.block.name).join('、') + (items.length > 4 ? ' 等' : '') + '：看内容栏的宽度、左右内边距或居中方式）', delta: round1(delta), signed: first.signed, level: 'fail', weight: LAYOUT_WEIGHT + delta + 20, count: items.length, nodes: items.slice(0, 12).map(item => item.block.nodeId) })
    else for (const item of items) differences.push({ block: item.block.nodeId, node: item.block.nodeId, name: item.block.name, field: 'page-x', expected: '距页面左缘 ' + px(item.block.design.x), actual: px(item.block.actual.x) + '（偏' + (item.signed > 0 ? '右' : '左') + ' ' + px(Math.abs(item.signed)) + '）', delta: round1(Math.abs(item.signed)), signed: item.signed, level: 'fail', weight: LAYOUT_WEIGHT + Math.abs(item.signed) })
  }
  return { differences, offset, compared: blocks.length }
}

/** 两个节点最近的共同祖先（沿规格表的 parent 往上找）；找不到返回 undefined。 */
function commonAncestor(ids: readonly string[], parents: ReadonlyMap<string, string | undefined>): string | undefined {
  const chain = (id: string) => { const result: string[] = []; let current = parents.get(id); let guard = 0; while (current && guard++ < 64) { result.push(current); current = parents.get(current) } return result }
  let shared = chain(ids[0]!)
  for (const id of ids.slice(1)) { const own = new Set(chain(id)); shared = shared.filter(candidate => own.has(candidate)) }
  return shared[0]
}

/**
 * 把同一区块里朝同一方向偏了同样距离的位置差异（至少三个节点）归并成一条，指向它们共同的父容器。
 * 只归并需要修复的 x / y；提示级的（缺字体、导出溢出）保持原样。
 * @param specs 该区块的规格表，用它的 parent 找共同父容器；旧清单没有 parent 时归到区块根。
 */
export function collapseOffsets(differences: readonly Difference[], block: string, specs: readonly NodeSpec[]): Difference[] {
  const parents = new Map(specs.map(spec => [spec.id, spec.parent] as const)), names = new Map(specs.map(spec => [spec.id, spec.name ?? spec.text ?? spec.id] as const))
  const result: Difference[] = [], grouped = new Map<string, Difference[]>()
  for (const item of differences) {
    if (item.level !== 'fail' || (item.field !== 'x' && item.field !== 'y') || item.signed === undefined) { result.push(item); continue }
    const key = item.field + ':' + Math.round(item.signed)
    grouped.set(key, [...(grouped.get(key) ?? []), item])
  }
  for (const items of grouped.values()) {
    if (items.length < 3) { result.push(...items); continue }
    const first = items[0]!, ids = items.map(item => item.node)
    const parent = commonAncestor(ids, parents) ?? block
    const direction = first.field === 'x' ? (first.signed! > 0 ? '右' : '左') : (first.signed! > 0 ? '下' : '上')
    result.push({
      block, node: parent, name: names.get(parent) ?? (parent === block ? '区块根' : parent), field: first.field,
      expected: items.length + ' 个子节点的' + (first.field === 'x' ? '横向' : '纵向') + '位置',
      actual: '一致偏' + direction + ' ' + px(Math.abs(first.signed!)) + '（' + items.slice(0, 4).map(item => String(item.name ?? item.node).slice(0, 16)).join('、') + (items.length > 4 ? ' 等' : '') + '：先查这个容器的 padding、gap、对齐方式，不要逐个节点加 margin）',
      delta: round1(Math.abs(first.signed!)), signed: first.signed, level: 'fail', weight: COLLAPSED_WEIGHT + Math.abs(first.signed!), count: items.length, nodes: ids.slice(0, 12),
    })
  }
  return result
}
