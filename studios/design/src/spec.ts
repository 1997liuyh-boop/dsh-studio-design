/**
 * 节点规格：预读时从导出 HTML 的内联样式抽取尺寸、字号、颜色等可测量字段，
 * 写进 manifest 的 blocks[].spec，供几何与像素审计逐项比对。只保留有文字、背景、描边、
 * 圆角、图片或显式定位的节点，控制清单体积。
 */
import type { DesignNode } from './reader.ts'

export interface NodeSpec {
  id: string
  name?: string
  tag: string
  /** 直接文字内容（折叠空白，最长 120 字）。 */
  text?: string
  /** 自身或子树含文字：文字宽度随字体变化，比对尺寸时需要区别对待。 */
  textual?: true
  width?: number
  height?: number
  /** 导出 HTML 里显式的 left / top（相对父节点），flex 布局的子节点没有。 */
  left?: number
  top?: number
  fontSize?: number
  lineHeight?: number
  fontWeight?: number
  fontFamily?: string
  /** 颜色统一为小写 #rrggbb，带透明度时为 #rrggbbaa。 */
  color?: string
  background?: string
  /** 四角圆角 [左上, 右上, 右下, 左下]，单位 px。 */
  radius?: [number, number, number, number]
  /** 描边宽度与颜色，只在 border-style 不为 none 时记录。 */
  border?: { width: number; color?: string }
  /**
   * 宽高的取值方式（取自导出 HTML 的自动布局）：hug = 由内容与内边距撑开（导出里不写宽 / 高），
   * fixed = 稿面写死的尺寸，fill = 占满父容器（flex: 1 或 align-self: stretch）。
   * hug 的节点（文字按钮、标签、胶囊）实现时不能写死 w-[…] / h-[…]，宽度随文字，由 padding 与 gap 决定。
   */
  sizing?: { width?: 'hug' | 'fixed' | 'fill'; height?: 'hug' | 'fixed' | 'fill' }
  /** 内边距 [上, 右, 下, 左]（px），只在自动布局容器上记录。 */
  padding?: [number, number, number, number]
  /** 自动布局子项间距（px）：图标与文字、卡片之间的距离。 */
  gap?: number
  /** 位图：img = 图片节点，background = 带子元素的图片填充（导出为 background: url）。实现时都用 reborn-image。 */
  bitmap?: 'img' | 'background'
  /** 父节点 ID：最近的带节点 ID 的祖先，区块根没有。用于把一批一致的位置偏移归到共同的父容器，以及取一个节点的子树。 */
  parent?: string
  /** 不透明度（0–1），只在小于 1 时记录。 */
  opacity?: number
  /** 阴影：每层归一为「x y 模糊 扩展 颜色」（px 数值，颜色 #rrggbb[aa]），内阴影带 inset 前缀。 */
  shadow?: string[]
  /** 渐变背景：类型、方向（原样保留，如 90deg / to right）与依次的颜色节点（#rrggbb[aa]）。 */
  gradient?: { kind: 'linear' | 'radial'; direction?: string; stops: string[] }
  /** 文字截断：1 = 单行省略号，n = 最多显示 n 行。 */
  truncate?: number
  /**
   * 稿面里是绝对定位（position: absolute），相对 parent 摆放。此时 left / top 是换算成 px 的结果：
   * 贴右、贴底、百分比与 calc 的约束写法已按父节点尺寸换算（父节点没有显式尺寸时换算不了，只有 anchor）。
   */
  absolute?: true
  /** 定位约束的原始写法，只在不是「left / top 都是 px」时记录，如 right: 0px、left: calc(50% - 100px + 0px)：要保持贴右、居中时照它写，都是合法的 CSS。 */
  anchor?: string
  /** 层叠次序（z-index）；同一父节点下数值大的在上。 */
  z?: number
  /** 旋转角度（deg）。 */
  rotate?: number
  /** 这个图片节点的导出文件已是裁切（旋转）后的可见区：宽高、left / top 已改成可见区的值，照它摆放，不旋转、不放大。 */
  flattened?: true
  /** 以下字段来自设计数据（需要个人访问令牌），导出结构里没有。 */
  /** 整页绝对包围盒 [x, y, 宽, 高]，相对设计稿根节点左上角。 */
  pageBox?: [number, number, number, number]
  /** 文字描边：稿面的描边画在字形边缘的外侧 / 内侧 / 居中。CSS 用 -webkit-text-stroke 加 paint-order: stroke fill，外侧描边的线宽写两倍。 */
  textStroke?: { width: number; align: 'inside' | 'outside' | 'center'; color?: string }
  /** 形状与容器的描边：稿面的描边不占布局。内侧用 inset 的 box-shadow 或 outline-offset 负值，外侧用 outline 或 box-shadow；写成 border 要同时扣掉内边距。 */
  stroke?: { width: number; align: 'inside' | 'outside' | 'center'; color?: string; dashed?: true }
  /** 节点带镜像翻转；导出的图形文件已包含翻转。 */
  mirror?: true
  /**
   * 节点自己或某层祖先带旋转 / 翻转，而且这个变换要由页面上的 CSS 来做（不是已经画进图形文件的矢量件）：
   * 页面上量到的是变换之后的外接矩形，和稿面的 left / top / 宽高不是一回事，位置与尺寸不逐项核对。
   */
  turned?: true
  /** 混合模式。 */
  blend?: string
  /** 这个组被一个蒙版形状裁切：shape 为 rect / ellipse 时用 overflow-hidden 加圆角还原（fill 是蒙版自己的底色），path 时用节点整图。box 相对本节点。 */
  maskedBy?: { id: string; shape: 'rect' | 'ellipse' | 'path'; box: [number, number, number, number]; radius?: string; fill?: string }
  /** 组件实例对应的组件名。 */
  component?: string
}

/**
 * 解析长度：px、百分比与只含加减的 calc（MasterGo 把约束定位导出成 calc(100% - 24px + 16px)）。
 * @param basis 百分比的基准（父容器对应方向的尺寸）。
 */
export function lengthValue(value: string | undefined, basis: number | undefined): number | undefined {
  if (!value) return undefined
  const text = value.trim()
  const inner = /^calc\((.*)\)$/.exec(text)?.[1] ?? text
  let total = 0
  for (const term of inner.replace(/\s*([+-])\s+/g, ' $1').trim().split(/\s+/)) {
    const match = /^([+-]?)([+-]?[\d.]+)(px|%)?$/.exec(term)
    if (!match) return undefined
    let amount = Number(match[2])
    if (!Number.isFinite(amount)) return undefined
    if (match[3] === '%') { if (basis === undefined) return undefined; amount = amount * basis / 100 }
    total += match[1] === '-' ? -amount : amount
  }
  return total
}

/** 每个区块最多保留的规格节点数；超出的节点不参与比对。 */
export const MAX_SPEC_NODES = 400

/** 读取内联 style 中的一个属性值；没有则返回 undefined。 */
export function styleProperty(style: string, name: string): string | undefined {
  const match = new RegExp('(?:^|;)\\s*' + name + '\\s*:\\s*([^;]*)').exec(style)
  const value = match?.[1]?.trim()
  return value ? value : undefined
}

const namedColors: Record<string, string> = { white: '#ffffff', black: '#000000', transparent: '#00000000', red: '#ff0000' }

/** 把 #rgb / #rrggbb / #rrggbbaa / rgb() / rgba() 统一成小写 #rrggbb（有透明度时附 aa）；解析不了返回 undefined。 */
export function normalizeColor(value: string | undefined): string | undefined {
  if (!value) return undefined
  const input = value.trim().toLowerCase()
  if (namedColors[input]) return namedColors[input]
  const hex = /^#([0-9a-f]{3,8})$/.exec(input)?.[1]
  if (hex) {
    if (hex.length === 3 || hex.length === 4) return normalizeColor('#' + [...hex].map(char => char + char).join(''))
    if (hex.length === 6) return '#' + hex
    if (hex.length === 8) return hex.endsWith('ff') ? '#' + hex.slice(0, 6) : '#' + hex
    return undefined
  }
  const fn = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/.exec(input)
  if (!fn) return undefined
  const channel = (text: string) => Math.max(0, Math.min(255, Math.round(Number(text)))).toString(16).padStart(2, '0')
  const alpha = fn[4] === undefined ? 1 : fn[4].endsWith('%') ? Number(fn[4].slice(0, -1)) / 100 : Number(fn[4])
  const rgb = '#' + channel(fn[1]!) + channel(fn[2]!) + channel(fn[3]!)
  const aa = Math.max(0, Math.min(255, Math.round(alpha * 255)))
  return aa === 255 ? rgb : rgb + aa.toString(16).padStart(2, '0')
}

/** 解析 px 数值；百分比、auto 等返回 undefined。 */
export function pxValue(value: string | undefined): number | undefined {
  if (!value) return undefined
  const match = /^(-?[\d.]+)(?:px)?$/.exec(value.trim())
  return match ? Number(match[1]) : undefined
}

/** border-radius 简写展开为四角；含百分比或解析失败时返回 undefined。 */
export function parseRadius(value: string | undefined): [number, number, number, number] | undefined {
  if (!value) return undefined
  const parts = value.trim().split('/')[0]!.split(/\s+/).map(pxValue)
  if (parts.length === 0 || parts.length > 4 || parts.some(part => part === undefined)) return undefined
  const [a, b = a, c = a, d = b] = parts as number[]
  return [a!, b!, c!, d!]
}

/** font-weight 关键字转数值。 */
export function parseWeight(value: string | undefined): number | undefined {
  if (!value) return undefined
  const text = value.trim().toLowerCase()
  if (text === 'normal') return 400
  if (text === 'bold') return 700
  const number = Number(text)
  return Number.isFinite(number) ? number : undefined
}

/** 位图文件扩展名；SVG 是矢量图标，不算位图。 */
export const rasterFile = /\.(?:png|jpe?g|webp|gif|avif)(?:[?#)"']|$)/i

/** 内边距 [上, 右, 下, 左]：先展开 padding 简写，再用单边属性覆盖；全为 0 时返回 undefined。 */
export function paddingOf(style: string): [number, number, number, number] | undefined {
  const shorthand = styleProperty(style, 'padding')?.split(/\s+/).map(pxValue)
  const [a = 0, b = a, c = a, d = b] = shorthand && shorthand.every(value => value !== undefined) ? shorthand as number[] : []
  const side = (name: string, fallback: number) => pxValue(styleProperty(style, 'padding-' + name)) ?? fallback
  const padding: [number, number, number, number] = [side('top', a), side('right', b), side('bottom', c), side('left', d)]
  return padding.some(value => value !== 0) ? padding : undefined
}

/** 按顶层逗号切分（括号里的逗号不算）：box-shadow 的多层、渐变的各段。 */
export function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ',' && depth === 0) { parts.push(value.slice(start, i).trim()); start = i + 1 }
  }
  parts.push(value.slice(start).trim())
  return parts.filter(Boolean)
}

const colorToken = /#[0-9a-f]{3,8}\b|rgba?\([^()]*\)/i

/**
 * box-shadow 归一：每层写成「x y 模糊 扩展 颜色」，内阴影加 inset 前缀。
 * 稿面导出（颜色在后）与浏览器计算值（颜色在前）两种写法都能解析；none 或解析不了返回 undefined。
 */
export function parseShadows(value: string | undefined): string[] | undefined {
  if (!value || /^\s*none\s*$/i.test(value)) return undefined
  const layers: string[] = []
  for (const layer of splitTopLevel(value)) {
    const color = normalizeColor(colorToken.exec(layer)?.[0])
    const rest = layer.replace(colorToken, ' ')
    const lengths = [...rest.matchAll(/(-?[\d.]+)(?:px)?(?=\s|$)/g)].map(match => Math.round(Number(match[1]) * 10) / 10)
    if (lengths.length < 2 || lengths.some(number => !Number.isFinite(number))) return undefined
    const [x, y, blur = 0, spread = 0] = lengths
    // 完全透明或没有偏移、模糊、扩展的层画不出东西，不记录。
    if ((color?.length === 9 && color.endsWith('00')) || (x === 0 && y === 0 && blur === 0 && spread === 0)) continue
    layers.push((/\binset\b/i.test(rest) ? 'inset ' : '') + [x, y, blur, spread].join(' ') + (color ? ' ' + color : ''))
  }
  return layers.length ? layers : undefined
}

/**
 * 渐变归一：取第一段 linear-gradient / radial-gradient 的方向与颜色节点。
 * 只比颜色序列与类型，位置百分比不记录（不同工具对默认位置的写法不一）。
 */
export function parseGradient(value: string | undefined): NodeSpec['gradient'] {
  if (!value) return undefined
  const match = /(?:repeating-)?(linear|radial)-gradient\(/i.exec(value)
  if (!match) return undefined
  let depth = 1, end = match.index + match[0].length
  while (end < value.length && depth > 0) { if (value[end] === '(') depth += 1; else if (value[end] === ')') depth -= 1; end += 1 }
  const parts = splitTopLevel(value.slice(match.index + match[0].length, end - 1))
  const stops: string[] = []
  let direction: string | undefined
  for (const [index, part] of parts.entries()) {
    const color = normalizeColor(colorToken.exec(part)?.[0])
    if (color) stops.push(color)
    // 第一段不含颜色时是方向（90deg、to right、circle at center；浏览器还会带上 in oklab 之类的插值空间）。
    else if (index === 0) direction = part.replace(/\s+in\s+[\w-]+(?:\s+[\w-]+\s+hue)?/i, '').trim() || undefined
  }
  if (stops.length < 2) return undefined
  return { kind: match[1]!.toLowerCase() as 'linear' | 'radial', ...(direction ? { direction } : {}), stops }
}

/**
 * 从一个节点的内联样式与文字生成规格；返回 undefined 表示该节点不值得保留。
 * @param parent 直接父节点：绝对定位的约束（贴右、百分比、calc）按它的尺寸换算成 left / top。
 */
export function nodeSpec(node: DesignNode, isRoot = false, parent?: { width?: number; height?: number }): NodeSpec | undefined {
  if (!node.id) return undefined
  const style = node.style ?? ''
  const spec: NodeSpec = { id: node.id, name: node.name, tag: node.tag }
  if (node.text) spec.text = node.text.slice(0, 120)
  spec.width = node.width ?? pxValue(styleProperty(style, 'width'))
  spec.height = node.height ?? pxValue(styleProperty(style, 'height'))
  spec.left = node.left ?? pxValue(styleProperty(style, 'left'))
  spec.top = node.top ?? pxValue(styleProperty(style, 'top'))
  spec.fontSize = pxValue(styleProperty(style, 'font-size'))
  const fontSize = spec.fontSize
  const lineHeight = styleProperty(style, 'line-height')
  spec.lineHeight = pxValue(lineHeight) ?? (lineHeight && fontSize && /^[\d.]+$/.test(lineHeight) ? Number(lineHeight) * fontSize : undefined)
  spec.fontWeight = parseWeight(styleProperty(style, 'font-weight'))
  spec.fontFamily = styleProperty(style, 'font-family')?.replace(/["']/g, '')
  spec.color = normalizeColor(styleProperty(style, 'color'))
  spec.background = normalizeColor(styleProperty(style, 'background-color') ?? styleProperty(style, 'background'))
  spec.radius = parseRadius(styleProperty(style, 'border-radius'))
  // border 简写里的 rgb() 含空格，不能按空白切分，颜色用正则单独取。
  const shorthand = styleProperty(style, 'border')
  const borderStyle = styleProperty(style, 'border-style') ?? /\b(solid|dashed|dotted|double|none)\b/.exec(shorthand ?? '')?.[1]
  if (borderStyle && borderStyle !== 'none') {
    const width = pxValue(styleProperty(style, 'border-width')) ?? pxValue(/(-?[\d.]+)px/.exec(shorthand ?? '')?.[0])
    const color = normalizeColor(styleProperty(style, 'border-color')) ?? normalizeColor(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/i.exec(shorthand ?? '')?.[0])
    if (width !== undefined) spec.border = color ? { width, color } : { width }
  }
  const flex = /^(?:inline-)?flex$/.test(styleProperty(style, 'display') ?? '')
  const flexValue = styleProperty(style, 'flex')
  const fills = (axis: 'width' | 'height') => axis === 'width'
    ? styleProperty(style, 'align-self') === 'stretch' || /^1(?:\s|$)/.test(flexValue ?? '')
    : /^1(?:\s|$)/.test(flexValue ?? '')
  const sizing = (axis: 'width' | 'height'): 'hug' | 'fixed' | 'fill' | undefined =>
    pxValue(styleProperty(style, axis)) !== undefined ? 'fixed' : fills(axis) ? 'fill' : flex || spec.text ? 'hug' : undefined
  if (flex || spec.text) {
    const width = sizing('width'), height = sizing('height')
    if (width || height) spec.sizing = { ...(width ? { width } : {}), ...(height ? { height } : {}) }
  }
  if (flex) spec.padding = paddingOf(style)
  if (!spec.padding) delete spec.padding
  if (flex) {
    const gap = pxValue(styleProperty(style, 'gap')?.split(/\s+/)[0]) ?? pxValue(styleProperty(style, 'column-gap')) ?? pxValue(styleProperty(style, 'row-gap'))
    if (gap) spec.gap = gap
  }
  if (node.tag === 'img' && node.src && rasterFile.test(node.src)) spec.bitmap = 'img'
  else if (/url\(/.test(styleProperty(style, 'background') ?? styleProperty(style, 'background-image') ?? '') && rasterFile.test(style)) spec.bitmap = 'background'
  const opacity = Number(styleProperty(style, 'opacity'))
  if (styleProperty(style, 'opacity') !== undefined && Number.isFinite(opacity) && opacity < 1) spec.opacity = Math.round(opacity * 100) / 100
  spec.shadow = parseShadows(styleProperty(style, 'box-shadow'))
  spec.gradient = parseGradient(styleProperty(style, 'background') ?? styleProperty(style, 'background-image'))
  // 文字截断：-webkit-line-clamp 给出行数，nowrap + ellipsis 是单行省略。
  const clamp = Number(styleProperty(style, '-webkit-line-clamp'))
  if (Number.isInteger(clamp) && clamp > 0) spec.truncate = clamp
  else if (styleProperty(style, 'text-overflow') === 'ellipsis' && styleProperty(style, 'white-space') === 'nowrap') spec.truncate = 1
  // 绝对定位：MasterGo 的约束导出成 right / bottom、百分比或 calc(100% - 宽 + 偏移)，只认 left: Npx 会漏掉近半数定位节点。
  if (styleProperty(style, 'position') === 'absolute') {
    spec.absolute = true
    const raw = { left: styleProperty(style, 'left'), top: styleProperty(style, 'top'), right: styleProperty(style, 'right'), bottom: styleProperty(style, 'bottom') }
    const tenth = (value: number | undefined) => value === undefined ? undefined : Math.round(value * 10) / 10
    const fromFar = (far: string | undefined, basis: number | undefined, size: number | undefined) => { const value = lengthValue(far, basis); return value === undefined || basis === undefined || size === undefined ? undefined : basis - value - size }
    if (spec.left === undefined) spec.left = tenth(lengthValue(raw.left, parent?.width) ?? fromFar(raw.right, parent?.width, spec.width))
    if (spec.top === undefined) spec.top = tenth(lengthValue(raw.top, parent?.height) ?? fromFar(raw.bottom, parent?.height, spec.height))
    const written = (Object.entries(raw) as [string, string | undefined][]).filter(([, value]) => value !== undefined)
    if (written.some(([side, value]) => side === 'right' || side === 'bottom' || !/^-?[\d.]+px$/.test(value!))) spec.anchor = written.map(([side, value]) => side + ': ' + value).join('; ')
    const z = Number(styleProperty(style, 'z-index'))
    if (styleProperty(style, 'z-index') !== undefined && Number.isInteger(z)) spec.z = z
  }
  const rotate = /rotate\((-?[\d.]+)deg\)/.exec(styleProperty(style, 'transform') ?? '')?.[1]
  if (rotate !== undefined && Number(rotate) !== 0) spec.rotate = Number(rotate)
  const positioned = spec.left !== undefined || spec.top !== undefined || spec.absolute
  const keep = isRoot || spec.text || spec.background || spec.border || spec.radius || node.tag === 'img' || positioned || spec.padding || spec.gap || spec.bitmap || spec.opacity !== undefined || spec.shadow || spec.gradient
  if (!keep) return undefined
  // 文字相关字段只对有文字的节点有意义，容器上的继承值不记录，减少噪音。
  if (!spec.text) { delete spec.fontSize; delete spec.lineHeight; delete spec.fontWeight; delete spec.fontFamily; delete spec.color; delete spec.truncate }
  // hug 的尺寸随内容（字体、文字长度）变化，不作为写死的取值记录，避免实现时照抄成 w-[…]。
  if (spec.sizing?.width === 'hug') delete spec.width
  if (spec.sizing?.height === 'hug') delete spec.height
  for (const key of Object.keys(spec) as (keyof NodeSpec)[]) if (spec[key] === undefined) delete spec[key]
  return spec
}

/** 判断子树是否含文字。 */
function textual(node: DesignNode): boolean {
  return !!node.text || node.children.some(textual)
}

/** 按先序遍历区块导出 HTML 的节点树生成规格表；第一个带 data-node-id 的元素视为区块根。 */
export function blockSpec(tree: DesignNode): NodeSpec[] {
  const result: NodeSpec[] = []
  let root: DesignNode | undefined
  const visit = (node: DesignNode, parent: string | undefined, container: DesignNode | undefined) => {
    if (result.length >= MAX_SPEC_NODES) return
    const isRoot = !root && !!node.id
    if (isRoot) root = node
    const spec = nodeSpec(node, isRoot, container)
    if (spec) { if (textual(node)) spec.textual = true; if (parent) spec.parent = parent; result.push(spec) }
    for (const child of node.children) visit(child, node.id ?? parent, node)
  }
  visit(tree, undefined, undefined)
  return result
}
