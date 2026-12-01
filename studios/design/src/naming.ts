/**
 * 语义别名：给设计稿里自动命名的图层（「容器 19」「组 129766」「蒙版组 17」「矩形 4065」）起一个看得懂的名字。
 * 设计稿里的图层名改不了，但工作室里到处要用名字——清单、数据异常、整图点名、组件与文件的命名。
 * 自动名既看不出内容，又大量重名（一张活动页里「组」能出现几十次）。别名按「角色 + 主文字」生成，
 * 与原名并存；节点的身份仍是节点 ID，data-design 不受影响。纯计算。
 */
import type { DesignTreeNode } from './designDsl.ts'
import type { Box, Placed } from './geometry.ts'
import type { DesignNode } from './reader.ts'
import { pxValue, rasterFile, styleProperty } from './spec.ts'

/** 起名需要的最少信息：设计树节点和导出结构节点都能转成它。 */
export interface NameSource {
  id?: string
  name?: string
  kind: 'frame' | 'group' | 'instance' | 'component' | 'text' | 'image' | 'shape' | 'vector'
  box?: Box
  /** 文字节点的内容与最大字号。 */
  text?: string
  fontSize?: number
  /** 是蒙版形状，或带描边 / 圆角的胶囊形状。 */
  mask?: boolean
  rounded?: boolean
  children?: NameSource[]
}

export interface Alias { alias: string; role: string }

/** 设计树节点 → 起名用的最少信息。 */
export function sourceFromTree(node: DesignTreeNode): NameSource {
  return {
    id: node.id, name: node.name, kind: node.kind, box: node.box,
    ...(node.kind === 'text' ? { text: node.text, fontSize: Math.max(0, ...(node.runs ?? []).map(run => run.size ?? 0)) } : {}),
    ...(node.mask ? { mask: true } : {}), ...(node.radius || node.stroke ? { rounded: true } : {}),
    ...(node.children?.length ? { children: node.children.map(sourceFromTree) } : {}),
  }
}

/**
 * 导出结构节点 → 起名用的最少信息（没有设计数据时用它）。
 * @param placed 节点在整页里的位置；没有时盒子只带尺寸。
 */
export function sourceFromExport(node: DesignNode, placed?: ReadonlyMap<string, Placed>): NameSource {
  const style = node.style ?? ''
  const children = node.children.map(child => sourceFromExport(child, placed))
  const image = node.tag === 'img' && !!node.src
  const onlyIcon = node.children.length > 0 && node.children.every(child => child.tag === 'img' && !child.id && !rasterFile.test(child.src ?? ''))
  const kind: NameSource['kind'] = image ? (rasterFile.test(node.src!) ? 'image' : 'vector') : node.tag === 'ui-component' ? 'instance' : onlyIcon ? 'vector'
    : node.text && !node.children.some(child => child.id) ? 'text' : !node.children.length ? 'shape' : 'group'
  // 文字写在没有节点 ID 的内层 span 里时，把它们的内容与字号并到这个节点上。
  const inner = (current: DesignNode): { text: string; size: number }[] => [...(current.text ? [{ text: current.text, size: pxValue(styleProperty(current.style ?? '', 'font-size')) ?? 0 }] : []), ...current.children.filter(child => !child.id).flatMap(inner)]
  const parts = kind === 'text' ? inner(node) : []
  const position = node.id ? placed?.get(node.id)?.box : undefined
  const box = position ?? (node.width !== undefined && node.height !== undefined ? { x: 0, y: 0, width: node.width, height: node.height } : undefined)
  return {
    id: node.id, name: node.name, kind, ...(box ? { box } : {}),
    ...(kind === 'text' ? { text: parts.map(part => part.text).join(''), fontSize: Math.max(0, ...parts.map(part => part.size)) } : {}),
    ...(styleProperty(style, 'border-radius') || styleProperty(style, 'border-style') ? { rounded: true } : {}),
    ...(kind !== 'text' && kind !== 'vector' && children.length ? { children } : {}),
  }
}

/** 设计工具自动起的图层名：类型词加序号，或只有类型词。 */
const autoName = /^(?:容器|组|矩形|蒙版组|联集|交集|减去|排除|圆形|椭圆|星形|多边形|直线|箭头|路径|矢量|图层|编组|画板|图片|形状|image|frame|group|rectangle|ellipse|vector|union|subtract|line|layer|polygon|star|mask\s*group)\s*[\d\s()（）拷贝副本copy_-]*$/i

/** 图层名是不是自动生成的（或短到看不出含义）。 */
export function isAutoName(name: string | undefined): boolean {
  const text = (name ?? '').trim()
  return !text || autoName.test(text) || /^\d+$/.test(text)
}

/** 一段文字：内容、字号、盒子，以及它包在几层组件实例里面（券面、图标上的装饰字通常包在实例里）。 */
interface Collected { text: string; size: number; box?: Box; depth?: number }

function textsOf(node: NameSource, out: Collected[] = [], depth = 0): Collected[] {
  if (node.kind === 'text' && node.text?.trim()) out.push({ text: node.text.replace(/\s+/g, ' ').trim(), size: node.fontSize ?? 0, box: node.box, depth })
  for (const child of node.children ?? []) textsOf(child, out, depth + (child.kind === 'instance' || child.kind === 'component' ? 1 : 0))
  return out
}

/** 两个盒子基本叠在同一个位置：交叠面积不小于较小者的六成。 */
function stacked(a: Box, b: Box): boolean {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 && width * height >= Math.min(a.width * a.height, b.width * b.height) * 0.6
}

/**
 * 主文字：先排除纯数字和单个字符（角标数字、图标字），再只看嵌在组件实例里最浅的那一层（包在实例里的多是装饰字），
 * 取字号最大的；字号相同取最先出现的——除非两段文字叠在同一个位置，那是后画的盖住先画的，取后一段。
 */
export function mainText(texts: readonly Collected[]): string | undefined {
  const meaningful = texts.filter(item => item.text.length >= 2 && !/^[\d\s.,:：%+\-/]+$/.test(item.text))
  const candidates = meaningful.length ? meaningful : texts
  const shallow = Math.min(...candidates.map(item => item.depth ?? 0))
  const pool = candidates.filter(item => (item.depth ?? 0) === shallow)
  let best: Collected | undefined
  for (const item of pool) if (!best || item.size > best.size || (item.size === best.size && !!item.box && !!best.box && stacked(item.box, best.box))) best = item
  return best ? best.text.slice(0, 12) : undefined
}

const hasImage = (node: NameSource): boolean => node.kind === 'image' || (node.children ?? []).some(hasImage)
const onlyGraphics = (node: NameSource): boolean => node.kind === 'vector' || node.kind === 'image' || node.kind === 'shape' || ((node.kind === 'group' || node.kind === 'frame') && (node.children ?? []).every(onlyGraphics))

/** 子节点里结构相同的一组（同类型、同子节点数、尺寸相近）至少三个：这是一个列表。 */
function repeated(node: NameSource): number {
  const counts = new Map<string, number>()
  for (const child of node.children ?? []) {
    if (child.kind === 'vector' || child.kind === 'text') continue
    const key = [child.kind, child.children?.length ?? 0, Math.round((child.box?.width ?? 0) / 8), Math.round((child.box?.height ?? 0) / 8)].join('|')
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return Math.max(0, ...counts.values())
}

/**
 * 一个节点的别名。
 * @param page 设计稿根节点的尺寸，用来判断通栏与主视觉。
 */
export function nodeAlias(node: NameSource, page: { width: number; height: number }): Alias {
  const texts = textsOf(node), main = mainText(texts)
  const width = node.box?.width ?? 0, height = node.box?.height ?? 0
  const wide = page.width > 0 && width >= page.width * 0.95
  const quoted = (role: string) => main ? role + '「' + main + '」' : role
  if (node.kind === 'text') return { alias: quoted('文字'), role: 'text' }
  if (node.kind === 'image') return wide ? (height >= Math.min(800, page.height * 0.3) ? { alias: '主视觉背景图', role: 'background' } : { alias: '通栏图片', role: 'image' }) : { alias: '图片', role: 'image' }
  if (node.kind === 'vector' || (onlyGraphics(node) && !texts.length)) {
    if ((node.children ?? []).some(child => child.mask) || node.mask) return { alias: '蒙版图形', role: 'mask-graphic' }
    if (hasImage(node)) return { alias: wide ? '通栏图片' : '图片组', role: 'image' }
    if (node.kind === 'shape') return wide ? { alias: '通栏色块', role: 'band' } : { alias: node.rounded ? '圆角色块' : '色块', role: 'band' }
    return width <= 64 && height <= 64 ? { alias: '小装饰', role: 'decoration' } : { alias: wide ? '通栏装饰' : '装饰图形', role: 'decoration' }
  }
  if (node.kind === 'instance' || node.kind === 'component') {
    const named = !isAutoName(node.name) ? node.name!.trim() : '组件'
    return { alias: main && main !== named ? named + '「' + main + '」' : named, role: 'component' }
  }
  if (!texts.length) return { alias: wide ? '通栏图形组' : '图形组', role: 'decoration' }
  const items = repeated(node)
  if (items >= 3) return { alias: quoted('列表') + '（' + items + ' 项）', role: 'list' }
  const length = texts.reduce((sum, item) => sum + item.text.length, 0)
  if (texts.length === 1 && height > 0 && height <= 110 && length <= 12) return { alias: quoted(node.rounded || (node.children ?? []).some(child => child.rounded) ? '胶囊' : '标签'), role: 'badge' }
  if (texts.length <= 3 && height > 0 && height <= 140 && length <= 40) return { alias: quoted('标题条'), role: 'title' }
  return { alias: quoted('内容区') + '（' + texts.length + ' 段文字）', role: 'section' }
}

/**
 * 给整棵树里自动命名的节点起别名；同一个别名出现多次时按出现顺序加序号。
 * 纯矢量节点的内部不展开；已有含义的图层名不起别名。
 * @returns 节点 ID → 别名。
 */
export function aliasTree(root: NameSource): Map<string, Alias> {
  const page = { width: root.box?.width ?? 0, height: root.box?.height ?? 0 }
  const found: { id: string; alias: Alias }[] = []
  const visit = (node: NameSource, isRoot: boolean) => {
    if (node.id && !isRoot && node.kind !== 'text' && isAutoName(node.name)) found.push({ id: node.id, alias: nodeAlias(node, page) })
    if (node.kind !== 'vector') for (const child of node.children ?? []) visit(child, false)
  }
  visit(root, true)
  const totals = new Map<string, number>()
  for (const item of found) totals.set(item.alias.alias, (totals.get(item.alias.alias) ?? 0) + 1)
  const seen = new Map<string, number>(), result = new Map<string, Alias>()
  for (const item of found) {
    const index = (seen.get(item.alias.alias) ?? 0) + 1
    seen.set(item.alias.alias, index)
    result.set(item.id, (totals.get(item.alias.alias) ?? 0) > 1 ? { alias: item.alias.alias + ' ' + index, role: item.alias.role } : item.alias)
  }
  return result
}
