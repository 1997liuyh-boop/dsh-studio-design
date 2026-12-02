/**
 * 布局推断：设计稿里没开自动布局的容器，子图层全是自由摆放的坐标，导出与规格表里就都是绝对定位。
 * 照着写出来的页面每个元素一组 left / top，内容一变长（换字体、换文案）就压住下面的元素，也不是开发者平时写页面的方式。
 * 这里只看几何关系，把一个容器的子节点分成三类，告诉实现者哪些该进文档流：
 *   1. 图层（layers）：不含文字的图形、图片——背景、边框、角花，保持绝对定位压在容器里；
 *   2. 舞台（stage）：摆在整幅位图（插画）上面的内容——位置跟着画面走，保持绝对定位；
 *   3. 流式内容（flow）：其余含文字的内容，自上而下互不重叠——用文档流、flex、grid 排，间距取相邻两项之差。
 * 纯计算，不依赖浏览器；结果只是建议，位置对不对仍以 compare 的实测为准。
 */
import type { DesignTreeNode } from './designDsl.ts'

/** 一行内容：同一水平带里从左到右互不重叠的几项。 */
export interface LayoutRow { row: string[]; /** 相邻两项的横向间距；全相等时是一个数。 */ gap: number | number[]; /** 第一项左缘到容器左缘的距离。 */ left: number }
/** 互相重叠、排不成行的一组内容：放进一个定高的 relative 盒子里绝对定位。 */
export interface LayoutPile { overlay: string[]; height: number }

export interface LayoutHint {
  /** stack = 自上而下的文档流；row = 一行；grid = 等列的网格；overlay = 整个容器都是叠放（保持绝对定位）。 */
  mode: 'stack' | 'row' | 'grid' | 'overlay'
  /** 进文档流的内容，按排布顺序；一项是节点 ID、一行或一组叠放。 */
  flow?: (string | LayoutRow | LayoutPile)[]
  /** flow 各项上方的纵向间距：第一个数是它到容器顶部（有舞台时是到舞台底部）的距离。 */
  gap?: number[]
  /** flow 里单独成行的各项左缘到容器左缘的距离；全相等时是一个数，等于容器宽度减去它再减去内容宽度时就是居中。 */
  left?: number | number[]
  /** flow 里单独成行的各项都在容器里水平居中：用居中对齐来写，不写 left。 */
  align?: 'center'
  /** 内容底部到容器可见范围底部的距离（容器的下内边距）。 */
  bottom?: number
  /** grid：列数与间距。 */
  columns?: number
  columnGap?: number
  rowGap?: number
  /** 摆在整幅位图上的内容：放进容器顶部一个 height 高的 relative 盒子里绝对定位。 */
  stage?: { height: number; items: string[] }
  /** 不含文字的图形与图片：保持绝对定位压在容器里（背景、边框、角花），先于内容书写或加负的 z-index。 */
  layers?: string[]
}

/** 判断重叠与对齐时的容差（设计稿像素）。 */
const TOLERANCE = 1.5
const containers = new Set(['frame', 'group', 'instance', 'component'])
const round1 = (value: number) => Math.round(value * 10) / 10
const textual = (node: DesignTreeNode): boolean => node.kind === 'text' || (node.children ?? []).some(textual)
const bottomOf = (node: DesignTreeNode) => node.box.y + node.box.height
const rightOf = (node: DesignTreeNode) => node.box.x + node.box.width
/** 全相等时收成一个数。 */
const uniform = (values: number[]): number | number[] => values.length > 0 && values.every(value => Math.abs(value - values[0]!) <= TOLERANCE) ? values[0]! : values

/**
 * 推断一个容器的子节点该怎么排。已经开了自动布局（flex）的容器不用推断；没有文字内容的纯图形组不推断（它整体是一张图）。
 * @param node 设计树节点，box 是整页绝对坐标。
 */
export function inferLayout(node: DesignTreeNode): LayoutHint | undefined {
  if (!containers.has(node.kind) || node.flex || !node.children || node.children.length < 2) return undefined
  const content = node.children.filter(textual), layers = node.children.filter(child => !textual(child))
  if (!content.length) return undefined
  // 按纵向位置分带：纵向有交叠的归到同一带。
  const sorted = [...content].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
  const bands: DesignTreeNode[][] = []
  let bandBottom = -Infinity
  for (const item of sorted) {
    if (bands.length && item.box.y < bandBottom - TOLERANCE) { bands[bands.length - 1]!.push(item); bandBottom = Math.max(bandBottom, bottomOf(item)) }
    else { bands.push([item]); bandBottom = bottomOf(item) }
  }
  // 舞台：通栏位图上面、完全落在位图范围里的开头几带，位置跟着画面走。
  const backdrops = layers.filter(layer => layer.kind === 'image' && layer.box.width >= node.box.width * 0.9)
  const backdropBottom = backdrops.length ? Math.max(...backdrops.map(bottomOf)) : -Infinity
  let staged = 0
  while (staged < bands.length && Math.max(...bands[staged]!.map(bottomOf)) <= backdropBottom + TOLERANCE) staged += 1
  const stageItems = bands.slice(0, staged).flat(), flowing = bands.slice(staged)
  const layerIds = layers.map(layer => layer.id)
  const hint: LayoutHint = { mode: 'overlay' }
  if (!flowing.length) {
    // 所有内容都压在位图上：整个容器保持叠放。只有一带且排得成一行时，仍然可以用一行来排。
    if (bands.length !== 1 || bands[0]!.length < 2 || !rowOf(bands[0]!, node)) return { mode: 'overlay', ...(layerIds.length ? { layers: layerIds } : {}) }
  }
  const top = node.box.y, flowTop = staged && flowing.length ? flowing[0]![0]!.box.y : top
  if (staged && flowing.length) hint.stage = { height: round1(flowTop - top), items: stageItems.map(item => item.id) }
  const rows = (flowing.length ? flowing : bands).map(band => band.length === 1 ? band[0]! : rowOf(band, node) ?? pileOf(band))
  // 排得进文档流的一项都没有（只剩互相重叠的一组）：整个容器按叠放处理。
  if (!hint.stage && rows.every(item => 'overlay' in item)) return { mode: 'overlay', ...(layerIds.length ? { layers: layerIds } : {}) }
  // 各带上方的间距：第一带到容器顶部（或舞台底部），其余到上一带底部。
  const used = flowing.length ? flowing : bands
  const gaps: number[] = []
  let previousBottom = staged && flowing.length ? flowTop : top
  for (const band of used) { gaps.push(round1(Math.min(...band.map(item => item.box.y)) - previousBottom)); previousBottom = Math.max(...band.map(bottomOf)) }
  hint.flow = rows.map(item => 'id' in item ? item.id : item)
  hint.gap = gaps
  const singles = rows.filter((item): item is DesignTreeNode => 'id' in item)
  const centre = node.box.x + node.box.width / 2
  if (singles.length && singles.every(item => Math.abs(item.box.x + item.box.width / 2 - centre) <= TOLERANCE)) hint.align = 'center'
  else if (singles.length) hint.left = uniform(singles.map(item => round1(item.box.x - node.box.x)))
  // 容器的可见范围取自己的盒子与子节点的并集：带蒙版的组，盒子常比里面的图层小。
  const extentBottom = Math.max(bottomOf(node), ...node.children.map(bottomOf))
  hint.bottom = round1(extentBottom - previousBottom)
  if (layerIds.length) hint.layers = layerIds
  const grid = gridOf(used)
  if (grid) { hint.mode = 'grid'; hint.columns = grid.columns; hint.columnGap = grid.columnGap; hint.rowGap = grid.rowGap; hint.flow = used.flat().map(item => item.id); hint.gap = [gaps[0]!]; hint.left = round1(used[0]![0]!.box.x - node.box.x) }
  else hint.mode = rows.length === 1 && 'row' in rows[0]! ? 'row' : 'stack'
  return hint
}

/** 同一带里的几项从左到右互不重叠时，排成一行。 */
function rowOf(band: readonly DesignTreeNode[], container: DesignTreeNode): LayoutRow | undefined {
  const ordered = [...band].sort((a, b) => a.box.x - b.box.x)
  const gaps: number[] = []
  for (let index = 1; index < ordered.length; index++) {
    const gap = ordered[index]!.box.x - rightOf(ordered[index - 1]!)
    if (gap < -TOLERANCE) return undefined
    gaps.push(round1(gap))
  }
  return { row: ordered.map(item => item.id), gap: uniform(gaps), left: round1(ordered[0]!.box.x - container.box.x) }
}

/** 互相重叠的一带：定高盒子里绝对定位。 */
function pileOf(band: readonly DesignTreeNode[]): LayoutPile {
  return { overlay: band.map(item => item.id), height: round1(Math.max(...band.map(bottomOf)) - Math.min(...band.map(item => item.box.y))) }
}

/** 至少两行、每行列数相同（至少两列）且各列左缘对齐时是网格。 */
function gridOf(bands: readonly (readonly DesignTreeNode[])[]): { columns: number; columnGap: number; rowGap: number } | undefined {
  if (bands.length < 2 || bands[0]!.length < 2 || bands.some(band => band.length !== bands[0]!.length)) return undefined
  const ordered = bands.map(band => [...band].sort((a, b) => a.box.x - b.box.x))
  const first = ordered[0]!
  for (const row of ordered) for (let column = 0; column < row.length; column++) if (Math.abs(row[column]!.box.x - first[column]!.box.x) > TOLERANCE) return undefined
  const columnGap = first[1]!.box.x - rightOf(first[0]!)
  if (columnGap < -TOLERANCE) return undefined
  const rowGap = Math.min(...ordered[1]!.map(item => item.box.y)) - Math.max(...first.map(bottomOf))
  return { columns: first.length, columnGap: round1(columnGap), rowGap: round1(rowGap) }
}

/** 整棵树的布局概况：各类容器的数量，写进预读摘要，让实现者一眼看出这张稿子该以哪种方式为主。 */
export function layoutCensus(root: DesignTreeNode): { flex: number; stack: number; row: number; grid: number; overlay: number } {
  const census = { flex: 0, stack: 0, row: 0, grid: 0, overlay: 0 }
  const visit = (node: DesignTreeNode) => {
    if (node.flex) census.flex += 1
    else { const hint = inferLayout(node); if (hint) census[hint.mode] += 1 }
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return census
}
