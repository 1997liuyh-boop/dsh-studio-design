/**
 * 像素差异的定位：一个「相似度 0.83」的数字和一张标红的差异图，对不能看图的模型没有用，对能看图的模型也不知道该看哪里。
 * 这里把不一致的像素聚成若干矩形区域（热点），再由审计把区域对应到节点；并把稿面预览、页面实测、差异图拼成一张并排对照图。
 * 纯计算，不依赖浏览器。
 */
import type { Image } from './compare.ts'

/** 一处差异区域：区块内的矩形与其中不一致的像素数。 */
export interface DiffRegion { x: number; y: number; width: number; height: number; mismatched: number }

/**
 * 把不一致像素聚成区域：按 8px 网格统计，不一致像素达到一成的格子算「热」，相邻的热格子（含对角）连成一片。
 * 文字边缘的抗锯齿差异只零星落在格子里，达不到阈值；整块错位、缺元素、颜色不对才会成片。
 * @param mask 每像素一字节，非零表示不一致。
 * @returns 按不一致像素数从多到少排列的区域，最多 max 个。
 */
export function diffRegions(mask: Uint8Array, width: number, height: number, options: { cell?: number; max?: number; minPixels?: number } = {}): DiffRegion[] {
  const cell = options.cell ?? 8, max = options.max ?? 6, minPixels = options.minPixels ?? 48
  const columns = Math.ceil(width / cell), rows = Math.ceil(height / cell)
  if (!columns || !rows) return []
  const counts = new Uint16Array(columns * rows)
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (mask[y * width + x]) counts[Math.floor(y / cell) * columns + Math.floor(x / cell)]! += 1
  const hot = (index: number) => counts[index]! >= Math.max(4, cell * cell * 0.1)
  const visited = new Uint8Array(columns * rows), regions: DiffRegion[] = []
  for (let start = 0; start < counts.length; start += 1) {
    if (visited[start] || !hot(start)) continue
    let left = columns, right = -1, top = rows, bottom = -1, mismatched = 0
    const queue = [start]
    visited[start] = 1
    while (queue.length) {
      const index = queue.pop()!, cx = index % columns, cy = Math.floor(index / columns)
      left = Math.min(left, cx); right = Math.max(right, cx); top = Math.min(top, cy); bottom = Math.max(bottom, cy); mismatched += counts[index]!
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const nx = cx + dx, ny = cy + dy
        if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue
        const next = ny * columns + nx
        if (!visited[next] && hot(next)) { visited[next] = 1; queue.push(next) }
      }
    }
    if (mismatched < minPixels) continue
    const x = left * cell, y = top * cell
    regions.push({ x, y, width: Math.min(width, (right + 1) * cell) - x, height: Math.min(height, (bottom + 1) * cell) - y, mismatched })
  }
  return regions.sort((a, b) => b.mismatched - a.mismatched).slice(0, max)
}

/** 两个矩形的交叠面积。 */
export function intersection(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

/**
 * 落在一处差异区域里的节点：交叠面积占区域三成以上、或占节点自身一半以上的算；面积最小（最具体）的排前面。
 * @param nodes 节点 ID → 相对区块根的矩形。
 */
export function nodesIn(region: DiffRegion, nodes: ReadonlyMap<string, { x: number; y: number; width: number; height: number }>, limit = 3): string[] {
  const area = region.width * region.height
  const hits: { id: string; area: number }[] = []
  for (const [id, rect] of nodes) {
    const own = rect.width * rect.height
    if (own <= 0) continue
    const shared = intersection(region, rect)
    if (shared >= area * 0.3 || shared >= own * 0.5) hits.push({ id, area: own })
  }
  return hits.sort((a, b) => a.area - b.area).slice(0, limit).map(hit => hit.id)
}

/**
 * 并排对照图：左稿面预览、中页面实测、右差异（不一致标红），之间留白；高度不同的按顶对齐，空处为白色。
 * 预览图与实测图宽度不同时各自保持原尺寸，不缩放，便于看出尺寸本身的差别。
 */
export function sideBySide(design: Image, actual: Image, diff: Image, gutter = 12): Image {
  const panels = [design, actual, diff]
  const width = panels.reduce((sum, panel) => sum + panel.width, 0) + gutter * (panels.length - 1), height = Math.max(...panels.map(panel => panel.height))
  const data = new Uint8Array(width * height * 4).fill(255)
  let offset = 0
  for (const panel of panels) {
    for (let y = 0; y < panel.height; y += 1) for (let x = 0; x < panel.width; x += 1) {
      const from = (y * panel.width + x) * 4, to = (y * width + offset + x) * 4, alpha = panel.data[from + 3]! / 255
      // 透明像素与白底混合，三栏底色一致。
      for (let channel = 0; channel < 3; channel += 1) data[to + channel] = Math.round(panel.data[from + channel]! * alpha + 255 * (1 - alpha))
    }
    offset += panel.width + gutter
  }
  return { width, height, data }
}
