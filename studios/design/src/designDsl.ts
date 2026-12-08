/**
 * 设计数据（DSL）：MasterGo 的节点数据接口返回的整棵节点树。
 * 它比 HTML 导出完整得多——每个节点都有盒子，文字描边、描边的内外对齐、蒙版、翻转、混合模式、原图地址都在；
 * 但原样体积很大（一张活动页一兆多，八成是矢量路径数据），不能整份交给模型。
 * 这里把它解析成工作室自己的设计树：算出整页绝对包围盒，把纯矢量子树折成一个节点，样式换成可以直接写 CSS 的值，
 * 再合并进规格表、写出一份精简的设计树文件。纯计算，不依赖浏览器与文件系统。
 */
import { inferLayout } from './layoutPlan.ts'
import type { Box } from './geometry.ts'
import { normalizeColor, type NodeSpec } from './spec.ts'

/** 接口返回的原始节点；只声明用到的字段。 */
export interface RawNode {
  id: string; name?: string; type: string
  layoutStyle?: { width?: number; height?: number; relativeX?: number; relativeY?: number; rotate?: number; rotateX?: number; rotateY?: number; flipV?: boolean; flipH?: boolean; minWidth?: number; maxWidth?: number; minHeight?: number; maxHeight?: number }
  fill?: string; strokeColor?: string; strokeWidth?: string | number; strokeAlign?: string; strokeType?: string
  text?: { text?: string; font?: string }[]; textColor?: { start?: number; end?: number; color?: string }[]; textAlign?: string
  borderRadius?: string; opacity?: number; blendMode?: string; mask?: string; effect?: string
  /** 蒙版形状自己是否也画出来：轮廓蒙版为 true，透明度蒙版没有这个字段。 */
  maskVisible?: boolean
  /** 文字的排版方式：single-line 单行（宽度随文字），其余为定宽换行。 */
  textMode?: string
  componentId?: string; componentInfo?: { name?: string; componentSetName?: string }
  flexContainerInfo?: Record<string, unknown>
  /** 自动布局子项：STRETCH 表示交叉轴拉满，flexGrow 为 1 表示主轴占满剩余空间。 */
  alignSelf?: string; flexGrow?: number
  /** 节点在一个被整体缩放过的组件实例里：盒子已经换算好，字号、行高、描边宽度还要乘这个比例（由 Magic 预读写入）。 */
  _scale?: number
  /** 矢量路径数据；编组被合并成一个矢量时，路径直接挂在编组节点上。 */
  path?: unknown[]
  /** 服务端已经把这个编组合并成一张图：没有子节点，路径挂在它自己身上。 */
  _mergedVector?: boolean
  children?: RawNode[]
}
export interface RawDsl { styles: Record<string, { value?: unknown; token?: string }>; nodes: RawNode[] }

/** 文字的一段：同一段内字体、字号、颜色相同。 */
export interface TextRun { text: string; family?: string; size?: number; weight?: number; lineHeight?: string; letterSpacing?: string; color?: string }
/** 描边：稿面的描边不占布局，align 说明它画在边缘的内侧、外侧还是居中。 */
export interface Stroke { width: number; align: 'inside' | 'outside' | 'center'; color?: string; dashed?: true }

/** 稿面写的最小 / 最大尺寸，设计稿像素。 */
export interface SizeLimits { minWidth?: number; maxWidth?: number; minHeight?: number; maxHeight?: number }

export interface DesignTreeNode {
  id: string
  name: string
  /** frame / group / instance / component / text / image / shape / vector。 */
  kind: 'frame' | 'group' | 'instance' | 'component' | 'text' | 'image' | 'shape' | 'vector'
  /** 整页绝对包围盒（旋转后的外接矩形），坐标相对设计稿根节点左上角。 */
  box: Box
  parent?: string
  /** 旋转角度（deg）。 */
  rotate?: number
  /** 带旋转的节点在旋转之前的盒子（整页坐标）：由 CSS 来旋转时元素按它定位与定尺寸，绕中心转过去正好落在 box 上。 */
  natural?: Box
  /** 镜像翻转。 */
  mirror?: true
  /** 祖先带旋转或翻转：盒子按未变换的局部坐标累加得到，只是近似。 */
  approximate?: true
  text?: string
  /** 文字的水平对齐：center / right / justify；左对齐不写（稿面明确标了左对齐的记在 textLeft）。 */
  textAlign?: string
  /** 稿面明确标了左对齐：父容器把它居中摆放时，行内的文字仍然靠左，不能推断成居中。 */
  textLeft?: true
  /** 文字盒子的尺寸模式：auto-width = 宽度随文字（单行）；auto-height = 定宽、高度随行数；其余是定宽定高。 */
  textMode?: string
  runs?: TextRun[]
  /** 填充：颜色、渐变的 CSS 写法；图片填充见 image。 */
  fill?: string
  /** 图片填充的原图地址。 */
  image?: string
  stroke?: Stroke
  radius?: string
  opacity?: number
  blend?: string
  /** 这个节点是蒙版形状：它的同级后续节点被它裁切。 */
  mask?: string
  /** 椭圆 / 正圆图形（设计数据里的类型是椭圆）：当蒙版或色块用时圆角是 50%。 */
  ellipse?: true
  /** 单条路径的填充色（没有就取描边色）：宽或高不足 1 像素的线导出的图形文件画不出来，要用这个颜色画成色条。 */
  ink?: string
  /** 阴影等效果的 CSS 写法。 */
  effects?: string[]
  /** 组件实例对应的组件。 */
  component?: { id?: string; name?: string }
  flex?: Record<string, unknown>
  /** 自动布局子项：主轴上占满父容器剩下的空间（稿面的「填充容器」）。 */
  grow?: true
  /** 稿面给这个节点写的最小 / 最大尺寸（按钮的最小宽度、一栏的最小高度、卡片的最大宽度）。 */
  limits?: SizeLimits
  /** 纯矢量子树已折成这一个节点，里面有多少个原始节点。 */
  collapsed?: number
  children?: DesignTreeNode[]
}

const round1 = (value: number) => Math.round(value * 10) / 10
const number = (value: unknown): number | undefined => { const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? '')); return Number.isFinite(parsed) ? parsed : undefined }

/** 解析接口返回体：节点树可能直接在顶层，也可能包在 dsl 字段里。解析不了返回 undefined。 */
export function parseDsl(text: string): RawDsl | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch (error) { return undefined }
  const candidates = [value, (value as { dsl?: unknown } | null)?.dsl, (value as { data?: unknown } | null)?.data, (value as { data?: { dsl?: unknown } } | null)?.data?.dsl]
  for (const candidate of candidates) {
    const dsl = candidate as RawDsl | undefined
    if (dsl && Array.isArray(dsl.nodes) && dsl.nodes.length && typeof dsl.nodes[0]?.id === 'string') return { styles: dsl.styles ?? {}, nodes: dsl.nodes }
  }
  return undefined
}

const isVectorType = (type: string) => type === 'PATH' || type.startsWith('SVG')

/**
 * 「纯矢量子树」的判定：里面只有路径和不带图片的形状，没有文字、位图和组件实例，而且至少有一条路径。
 * 设计工具把这样的编组导出成一张图形文件；只由矩形拼成的编组不算（那是 CSS 写得出来的色块）。
 * 设计树与合成导出结构用同一个判定，两边认出的矢量节点才对得上。
 */
export function vectorClassifier(styles: RawDsl['styles']): { vectorNode(node: RawNode): boolean; pureVector(node: RawNode): boolean } {
  const vectorNode = (node: RawNode) => isVectorType(node.type) || (Array.isArray(node.path) && node.path.length > 0 && node.type !== 'TEXT')
  const drawable = (node: RawNode): boolean => vectorNode(node) || (node.type === 'LAYER' && !paint(styles, node.fill).image && !node.children?.length)
    || ((node.type === 'GROUP' || node.type === 'FRAME') && !node.flexContainerInfo && !!node.children?.length && node.children.every(drawable))
  const hasPath = (node: RawNode): boolean => vectorNode(node) || (node.children ?? []).some(hasPath)
  const pureVector = (node: RawNode): boolean => vectorNode(node) || ((node.type === 'GROUP' || node.type === 'FRAME') && drawable(node) && hasPath(node))
  return { vectorNode, pureVector }
}

/** 样式表里的一项填充：颜色或渐变返回 CSS 写法，图片返回地址。 */
export function paint(styles: RawDsl['styles'], key: string | undefined): { css?: string; image?: string } {
  const value = key ? styles[key]?.value : undefined
  const first = Array.isArray(value) ? value[0] : undefined
  if (typeof first === 'string') return { css: first }
  if (first && typeof first === 'object' && typeof (first as { url?: unknown }).url === 'string') return { image: (first as { url: string }).url }
  return {}
}

/**
 * 把原始节点树变成设计树。
 * @returns root 是请求的那个图层（坐标原点）；nodes 按节点 ID 索引全部节点，含被折叠的矢量子树内部节点（它们指向折叠后的那个节点）。
 */
export function designTree(raw: RawDsl): { root: DesignTreeNode; nodes: Map<string, DesignTreeNode>; total: number } {
  const nodes = new Map<string, DesignTreeNode>()
  let total = 0
  const { pureVector } = vectorClassifier(raw.styles)
  const count = (node: RawNode): number => 1 + (node.children ?? []).reduce((sum, child) => sum + count(child), 0)
  const build = (node: RawNode, origin: { x: number; y: number }, parent: DesignTreeNode | undefined, transformed: boolean, isRoot: boolean): DesignTreeNode => {
    total += 1
    const layout = node.layoutStyle ?? {}
    // 接口不返回恰好等于 1 的宽高：35 条细线叠成的 69 高纹理（间距 1、起点依次差 2），每条都没有 height；全部稿子里也找不到一个写着 1 的宽或高。
    // 只缺一个时按 1 处理，否则这些 1 像素的线、分隔线都成了 0 厚度，画不出来。两个都缺的仍按没有尺寸。
    const width = layout.width ?? (layout.height != null ? 1 : 0), height = layout.height ?? (layout.width != null ? 1 : 0)
    const x = isRoot ? 0 : origin.x + (layout.relativeX ?? 0), y = isRoot ? 0 : origin.y + (layout.relativeY ?? 0)
    const rotate = layout.rotate ? ((layout.rotate % 360) + 360) % 360 : 0
    const mirror = !!(layout.rotateX || layout.rotateY)
    // 旋转绕中心：外接矩形的中心不变，宽高按角度重算。
    const angle = rotate * Math.PI / 180
    const boxWidth = Math.abs(width * Math.cos(angle)) + Math.abs(height * Math.sin(angle)), boxHeight = Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle))
    const box = { x: round1(x + width / 2 - boxWidth / 2), y: round1(y + height / 2 - boxHeight / 2), width: round1(boxWidth), height: round1(boxHeight) }
    const filled = paint(raw.styles, node.fill)
    const kind: DesignTreeNode['kind'] = node.type === 'TEXT' ? 'text' : node.type === 'INSTANCE' ? 'instance' : node.type === 'COMPONENT' ? 'component' : pureVector(node) ? 'vector' : filled.image ? 'image' : node.type === 'FRAME' ? 'frame' : node.type === 'GROUP' ? 'group' : 'shape'
    const result: DesignTreeNode = { id: node.id, name: node.name ?? node.type, kind, box, ...(parent ? { parent: parent.id } : {}) }
    if (rotate) { result.rotate = round1(rotate); result.natural = { x: round1(x), y: round1(y), width: round1(width), height: round1(height) } }
    if (mirror) result.mirror = true
    if (transformed) result.approximate = true
    if (filled.css && kind !== 'text') result.fill = filled.css
    if (filled.image) result.image = filled.image
    const scale = node._scale && node._scale > 0 ? node._scale : 1
    const scaled = (value: number) => Math.round(value * scale * 100) / 100
    // 稿面写的最小 / 最大尺寸。被整体缩放过的实例里这些数还是组件原来的、旋转过的节点宽高对不上外接矩形：都不取。
    if (scale === 1 && !rotate) {
      const limits: SizeLimits = {}
      for (const key of ['minWidth', 'maxWidth', 'minHeight', 'maxHeight'] as const) { const value = number(layout[key]); if (value !== undefined && value > 0) limits[key] = round1(value) }
      if (Object.keys(limits).length) result.limits = limits
    }
    const rawStroke = number(node.strokeWidth)
    const strokeWidth = rawStroke === undefined ? undefined : scaled(rawStroke)
    if (node.strokeColor && strokeWidth) {
      const align = node.strokeAlign === 'inside' || node.strokeAlign === 'outside' ? node.strokeAlign : 'center'
      result.stroke = { width: strokeWidth, align, ...(paint(raw.styles, node.strokeColor).css ? { color: paint(raw.styles, node.strokeColor).css } : {}), ...(node.strokeType && node.strokeType !== 'solid' ? { dashed: true as const } : {}) }
    }
    if (node.borderRadius) result.radius = node.borderRadius
    if (node.opacity !== undefined && node.opacity < 0.995) result.opacity = Math.round(node.opacity * 100) / 100
    if (node.blendMode) result.blend = node.blendMode
    if (node.mask) result.mask = node.mask
    if (/ELLIPSE/i.test(node.type)) result.ellipse = true
    if (kind === 'vector' && !node.children?.length) { const ink = paint(raw.styles, (node.path as { fill?: string }[] | undefined)?.[0]?.fill).css ?? filled.css ?? paint(raw.styles, node.strokeColor).css; if (ink) result.ink = ink }
    const effects = node.effect ? raw.styles[node.effect]?.value : undefined
    if (Array.isArray(effects) && effects.length) result.effects = effects.filter((item): item is string => typeof item === 'string')
    if (node.componentId || node.componentInfo?.name) result.component = { ...(node.componentId ? { id: node.componentId } : {}), ...(node.componentInfo?.name ? { name: node.componentInfo.name } : {}) }
    if (node.flexContainerInfo) result.flex = node.flexContainerInfo
    if (node.flexGrow) result.grow = true
    if (node.type === 'TEXT') {
      let offset = 0
      result.runs = (node.text ?? []).map(run => {
        const text = run.text ?? '', font = (run.font ? raw.styles[run.font]?.value : undefined) as { family?: string; size?: number; weight?: string | number; lineHeight?: string; letterSpacing?: string } | undefined
        const colored = (node.textColor ?? []).find(item => offset >= (item.start ?? 0) && offset < (item.end ?? Infinity)) ?? node.textColor?.[0]
        offset += text.length
        const color = paint(raw.styles, colored?.color).css
        const statedLine = font?.lineHeight && font.lineHeight !== 'auto' ? (scale !== 1 && /^[\d.]+$/.test(String(font.lineHeight)) ? String(scaled(Number(font.lineHeight))) : String(font.lineHeight)) : undefined
        // 设计数据里的行高偶尔是坏值：-1，或 26 号字写着 185 而文字盒子只有 36 高。照写会把一行字撑成一两百像素高，这种值当作没写。
        const lineNumber = statedLine !== undefined && /^-?[\d.]+(px)?$/.test(statedLine) ? parseFloat(statedLine) : undefined, fontSize = font?.size ? scaled(font.size) : 0
        const lineHeight = lineNumber !== undefined && (lineNumber <= 0 || (fontSize > 0 && lineNumber > fontSize * 3 && height < lineNumber * 0.9)) ? undefined : statedLine
        return { text, ...(font?.family ? { family: font.family } : {}), ...(font?.size ? { size: scaled(font.size) } : {}), ...(number(font?.weight) ? { weight: number(font?.weight) } : {}), ...(lineHeight ? { lineHeight } : {}), ...(font?.letterSpacing && font.letterSpacing !== 'auto' ? { letterSpacing: String(font.letterSpacing) } : {}), ...(color ? { color } : {}) }
      })
      result.text = result.runs.map(run => run.text).join('')
      if (node.textAlign && node.textAlign !== 'left') result.textAlign = node.textAlign
      else if (node.textAlign === 'left') result.textLeft = true
      if (node.textMode) result.textMode = node.textMode
    }
    nodes.set(node.id, result)
    if (kind === 'vector') {
      // 纯矢量子树：实现时就是一张图形文件，内部节点不展开；它们的 ID 仍然指回这个节点，便于按 ID 查盒子。
      const inside = count(node) - 1
      if (inside) result.collapsed = inside
      const alias = (child: RawNode) => { total += 1; if (!nodes.has(child.id)) nodes.set(child.id, result); (child.children ?? []).forEach(alias) }
      ;(node.children ?? []).forEach(alias)
    } else if (node.children?.length) {
      result.children = node.children.map(child => build(child, { x, y }, result, transformed || !!rotate || mirror, false))
      // 自动布局里没有坐标的子项（接口对个别旋转过的实例不给 relativeX / relativeY）：它不在父容器左上角，而是排在前后两项之间。
      // 按图层顺序取相邻两项的空当居中摆放，交叉轴跟着相邻项居中；没有它，这一项会被当成排在最前面，后面的内容全部错位。
      if (node.flexContainerInfo && !rotate && !mirror) for (const [order, child] of node.children.entries()) {
        if (child.layoutStyle?.relativeX != null && child.layoutStyle?.relativeY != null) continue
        const known = (index: number) => { const other = node.children![index]; return other && other.layoutStyle?.relativeX != null && other.layoutStyle?.relativeY != null ? result.children![index] : undefined }
        const before = known(order - 1), after = known(order + 1), target = result.children[order]!, column = node.flexContainerInfo.flexDirection === 'column'
        if (!before && !after) continue
        const start = (item: DesignTreeNode) => column ? item.box.y : item.box.x, size = (item: DesignTreeNode) => column ? item.box.height : item.box.width
        const middle = before && after ? (start(before) + size(before) + start(after)) / 2 : before ? start(before) + size(before) + size(target) / 2 : start(after!) - size(target) / 2
        const mate = (before ?? after)!, crossMiddle = column ? mate.box.x + mate.box.width / 2 : mate.box.y + mate.box.height / 2
        const moveX = round1(column ? crossMiddle - target.box.width / 2 - target.box.x : middle - target.box.width / 2 - target.box.x), moveY = round1(column ? middle - target.box.height / 2 - target.box.y : crossMiddle - target.box.height / 2 - target.box.y)
        const move = (item: DesignTreeNode) => { item.box = { ...item.box, x: round1(item.box.x + moveX), y: round1(item.box.y + moveY) }; if (item.natural) item.natural = { ...item.natural, x: round1(item.natural.x + moveX), y: round1(item.natural.y + moveY) }; for (const inner of item.children ?? []) move(inner) }
        move(target)
      }
    }
    return result
  }
  const root = build(raw.nodes[0]!, { x: 0, y: 0 }, undefined, false, true)
  return { root, nodes, total }
}

/** 节点 ID → 整页绝对盒子。近似的盒子（祖先带变换）不给，免得用错。 */
export function treeBoxes(nodes: ReadonlyMap<string, DesignTreeNode>): Map<string, Box> {
  const boxes = new Map<string, Box>()
  for (const [id, node] of nodes) if (node.id === id && !node.approximate) boxes.set(id, node.box)
  return boxes
}

/** 一个蒙版组里的蒙版形状：同一父节点下带 mask 标记的那个子节点。 */
export function maskOf(group: DesignTreeNode): DesignTreeNode | undefined {
  return group.children?.find(child => child.mask)
}

/**
 * 蒙版形状能不能用 CSS 还原：矩形（可带圆角）和正圆可以，任意路径不行。
 * 拿图片当蒙版的（按图片的透明度裁出一个轮廓：水印、图标剪影）和转过角度的蒙版同样裁不出来——当成矩形的话，被裁的色块会整块露出来。
 */
export function maskShape(mask: DesignTreeNode): 'rect' | 'ellipse' | 'path' {
  if (mask.kind === 'image' || (mask.rotate !== undefined && Math.abs(mask.rotate % 90) > 0.5 && Math.abs(mask.rotate % 90) < 89.5)) return 'path'
  if (mask.kind === 'vector') return (mask.ellipse || /ellipse|圆/i.test(mask.name)) && Math.abs(mask.box.width - mask.box.height) < 1 ? 'ellipse' : 'path'
  return 'rect'
}

/**
 * 把设计树里导出结构没有的信息并进规格表：整页盒子、文字描边、描边的内外对齐、蒙版、翻转。
 * 规格表仍是审计逐项核对的依据，这里只补字段，不改已有的取值。
 */
export function mergeTreeIntoSpec(specs: readonly (NodeSpec[] | undefined)[], nodes: ReadonlyMap<string, DesignTreeNode>): number {
  let merged = 0
  for (const spec of specs) for (const item of spec ?? []) {
    const node = nodes.get(item.id)
    if (!node || node.id !== item.id) continue
    merged += 1
    if (!node.approximate) item.pageBox = [node.box.x, node.box.y, node.box.width, node.box.height]
    if (node.stroke) {
      const color = normalizeColor(node.stroke.color) ?? node.stroke.color
      if (node.kind === 'text') item.textStroke = { width: node.stroke.width, align: node.stroke.align, ...(color ? { color } : {}) }
      else item.stroke = { width: node.stroke.width, align: node.stroke.align, ...(color ? { color } : {}), ...(node.stroke.dashed ? { dashed: true } : {}) }
    }
    if (node.mirror) item.mirror = true
    // 变换由 CSS 来做的节点：自己带旋转 / 翻转（矢量件除外，它的变换画在文件里），或者在一个带变换的祖先里面。已按可见区改写的位图不算。
    if (!item.flattened && (node.approximate || ((node.rotate || node.mirror) && node.kind !== 'vector'))) item.turned = true
    if (node.blend) item.blend = node.blend
    const mask = maskOf(node)
    if (mask) item.maskedBy = { id: mask.id, shape: maskShape(mask), box: [round1(mask.box.x - node.box.x), round1(mask.box.y - node.box.y), mask.box.width, mask.box.height], ...(mask.radius ? { radius: mask.radius } : {}), ...(mask.fill ? { fill: mask.fill } : {}) }
    if (node.component?.name) item.component = node.component.name
  }
  return merged
}

/**
 * 写给模型看的精简设计树：一个节点一行数组的紧凑结构，矢量子树已折叠并指向导出的图形文件，
 * 同一组件的多个实例只展开第一份，其余只记盒子与文字。
 * @param assets 节点 ID → 导出素材路径（矢量节点对应的图形文件）。
 * @param aliases 节点 ID → 语义别名。
 */
export function compactTree(root: DesignTreeNode, assets: ReadonlyMap<string, string> = new Map(), aliases: ReadonlyMap<string, string> = new Map()): object {
  const expanded = new Map<string, string>()
  const texts = (node: DesignTreeNode): string[] => node.kind === 'text' ? [node.text ?? ''] : (node.children ?? []).flatMap(texts)
  const visit = (node: DesignTreeNode, parent: DesignTreeNode | undefined): Record<string, unknown> => {
    // 盒子相对父节点：写页面时用的就是这组数。
    const box = [round1(node.box.x - (parent?.box.x ?? 0)), round1(node.box.y - (parent?.box.y ?? 0)), node.box.width, node.box.height]
    const out: Record<string, unknown> = { id: node.id, name: node.name, ...(aliases.get(node.id) ? { alias: aliases.get(node.id) } : {}), kind: node.kind, box }
    if (node.rotate) out.rotate = node.rotate
    if (node.mirror) out.mirror = true
    if (node.approximate) out.approximate = true
    if (node.kind === 'text') {
      // 各段样式相同时合成一段，不同才分段列出。
      const runs = node.runs ?? [], style = (run: TextRun) => [run.family, run.size, run.weight, run.lineHeight, run.letterSpacing, run.color].join('|')
      const uniform = runs.every(run => style(run) === style(runs[0]!))
      out.text = node.text
      if (runs.length) out.font = uniform ? (({ text: _text, ...rest }) => rest)(runs[0]!) : runs
    }
    for (const key of ['fill', 'image', 'stroke', 'radius', 'opacity', 'blend', 'mask', 'effects', 'flex'] as const) if (node[key] !== undefined) out[key] = node[key]
    if (node.kind === 'vector') { if (assets.get(node.id)) out.asset = assets.get(node.id); if (node.collapsed) out.collapsed = node.collapsed; return out }
    if (node.kind === 'instance' && node.component?.id) {
      out.component = node.component.name ?? node.component.id
      const first = expanded.get(node.component.id)
      if (first && first !== node.id) { out.sameAs = first; out.texts = texts(node).filter(Boolean); return out }
      expanded.set(node.component.id, node.id)
    }
    // 没开自动布局的容器：按几何关系推断哪些子节点进文档流、哪些是压在下面的图层（见 layoutPlan.ts）。
    const layout = inferLayout(node)
    if (layout) out.layout = layout
    if (node.children?.length) out.children = node.children.map(child => visit(child, node))
    return out
  }
  return visit(root, undefined)
}
