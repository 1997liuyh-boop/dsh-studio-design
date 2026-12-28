/** 只根据首图分区。这里不能读取设计树、导出 HTML 或页面骨架。 */
import type { Image } from './compare.ts'
import type { DesignTreeNode } from './designDsl.ts'
import { commonGap } from './layoutPlan.ts'
import { skeletonHtml, skeletonVue, type SkeletonElement } from './layoutSkeleton.ts'

interface Tile { x: number; y: number; width: number; height: number; color: string; coverage: number }
interface Band { y: number; height: number; tiles: Tile[] }
export interface VisualDraft {
  width: number
  height: number
  background: string
  palette: string[]
  bands: Band[]
}

export interface VisualPlan {
  referenceHash: string
  white: string
  style: string
  framework: string
  data: string
  report: string
  bands: number
  palette: string[]
  matched: number
  decisions: string[]
}

const hex = (color: number) => '#' + color.toString(16).padStart(6, '0').toUpperCase()
const px = (n: number) => n + 'px'

/** 合并相邻笔画，避免把单个字的笔画当作多列。 */
function ranges(counts: Uint32Array, threshold: number, gap: number) {
  const spans: { start: number; end: number }[] = []
  for (let i = 0; i < counts.length; i++) {
    if (counts[i]! < threshold) continue
    const last = spans.at(-1)
    if (last && i - last.end < gap) last.end = i + 1
    else spans.push({ start: i, end: i + 1 })
  }
  return spans
}

export function analyzeImage({ width, height, data }: Image): VisualDraft {
  const rgb = (x: number, y: number) => {
    const i = (y * width + x) * 4, alpha = data[i + 3]! / 255
    const channel = (k: number) => Math.round(255 + (data[i + k]! - 255) * alpha)
    return (channel(0) << 16) | (channel(1) << 8) | channel(2)
  }
  const rank = (counts: Map<number, number>) => [...counts].sort((a, b) => b[1] - a[1])
  const add = (counts: Map<number, number>, color: number) => counts.set(color, (counts.get(color) ?? 0) + 1)
  const edges = new Map<number, number>(), colors = new Map<number, number>()
  const step = Math.max(1, Math.ceil(Math.sqrt(width * height / 60000)))
  for (let y = 0; y < height; y += step) {
    add(edges, rgb(0, y))
    add(edges, rgb(width - 1, y))
    for (let x = 0; x < width; x += step) add(colors, rgb(x, y))
  }
  const bg = rank(edges)[0]![0]
  const distance = (a: number, b: number) => Math.abs((a >> 16) - (b >> 16)) + Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) + Math.abs((a & 255) - (b & 255))
  const foreground = (color: number) => distance(color, bg) > 18
  const rows = new Uint32Array(height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (foreground(rgb(x, y))) rows[y]++
  // 通栏标题与横幅之间可能没有留白，连续的大面积换色也可作为边界。
  const sections: { start: number; end: number }[] = []
  for (const span of ranges(rows, Math.max(1, Math.ceil(width / 500)), 3)) {
    let start = span.start
    for (let y = start + 1; y < span.end; y++) {
      if (y - start < 4 || span.end - y < 4 || rows[y]! < width * 0.8 || rows[y - 1]! < width * 0.8) continue
      let changed = 0
      for (let i = 0; i < 16; i++) {
        const x = Math.floor((i + 0.5) * width / 16)
        if (distance(rgb(x, y), rgb(x, y - 1)) > 96) changed++
      }
      if (changed < 14) continue
      sections.push({ start, end: y })
      start = y
    }
    sections.push({ start, end: span.end })
  }
  const bands: Band[] = []
  for (const { start: y, end } of sections.slice(0, 240)) {
    const cols = new Uint32Array(width)
    for (let j = y; j < end; j++) for (let x = 0; x < width; x++) if (foreground(rgb(x, j))) cols[x]++
    const spans = ranges(cols, 1, Math.max(4, Math.round(width / 100)))
    if (!spans.length) continue
    // 密集小段通常是文字，保留一整行。
    const groups = spans.length > 8 ? [{ start: spans[0]!.start, end: spans.at(-1)!.end }] : spans
    const tiles = groups.map(({ start: x, end: right }) => {
      const counts = new Map<number, number>()
      let total = 0
      for (let j = y; j < end; j += step) for (let i = x; i < right; i += step) {
        const color = rgb(i, j)
        if (foreground(color)) add(counts, color)
        total++
      }
      const [color, count] = rank(counts)[0] ?? [bg, 0]
      return { x, y, width: right - x, height: end - y, color: hex(color), coverage: Math.round(count / total * 100) }
    })
    bands.push({ y, height: end - y, tiles })
  }
  return { width, height, background: hex(bg), palette: rank(colors).slice(0, 8).map(([color]) => hex(color)), bands }
}

/** 白模与基本样式稿共享同一套流式结构，比例占位只用于草图。 */
export function draftFiles(draft: VisualDraft) {
  const layout = (white: boolean): SkeletonElement => {
    const page: SkeletonElement = { tag: 'main', decls: [['display', 'flex'], ['flex-direction', 'column'], ['max-width', px(draft.width)], ['margin-left', 'auto'], ['margin-right', 'auto'], ['background', white ? '#ffffff' : draft.background]], children: [] }
    let previous = 0
    for (const { y, height, tiles } of draft.bands) {
      const last = tiles.at(-1)!
      const gaps = tiles.slice(1).map((tile, i) => tile.x - tiles[i]!.x - tiles[i]!.width)
      const gap = Math.min(...gaps, draft.width)
      const row: SkeletonElement = { tag: 'section', decls: [['display', 'flex'], ['margin-top', px(y - previous)], ['padding-left', px(tiles[0]!.x)], ['padding-right', px(draft.width - last.x - last.width)]], children: [] }
      if (gaps.length) row.decls.push(['gap', px(gap)])
      for (const [i, tile] of tiles.entries()) {
        const box: SkeletonElement = { tag: 'div', decls: [['flex', tile.width + ' 1 0%'], ['aspect-ratio', tile.width + '/' + height], ['background', white ? '#e2e8f0' : tile.color]], children: [] }
        if (i && gaps[i - 1]! > gap) box.decls.push(['margin-left', px(gaps[i - 1]! - gap)])
        row.children.push(box)
      }
      page.children.push(row)
      previous = y + height
    }
    page.decls.push(['padding-bottom', px(draft.height - previous)])
    return page
  }
  const style = layout(false)
  return { white: skeletonHtml(layout(true)), style: skeletonHtml(style), framework: skeletonVue(style, px).replace(/^[\s\S]*?<template>/, '<!-- 首图布局草稿，比例占位在取得内容后移除 -->\n<template>') }
}

/** 只校正定尺寸、起始边对齐的单行或单列。居中、滚动溢出或截图取整产生的空白不能当成内边距。 */
function measuredPadding(node: DesignTreeNode, items: Tile[], row: boolean) {
  const flex = node.flex!
  if (flex.mainSizing !== 'fixed' || flex.crossSizing !== 'fixed') return
  if (flex.justifyContent && flex.justifyContent !== 'flex-start') return
  if (flex.alignItems && flex.alignItems !== 'flex-start' && flex.alignItems !== 'stretch') return
  const first = items[0]!, last = items.at(-1)!
  if (!items.every(item => row ? item.height === first.height : item.width === first.width)) return
  const { x, y, width, height } = node.box
  const sides = [first.y - y, x + width - last.x - last.width, y + height - last.y - last.height, first.x - x]
  if (sides.some(value => !Number.isInteger(value) || value < 0)) return
  const declared = String(flex.padding ?? '0').trim().split(/\s+/)
  if (!declared.every(value => /^(?:0|\d+(?:\.\d+)?px)$/.test(value))) return
  const [top, right = top, bottom = top, left = right] = declared.map(parseFloat)
  // 末尾还没排满时，空余空间不一定是内边距。
  if (top === sides[0] && left === sides[3] && right! <= sides[1]! && bottom! <= sides[2]!) return
  return sides.map(px).join(' ')
}

/** 用独立识别的可见边界核对节点。只有整组都吻合且间距一致，才校正旧的自动布局声明。 */
export function reconcileDraft(draft: VisualDraft, root: DesignTreeNode) {
  const flexibleRows: string[] = []
  const evidence: { node: string; tile: Tile; fill?: string }[] = []
  const decisions: string[] = [], matches = new Map<DesignTreeNode, Tile>()
  if (draft.width !== root.box.width || draft.height !== root.box.height) {
    return { matched: 0, flexibleRows, decisions: ['截图与设计树尺寸不一致，保留原始数据，复核画板与截图范围。'] }
  }
  const tiles = draft.bands.flatMap(band => band.tiles)
  function visit(node: DesignTreeNode) {
    const { x, y, width, height } = node.box
    const children = node.children ?? []
    for (const child of children) visit(child)
    if (node.rotate || node.mirror || node.approximate || node.mask || node.kind === 'text') return
    const tile = tiles.find(t => Math.abs(t.x - x) <= 1 && Math.abs(t.y - y) <= 1 && Math.abs(t.width - width) <= 1 && Math.abs(t.height - height) <= 1)
    if (tile) {
      matches.set(node, tile)
      evidence.push({ node: node.id, tile, fill: node.fill })
      if (tile.coverage >= 70 && node.fill && /^#[\da-f]{6}$/i.test(node.fill) && node.fill.toUpperCase() !== tile.color) {
        decisions.push(node.id + ' 底色声明 ' + node.fill + '，首图主色 ' + tile.color + '。检查覆盖层与透明度，保留原填充等待渲染复核。')
      }
    }
    // 抗锯齿和取整带来的一像素偏差可作参考，不能据此把不同宽度的列改成等分。
    if (children.length < 2 || !children.every(child => {
      const tile = matches.get(child), box = child.box
      return tile && tile.x === box.x && tile.y === box.y && tile.width === box.width && tile.height === box.height
        && box.x >= x && box.y >= y && box.x + box.width <= x + width && box.y + box.height <= y + height
    })) return
    const items = children.map(child => matches.get(child)!)
    const row = items.every(item => item.y === items[0]!.y)
    if (!row && !items.every(item => item.x === items[0]!.x)) return
    // 导出顺序可能是图层堆叠顺序。只按画面位置计算间距，保留设计树原顺序。
    items.sort((a, b) => row ? a.x - b.x : a.y - b.y)
    const spacing = commonGap(items.slice(1).map((item, i) => row ? item.x - items[i]!.x - items[i]!.width : item.y - items[i]!.y - items[i]!.height))
    if (spacing === undefined) return
    const direction = row ? 'row' : 'column', gap = px(spacing)
    const flex = node.flex
    if ((flex?.flexWrap && flex.flexWrap !== 'nowrap') || String(flex?.justifyContent).startsWith('space-')) return
    if (row && items.every(item => item.width === items[0]!.width)) flexibleRows.push(node.id)
    if (!flex) {
      decisions.push(node.id + ' 首图与子项边界吻合，建议使用 ' + (row ? '横排' : '纵排') + '，间距 ' + gap + '。')
      return
    }
    const padding = measuredPadding(node, items, row)
    const next = { ...flex }
    if ((flex.flexDirection ?? 'row') !== direction || (flex.gap ?? '0px') !== gap) {
      decisions.push(node.id + ' 原布局 ' + (flex.flexDirection ?? 'row') + ' / ' + (flex.gap ?? '0') + '，首图与子项边界一致，改用 flex ' + direction + ' / gap ' + gap + '。')
      next.flexDirection = direction
      next.gap = gap
    }
    if (padding) {
      decisions.push(node.id + ' 首图与全部子项边界一致，内边距从 ' + (flex.padding ?? '0') + ' 校正为 ' + padding + '。')
      next.padding = padding
    }
    node.flex = next
  }
  visit(root)
  if (!matches.size) decisions.push('没有可独立确认的区块边界，按内容推断文档流，逐区复核渲染差异。')
  return { matched: matches.size, flexibleRows, decisions, evidence }
}
