/**
 * 导出结构的几何：把导出 HTML 里逐层相对的 left / top 换成同一坐标系下的盒子，并算出变换后的包围盒与被祖先裁切后的可见区。
 * MasterGo 的导出样式写的是「裁切、旋转之前」的原始几何，而素材文件常常已经是裁好、转好的结果；
 * 两者对不上时页面会被二次变换或拉伸，这里的计算用来认出这种情况。纯计算，不依赖浏览器与文件系统。
 */
import type { DesignNode } from './reader.ts'
import { lengthValue, styleProperty } from './spec.ts'

export interface Box { x: number; y: number; width: number; height: number }

/** 一个节点在整棵导出结构里的位置。坐标相对结构根的左上角。 */
export interface Placed {
  node: DesignNode
  parent?: Placed
  /** 未变换盒子的左上角；位置算不出来（走文档流、约束换算不了）时为 undefined。 */
  origin?: { x: number; y: number }
  /** 变换后的包围盒；没有显式宽高或位置未知时为 undefined。 */
  box?: Box
  /** 稿面里是绝对定位。 */
  absolute: boolean
  /** 写了 left / top / right / bottom 中的任意一个。 */
  positioned: boolean
  /** 旋转角度（deg，顺时针为正）。 */
  rotate?: number
}

const round2 = (value: number) => Math.round(value * 100) / 100

/** 读取 transform 里的旋转角度；没有或为 0 时返回 undefined。 */
export function rotationOf(style: string): number | undefined {
  const degrees = /rotate\((-?[\d.]+)deg\)/.exec(styleProperty(style, 'transform') ?? '')?.[1]
  return degrees !== undefined && Number(degrees) % 360 !== 0 ? Number(degrees) : undefined
}

/**
 * 旋转后的包围盒。MasterGo 导出的旋转写成 transform-origin: 0 0，即绕左上角转；没有写原点时按 CSS 默认绕中心转。
 * @param origin 未变换盒子的左上角。
 */
export function rotatedBox(origin: { x: number; y: number }, width: number, height: number, degrees: number, aroundCorner: boolean): Box {
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
  const pivot = aroundCorner ? { x: 0, y: 0 } : { x: width / 2, y: height / 2 }
  const corners = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => {
    const dx = x! - pivot.x, dy = y! - pivot.y
    return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos }
  })
  const xs = corners.map(point => point.x), ys = corners.map(point => point.y)
  const left = Math.min(...xs), top = Math.min(...ys)
  return { x: round2(origin.x + left), y: round2(origin.y + top), width: round2(Math.max(...xs) - left), height: round2(Math.max(...ys) - top) }
}

/** 两个盒子的交集；不相交时返回 undefined。 */
export function intersect(a: Box, b: Box): Box | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x: round2(x), y: round2(y), width: round2(width), height: round2(height) } : undefined
}

/**
 * 把一棵导出结构摆进同一坐标系：结构根在 (0, 0)，绝对定位的子节点按 left / top（含 right / bottom、百分比与 calc 约束）逐层累加。
 * 走文档流的子节点位置由浏览器排版决定，这里不猜，origin 留空。
 * @returns 带节点 ID 的节点 → 位置；同一 ID 出现多次时保留第一个。
 */
export function placeTree(root: DesignNode): Map<string, Placed> {
  const result = new Map<string, Placed>()
  const visit = (node: DesignNode, parent: Placed | undefined) => {
    const style = node.style ?? ''
    const absolute = styleProperty(style, 'position') === 'absolute'
    const raw = { left: styleProperty(style, 'left'), top: styleProperty(style, 'top'), right: styleProperty(style, 'right'), bottom: styleProperty(style, 'bottom') }
    const fromFar = (far: string | undefined, basis: number | undefined, size: number | undefined) => { const value = lengthValue(far, basis); return value === undefined || basis === undefined || size === undefined ? undefined : basis - value - size }
    const placed: Placed = { node, parent, absolute, positioned: Object.values(raw).some(value => value !== undefined) }
    if (!parent) placed.origin = { x: 0, y: 0 }
    else if (absolute && parent.origin) {
      const left = lengthValue(raw.left, parent.node.width) ?? fromFar(raw.right, parent.node.width, node.width)
      const top = lengthValue(raw.top, parent.node.height) ?? fromFar(raw.bottom, parent.node.height, node.height)
      if (left !== undefined && top !== undefined) placed.origin = { x: round2(parent.origin.x + left), y: round2(parent.origin.y + top) }
    }
    placed.rotate = rotationOf(style)
    if (placed.origin && node.width !== undefined && node.height !== undefined) {
      const corner = /^(?:0(?:px|%)?|left)\s+(?:0(?:px|%)?|top)$/.test((styleProperty(style, 'transform-origin') ?? '').trim())
      placed.box = placed.rotate === undefined ? { x: placed.origin.x, y: placed.origin.y, width: node.width, height: node.height } : rotatedBox(placed.origin, node.width, node.height, placed.rotate, corner)
    }
    if (node.id && !result.has(node.id)) result.set(node.id, placed)
    for (const child of node.children) visit(child, placed)
  }
  // 结构根：第一个带节点 ID 的元素；外层的 html / body 不参与定位。
  const first = (node: DesignNode): DesignNode | undefined => node.id ? node : node.children.map(first).find(Boolean)
  const start = first(root)
  if (start) visit(start, undefined)
  return result
}

/** 一个候选可见区：节点的包围盒被从最近到 clip 为止的各层有尺寸祖先裁切后的结果。 */
export interface VisibleRegion {
  /** 摆放基准：最近的、有节点 ID 和显式宽高的祖先。 */
  basis: Placed
  /** 裁到哪一层祖先为止。 */
  clip: Placed
  /** 可见区，坐标相对结构根。 */
  box: Box
}

/**
 * 节点被祖先容器裁切后的可见区。MasterGo 里画板默认裁切内容、编组不裁切、蒙版组按蒙版形状裁切，
 * 导出结构分不清这三种，所以把「裁到第 1 层、第 2 层……有尺寸祖先」的结果都给出，由调用方拿素材的实际像素去对。
 */
export function visibleRegions(placed: Placed): VisibleRegion[] {
  if (!placed.box) return []
  const regions: VisibleRegion[] = []
  let current: Box | undefined = placed.box, basis: Placed | undefined
  for (let ancestor = placed.parent; ancestor && current; ancestor = ancestor.parent) {
    if (!ancestor.box || !ancestor.node.id) continue
    basis ??= ancestor
    current = intersect(current, ancestor.box)
    if (current) regions.push({ basis, clip: ancestor, box: current })
  }
  return regions
}
