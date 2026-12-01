/**
 * 用设计数据合成「导出结构」：读取方式是 Magic（远程团队文件）时没有本机画布替我们导出 HTML 与素材，
 * 这里把 MasterGo 的整份节点数据直接写成与画布导出同一种形状的 HTML——每个节点带 data-node-id，位置、尺寸、
 * 文字、填充、圆角、描边、蒙版都写在行内样式里——后面的规格表、结构信号、数据异常、审计全都照旧使用。
 *
 * 与画布导出的差别（都是因为这里拿得到完整数据）：
 * - 每个节点都有坐标，组件实例也有；翻转与旋转的矢量件画进图形文件，位置写它实际占的盒子；
 * - 描边写成 outline（稿面的描边不占布局），文字描边写成 -webkit-text-stroke 或 drop-shadow；
 * - 蒙版写成 overflow: hidden / clip-path / mask-image；
 * - 图片是图片填充的原图（没有被画布裁切、旋转过），旋转写在 transform 上；
 * - 被整体缩放过的组件实例，内部的数值已经乘上缩放比例。
 * 纯计算：不发请求，不读写文件。素材以「要写哪个文件、内容或地址是什么」的清单返回，由调用方落盘。
 */
import { paint, vectorClassifier, type RawDsl, type RawNode } from './designDsl.ts'
import type { Box } from './geometry.ts'
import { normalizeColor, parseShadows, splitTopLevel } from './spec.ts'

/** 一个要落盘的素材：矢量图给内容，位图给原图地址。path 相对区块导出目录。 */
export type ExportAsset = { path: string; kind: 'svg'; content: string } | { path: string; kind: 'image'; url: string }

/** 一个纯矢量子树合成的图形文件。box 是它实际画出来的范围，相对父节点（已含所在实例的缩放）。 */
export interface VectorFile { svg: string; box: Box }

export interface MagicDocument {
  /** 这份数据是按哪个图层读的。 */
  layerId: string
  styles: RawDsl['styles']
  root: RawNode
  nodes: Map<string, { node: RawNode; parent?: RawNode }>
  vectors: Map<string, VectorFile>
  /** 节点所在坐标系的缩放：它在一个被整体缩放过的组件实例里时不为 1，节点自己的盒子与数值都要乘它。 */
  scales: Map<string, number>
  /** 组件实例的属性值。 */
  props: ReadonlyMap<string, Record<string, string | number | boolean>>
  /** 是矢量节点却没有拿到图形数据的节点。 */
  missing: string[]
}

export interface Synthesized {
  nodeId: string
  name: string
  html: string
  assets: ExportAsset[]
  counts: { images: number; icons: number; shapes: number }
}

type Matrix = [number, number, number, number, number, number]
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

const fmt = (value: number) => String(Math.round(value * 100) / 100)
const px = (value: number) => fmt(value) + 'px'
const number = (value: unknown): number | undefined => { const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? '')); return Number.isFinite(parsed) ? parsed : undefined }
const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, '&quot;')
const isPath = (type: string) => type === 'PATH'
const isBasicShape = (type: string) => type.startsWith('SVG')
const firstColor = (css: string) => css.match(/#[0-9a-f]{3,8}\b|rgba?\([^()]*\)/i)?.[0]
/** 样式里的 px 长度整体乘一个比例（内边距、间距、圆角、阴影）。 */
const scaleLengths = (text: string, scale: number) => scale === 1 ? text : text.replace(/(-?\d*\.?\d+)px/g, (_match, value: string) => px(Number(value) * scale))

const union = (a: Box | undefined, b: Box | undefined): Box | undefined => {
  if (!a || !b) return a ?? b
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}
const intersect = (a: Box | undefined, b: Box | undefined): Box | undefined => {
  if (!a || !b) return undefined
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : undefined
}
const multiply = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
const mapBox = (box: Box, m: Matrix): Box => {
  const xs: number[] = [], ys: number[] = []
  for (const [x, y] of [[box.x, box.y], [box.x + box.width, box.y], [box.x, box.y + box.height], [box.x + box.width, box.y + box.height]] as const) { xs.push(m[0] * x + m[2] * y + m[4]); ys.push(m[1] * x + m[3] * y + m[5]) }
  const x = Math.min(...xs), y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}
const matrixText = (m: Matrix) => 'matrix(' + m.map(value => String(Math.round(value * 100000) / 100000)).join(' ') + ')'

/** 节点的旋转与翻转。稿面的旋转绕盒子中心，角度方向与 CSS 的 rotate 相同；rotateX 为 180 是上下翻转，rotateY 为 180 是左右翻转。 */
function turn(node: RawNode): { rotate: number; flipY: boolean; flipX: boolean } {
  const layout = node.layoutStyle ?? {}
  return { rotate: layout.rotate ? Math.round(layout.rotate * 100) / 100 : 0, flipY: !!layout.rotateX || !!layout.flipV, flipX: !!layout.rotateY || !!layout.flipH }
}

/**
 * 把一个节点的内容（它自己的坐标系）放进父节点坐标系的变换：平移到它的位置，再绕盒子中心旋转、翻转。
 * @param scale 节点所在坐标系的缩放：位置与盒子按它换算。
 */
function placementMatrix(node: RawNode, scale = 1): Matrix {
  const layout = node.layoutStyle ?? {}, width = (layout.width ?? 0) * scale, height = (layout.height ?? 0) * scale
  const { rotate, flipX, flipY } = turn(node)
  let matrix: Matrix = [1, 0, 0, 1, (layout.relativeX ?? 0) * scale, (layout.relativeY ?? 0) * scale]
  if (rotate) {
    const angle = rotate * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle), cx = width / 2, cy = height / 2
    matrix = multiply(matrix, [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy])
  }
  if (flipY) matrix = multiply(matrix, [1, 0, 0, -1, 0, height])
  if (flipX) matrix = multiply(matrix, [-1, 0, 0, 1, width, 0])
  return matrix
}

/** CSS 的 transform 写法，与 placementMatrix 的旋转、翻转部分一致（平移由 left / top 表达）。 */
function cssTransform(node: RawNode): string | undefined {
  const { rotate, flipX, flipY } = turn(node)
  const parts = [...(rotate ? ['rotate(' + fmt(rotate) + 'deg)'] : []), ...(flipY ? ['scaleY(-1)'] : []), ...(flipX ? ['scaleX(-1)'] : [])]
  return parts.length ? parts.join(' ') : undefined
}

/** 拆开一份 SVG：画布范围（viewBox）与里面的内容。脚本与事件属性不要。 */
function parseSvg(text: string): { box?: Box; inner: string } | undefined {
  const match = /<svg\b([^>]*)>([\s\S]*)<\/svg>/i.exec(text)
  if (!match) return undefined
  const inner = match[2]!.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '').replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').trim()
  const view = /viewBox="([^"]+)"/.exec(match[1]!)?.[1]?.trim().split(/[\s,]+/).map(Number)
  if (view?.length === 4 && view.every(Number.isFinite) && view[2]! > 0 && view[3]! > 0) return { box: { x: view[0]!, y: view[1]!, width: view[2]!, height: view[3]! }, inner }
  return { inner }
}

/** transform 属性换成矩阵；有认不出的写法返回 undefined。 */
function parseTransform(text: string): Matrix | undefined {
  let matrix = IDENTITY
  const rest = text.replace(/([a-zA-Z]+)\s*\(([^)]*)\)/g, (_match, name: string, body: string) => {
    const values = body.trim().split(/[\s,]+/).filter(Boolean).map(Number)
    if (values.some(value => !Number.isFinite(value))) return '?'
    let next: Matrix | undefined
    if (name === 'matrix' && values.length === 6) next = values as Matrix
    else if (name === 'translate' && values.length >= 1) next = [1, 0, 0, 1, values[0]!, values[1] ?? 0]
    else if (name === 'scale' && values.length >= 1) next = [values[0]!, 0, 0, values[1] ?? values[0]!, 0, 0]
    else if (name === 'rotate' && values.length >= 1) {
      const angle = values[0]! * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle), cx = values[1] ?? 0, cy = values[2] ?? 0
      next = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy]
    }
    if (!next) return '?'
    matrix = multiply(matrix, next)
    return ''
  })
  return rest.trim() ? undefined : matrix
}

/**
 * 一段 SVG 内容里全部路径实际画到的范围：按 d 与各级 transform 逐点换算（曲线取控制点，范围只会略大）。
 * 接口给的 viewBox 对带变换的路径并不准（会把变换前后的范围并在一起），所以摆放按这里算出的范围。
 * 有认不出的命令或变换时返回 undefined，由调用方退回 viewBox。
 */
export function geometryBox(markup: string): Box | undefined {
  const stack: Matrix[] = [IDENTITY]
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const tag of markup.matchAll(/<(\/?)([a-zA-Z]+)\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    const closing = tag[1] === '/', name = tag[2]!, attributes = tag[3] ?? ''
    if (closing) { if (name === 'g' && stack.length > 1) stack.pop(); continue }
    if (name !== 'g' && name !== 'path') continue
    const transform = /\stransform="([^"]*)"/.exec(attributes)?.[1]
    const own = transform ? parseTransform(transform) : IDENTITY
    if (!own) return undefined
    const matrix = multiply(stack[stack.length - 1]!, own)
    if (name === 'g') { if (tag[4] !== '/') stack.push(matrix); continue }
    // 指数写法的数字（1e-7）先展开，免得里面的 e 被当成路径命令。
    const data = /\sd="([^"]*)"/.exec(attributes)?.[1]?.replace(/-?(?:\d+\.?\d*|\.\d+)e[-+]?\d+/gi, value => Number(value).toFixed(8))
    if (!data) continue
    let x = 0, y = 0
    const point = (px0: number, py0: number) => { const tx = matrix[0] * px0 + matrix[2] * py0 + matrix[4], ty = matrix[1] * px0 + matrix[3] * py0 + matrix[5]; minX = Math.min(minX, tx); maxX = Math.max(maxX, tx); minY = Math.min(minY, ty); maxY = Math.max(maxY, ty) }
    for (const [, command, body] of data.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
      const values = (body!.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number)
      if (command === 'M' || command === 'L' || command === 'C' || command === 'Q') { for (let i = 0; i + 1 < values.length; i += 2) { x = values[i]!; y = values[i + 1]!; point(x, y) } }
      else if (command === 'H') { for (const value of values) { x = value; point(x, y) } }
      else if (command === 'V') { for (const value of values) { y = value; point(x, y) } }
      else if (command !== 'Z' && command !== 'z') return undefined
    }
  }
  return Number.isFinite(minX) && maxX > minX && maxY > minY ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : undefined
}

/** 一份 SVG 内部的 id 加上前缀：多份内容拼进同一个文件时，渐变、裁切的引用不能互相撞名。 */
function prefixIds(markup: string, prefix: string): string {
  if (!/\sid="/.test(markup)) return markup
  return markup.replace(/(\s)id="([^"]+)"/g, '$1id="' + prefix + '$2"').replace(/url\(#([^)]+)\)/g, 'url(#' + prefix + '$1)').replace(/((?:xlink:)?href)="#([^"]+)"/g, '$1="#' + prefix + '$2"')
}

/** 颜色写成 SVG 属性：带透明度时拆成颜色与不透明度两项。 */
function svgColor(name: 'fill' | 'stroke' | 'flood' | 'stop', css: string): string {
  const color = normalizeColor(css)
  const key = name === 'flood' ? 'flood-color' : name === 'stop' ? 'stop-color' : name
  const opacity = name === 'flood' ? 'flood-opacity' : name === 'stop' ? 'stop-opacity' : name + '-opacity'
  if (!color) return key + '="' + escapeAttribute(css) + '"'
  return key + '="' + color.slice(0, 7) + '"' + (color.length === 9 ? ' ' + opacity + '="' + fmt(parseInt(color.slice(7), 16) / 255) + '"' : '')
}

interface Piece { markup: string; box?: Box }

/** 把一个纯矢量子树拼成一张 SVG。 */
class VectorComposer {
  private serial = 0
  /** 这棵子树所在坐标系的缩放（在被整体缩放的组件实例里时不为 1）。 */
  private scale = 1
  constructor(private readonly styles: RawDsl['styles'], private readonly svgs: ReadonlyMap<string, string>) {}

  /** @returns 这张图的内容与它实际画出来的范围（相对 node 的父节点）；拿不到图形数据时为 undefined。 */
  file(node: RawNode, scale = 1): VectorFile | undefined {
    this.serial = 0
    this.scale = scale
    const piece = this.compose(node, true)
    if (!piece?.box || !piece.markup) return undefined
    // 画布范围向外取整到 0.01，避免边缘被裁掉一线。
    const x = Math.floor(piece.box.x * 100) / 100, y = Math.floor(piece.box.y * 100) / 100
    const width = Math.ceil((piece.box.x + piece.box.width - x) * 100) / 100, height = Math.ceil((piece.box.y + piece.box.height - y) * 100) / 100
    if (!(width > 0 && height > 0)) return undefined
    return { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + [x, y, width, height].map(fmt).join(' ') + '" width="' + fmt(width) + '" height="' + fmt(height) + '">' + piece.markup + '</svg>\n', box: { x, y, width, height } }
  }

  private id(prefix: string): string { this.serial += 1; return prefix + this.serial }

  private wrap(piece: Piece, matrix: Matrix): Piece {
    return { markup: '<g transform="' + matrixText(matrix) + '">' + piece.markup + '</g>', box: piece.box && mapBox(piece.box, matrix) }
  }

  /** 一个节点的内容，坐标在它父节点的坐标系里（已含缩放）。 */
  private compose(node: RawNode, top = false): Piece | undefined {
    const children = node.children ?? [], scale = this.scale
    const source = this.svgs.get(node.id)
    let piece: Piece | undefined
    if (children.length) {
      // 容器：子节点各自放好之后，整体按容器的位置、旋转与翻转放进父节点。
      piece = this.group(children)
      if (piece.markup) piece = this.wrap(piece, placementMatrix(node, scale))
    } else if (source && isPath(node.type)) piece = this.path(node, source)
    else if (source) {
      // 基础图形（圆形等）与服务端已经合并成一张图的编组：内容在节点自己的坐标系里，按节点的位置、旋转与翻转摆放。
      const local = this.leaf(node, source)
      if (local) piece = this.wrap(local, multiply(placementMatrix(node, scale), [scale, 0, 0, scale, 0, 0]))
    } else if (node.type === 'LAYER') piece = this.rect(node)
    if (!piece?.markup) return undefined
    // 最外层的不透明度与混合模式留给页面上的图片元素去写，文件里只管内部节点的。
    if (!top && ((node.opacity !== undefined && node.opacity < 0.995) || node.blendMode)) {
      piece = { markup: '<g' + (node.opacity !== undefined && node.opacity < 0.995 ? ' opacity="' + fmt(node.opacity) + '"' : '') + (node.blendMode ? ' style="mix-blend-mode: ' + escapeAttribute(node.blendMode) + '"' : '') + '>' + piece.markup + '</g>', box: piece.box }
    }
    return piece
  }

  /**
   * 路径节点：接口给的内容已经在父节点的坐标系里，自身的翻转与旋转也写在内容里，原样使用。
   * 在被整体缩放的实例里，内容还是母版的大小：缩到位，位置看节点的布局盒——有的实例里它已经是缩放后的值，
   * 有的还是母版的值（按它与内容大小的比例分辨），前一种按盒子中心对齐，后一种把内容的位置一起缩放。
   */
  private path(node: RawNode, source: string): Piece | undefined {
    const local = this.leaf(node, source)
    if (!local?.box) return undefined
    const scale = this.scale
    if (scale === 1) return local
    const layout = node.layoutStyle ?? {}, box = local.box
    const ratio = (layout.width ?? 0) / box.width
    const scaledLayout = ratio > 0 && Math.abs(Math.log(ratio / scale)) < Math.abs(Math.log(ratio))
    const centerX = scaledLayout ? (layout.relativeX ?? 0) + (layout.width ?? 0) / 2 : (box.x + box.width / 2) * scale
    const centerY = scaledLayout ? (layout.relativeY ?? 0) + (layout.height ?? 0) / 2 : (box.y + box.height / 2) * scale
    return this.wrap(local, [scale, 0, 0, scale, centerX - scale * (box.x + box.width / 2), centerY - scale * (box.y + box.height / 2)])
  }

  /** 有原始 SVG 的节点：内容原样使用，补上接口没有带的镂空规则、描边与内阴影。 */
  private leaf(node: RawNode, source: string): Piece | undefined {
    const parsed = parseSvg(source)
    if (!parsed) return undefined
    let markup = prefixIds(parsed.inner, this.id('v') + '-')
    // 镂空：由多段轮廓组成的路径（描边转成的环、布尔运算的结果）在稿面上按奇偶规则填充，接口的 SVG 只给其中一部分带了标记；
    // 没带的补上，否则内外两圈同向的描边环会被填成实心，把下面的填充整个盖住。
    markup = markup.replace(/<path\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (tag, attributes: string) => {
      if (/\sfill-rule=/.test(attributes)) return tag
      const data = /\sd="([^"]*)"/.exec(attributes)?.[1] ?? ''
      return (data.match(/M/gi)?.length ?? 0) > 1 ? '<path fill-rule="evenodd"' + attributes + '>' : tag
    })
    let box = geometryBox(markup) ?? parsed.box
    if (!box) return undefined
    // 圆形这类基础图形：接口给的路径不带描边，按节点自己的描边补上（描边内外对齐按居中近似）。
    const strokeWidth = number(node.strokeWidth), stroke = paint(this.styles, node.strokeColor).css
    if (isBasicShape(node.type) && strokeWidth && stroke && !/\sstroke="/.test(markup)) {
      const color = /gradient\(/.test(stroke) ? firstColor(stroke) ?? '#000000' : stroke
      markup = markup.replace(/<(path|ellipse|circle|rect|polygon|polyline)\b/g, '<$1 ' + svgColor('stroke', color) + ' stroke-width="' + fmt(strokeWidth) + '"' + (node.strokeType && node.strokeType !== 'solid' ? ' stroke-dasharray="' + fmt(strokeWidth * 2) + ' ' + fmt(strokeWidth * 2) + '"' : ''))
      const fill = paint(this.styles, node.fill).css
      if (fill && !/gradient\(/.test(fill)) markup = markup.replace(/\sfill="none"/g, ' ' + svgColor('fill', fill))
      const grow = node.strokeAlign === 'inside' ? 0 : strokeWidth / 2
      box = { x: box.x - grow, y: box.y - grow, width: box.width + grow * 2, height: box.height + grow * 2 }
    }
    // 内阴影：接口的 SVG 不带效果，这里用滤镜画在第一条路径（填充）上。
    const effects = node.effect ? this.styles[node.effect]?.value : undefined
    const shadows = Array.isArray(effects) ? parseShadows(effects.filter((item): item is string => typeof item === 'string').map(item => item.replace(/^\s*box-shadow\s*:\s*/i, '').replace(/;\s*$/, '')).join(', ')) : undefined
    const inset = (shadows ?? []).filter(layer => layer.startsWith('inset '))
    if (inset.length && /<path\b/.test(markup)) {
      const id = this.id('f')
      markup = this.innerShadow(id, inset) + markup.replace(/<path\b/, '<path filter="url(#' + id + ')"')
    }
    return { markup, box }
  }

  /** 内阴影滤镜：把形状的透明度反相、偏移、模糊，裁回形状以内，着色后叠在原图上。先写的层在最上面。 */
  private innerShadow(id: string, layers: readonly string[]): string {
    let out = '<filter id="' + id + '" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">'
    const names: string[] = []
    layers.forEach((layer, index) => {
      const [x = 0, y = 0, blur = 0] = layer.replace(/^inset\s+/, '').split(' ').slice(0, 3).map(Number)
      const color = layer.split(' ').pop() ?? '#000000'
      out += '<feComponentTransfer in="SourceAlpha" result="i' + index + '"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>'
        + '<feOffset in="i' + index + '" dx="' + fmt(x) + '" dy="' + fmt(y) + '" result="o' + index + '"/>'
        + (blur ? '<feGaussianBlur in="o' + index + '" stdDeviation="' + fmt(blur / 2) + '" result="b' + index + '"/>' : '')
        + '<feComposite in="' + (blur ? 'b' : 'o') + index + '" in2="SourceAlpha" operator="in" result="c' + index + '"/>'
        + '<feFlood ' + svgColor('flood', color) + ' result="k' + index + '"/><feComposite in="k' + index + '" in2="c' + index + '" operator="in" result="s' + index + '"/>'
      names.unshift('s' + index)
    })
    return out + '<feMerge><feMergeNode in="SourceGraphic"/>' + names.map(name => '<feMergeNode in="' + name + '"/>').join('') + '</feMerge></filter>'
  }

  /** 一组子节点：蒙版形状之后的同级节点被它裁切；蒙版标了「自己也显示」时把它画在最下面。 */
  private group(children: readonly RawNode[]): Piece {
    let markup = '', box: Box | undefined
    let active: { id: string; box?: Box; inner: string; innerBox?: Box } | undefined
    const flush = () => {
      if (active?.inner) { markup += '<g mask="url(#' + active.id + ')">' + active.inner + '</g>'; box = union(box, active.innerBox) }
      active = undefined
    }
    for (const child of children) {
      const piece = this.compose(child)
      if (child.mask) {
        flush()
        if (!piece) continue
        const id = this.id('m')
        // 蒙版里用一份不带滤镜的形状；显示的那一份保留内阴影。
        markup += '<mask id="' + id + '" style="mask-type: alpha">' + piece.markup.replace(/<filter[\s\S]*?<\/filter>/g, '').replace(/\sfilter="[^"]*"/g, '') + '</mask>'
        if (child.maskVisible) { markup += piece.markup; box = union(box, piece.box) }
        active = { id, box: piece.box, inner: '' }
      } else if (!piece) continue
      else if (active) { active.inner += piece.markup; active.innerBox = union(active.innerBox, intersect(piece.box, active.box)) }
      else { markup += piece.markup; box = union(box, piece.box) }
    }
    flush()
    return { markup, box }
  }

  /** 矩形图层：填充、圆角与描边。 */
  private rect(node: RawNode): Piece | undefined {
    const layout = node.layoutStyle ?? {}, scale = this.scale, width = (layout.width ?? 0) * scale, height = (layout.height ?? 0) * scale
    if (!(width > 0 && height > 0)) return undefined
    const fill = this.fill(paint(this.styles, node.fill).css, { x: 0, y: 0, width, height })
    const strokeWidth = (number(node.strokeWidth) ?? 0) * scale, stroke = paint(this.styles, node.strokeColor).css
    const radius = (number(String(node.borderRadius ?? '').split(/\s+/)[0]) ?? 0) * scale
    if (!fill.attribute && !(strokeWidth && stroke)) return undefined
    const matrix = placementMatrix(node, scale)
    // 描边内外对齐：把矩形向内或向外挪半个线宽，居中的描边就落在该在的位置。
    const shift = strokeWidth && stroke ? (node.strokeAlign === 'inside' ? strokeWidth / 2 : node.strokeAlign === 'outside' ? -strokeWidth / 2 : 0) : 0
    const strokeColor = stroke ? (/gradient\(/.test(stroke) ? firstColor(stroke) ?? '#000000' : stroke) : ''
    let markup = fill.defs
    if (fill.attribute) markup += '<rect width="' + fmt(width) + '" height="' + fmt(height) + '"' + (radius ? ' rx="' + fmt(Math.min(radius, width / 2, height / 2)) + '"' : '') + ' ' + fill.attribute + ' transform="' + matrixText(matrix) + '"/>'
    if (strokeWidth && stroke) markup += '<rect x="' + fmt(shift) + '" y="' + fmt(shift) + '" width="' + fmt(Math.max(0, width - shift * 2)) + '" height="' + fmt(Math.max(0, height - shift * 2)) + '"' + (radius ? ' rx="' + fmt(Math.max(0, Math.min(radius, width / 2, height / 2) - shift)) + '"' : '') + ' fill="none" ' + svgColor('stroke', strokeColor) + ' stroke-width="' + fmt(strokeWidth) + '"' + (node.strokeType && node.strokeType !== 'solid' ? ' stroke-dasharray="' + fmt(strokeWidth * 2) + ' ' + fmt(strokeWidth * 2) + '"' : '') + ' transform="' + matrixText(matrix) + '"/>'
    const grow = strokeWidth && stroke ? (node.strokeAlign === 'inside' ? 0 : node.strokeAlign === 'outside' ? strokeWidth : strokeWidth / 2) : 0
    return { markup, box: mapBox({ x: -grow, y: -grow, width: width + grow * 2, height: height + grow * 2 }, matrix) }
  }

  /** 填充写成 SVG：纯色直接写属性，线性渐变按 CSS 的角度换算成起止点。 */
  private fill(css: string | undefined, box: Box): { attribute: string; defs: string } {
    if (!css) return { attribute: '', defs: '' }
    const gradient = /^linear-gradient\(([\s\S]*)\)$/i.exec(css.trim())
    if (!gradient) return { attribute: svgColor('fill', firstColor(css) ?? css), defs: '' }
    const parts = splitTopLevel(gradient[1]!)
    const angle = /^(-?[\d.]+)deg$/.exec(parts[0] ?? '')
    const degrees = angle ? Number(angle[1]) : 180
    const stops = (angle ? parts.slice(1) : parts).map((part, index, all) => {
      const offset = /(-?[\d.]+)%\s*$/.exec(part)?.[1]
      return '<stop offset="' + (offset !== undefined ? fmt(Number(offset)) : fmt(all.length > 1 ? index * 100 / (all.length - 1) : 0)) + '%" ' + svgColor('stop', firstColor(part) ?? '#000000') + '/>'
    })
    // CSS 的角度：0deg 朝上、90deg 朝右；渐变线过盒子中心，长度是盒子在这个方向上的投影。
    const radians = degrees * Math.PI / 180, dx = Math.sin(radians), dy = -Math.cos(radians)
    const half = (Math.abs(box.width * dx) + Math.abs(box.height * dy)) / 2, cx = box.x + box.width / 2, cy = box.y + box.height / 2
    const id = this.id('g')
    return { attribute: 'fill="url(#' + id + ')"', defs: '<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="' + fmt(cx - dx * half) + '" y1="' + fmt(cy - dy * half) + '" x2="' + fmt(cx + dx * half) + '" y2="' + fmt(cy + dy * half) + '">' + stops.join('') + '</linearGradient>' }
  }
}

/**
 * 蒙版排在第一位的编组实际占的盒子：整组内容都被蒙版裁切，稿面上它的大小就是蒙版的大小，自动布局也按这个大小排；
 * 设计数据里编组的宽高却把被裁掉的内容也算了进去。蒙版贴着编组原点时返回蒙版的尺寸，否则返回 undefined。
 * @param scale 编组内部坐标系的缩放。
 */
function maskedSize(node: RawNode, vectors: ReadonlyMap<string, VectorFile>, scale: number): { width: number; height: number } | undefined {
  const mask = node.children?.[0]
  if (!mask?.mask || node.flexContainerInfo) return undefined
  const layout = mask.layoutStyle ?? {}
  const box = vectors.get(mask.id)?.box ?? { x: (layout.relativeX ?? 0) * scale, y: (layout.relativeY ?? 0) * scale, width: (layout.width ?? 0) * scale, height: (layout.height ?? 0) * scale }
  return Math.abs(box.x) <= 1 && Math.abs(box.y) <= 1 && box.width > 0 && box.height > 0 ? { width: box.x + box.width, height: box.y + box.height } : undefined
}

/** 服务端已经合并成一张图的矢量编组：没有子节点，蒙版与各层的先后关系都看不到了。 */
export function mergedVectorNodes(raw: RawDsl): RawNode[] {
  const found: RawNode[] = []
  const visit = (node: RawNode) => { if (node._mergedVector && !node.children?.length && !isPath(node.type) && !isBasicShape(node.type)) found.push(node); for (const child of node.children ?? []) visit(child) }
  for (const node of raw.nodes) visit(node)
  return found
}

/** 子树里有没有蒙版形状。 */
export function hasMask(node: RawNode): boolean {
  return !!node.mask || (node.children ?? []).some(hasMask)
}

/**
 * 把单独读到的子树接回一个已合并的编组。
 * 合并出来的那张图不处理蒙版：不该显示的蒙版形状被画成一块灰，该被裁掉的内容也没有裁。
 * 单独按这个编组读一次能拿到它的子节点，接回来之后就由这里自己按蒙版拼图。
 * @param sub 以这个编组（或它在母版里的对应节点）为根读到的数据。
 */
export function graftMerged(raw: RawDsl, svgs: Map<string, string>, target: RawNode, sub: RawDsl, subSvgs: ReadonlyMap<string, string>): void {
  const source = sub.nodes[0]
  if (!source?.children?.length) return
  const prefix = target.id + '/'
  const clone = (node: RawNode): RawNode => ({ ...node, id: prefix + node.id, ...(node.children ? { children: node.children.map(clone) } : {}) })
  target.children = source.children.map(clone)
  delete target.path
  delete target._mergedVector
  svgs.delete(target.id)
  for (const [id, svg] of subSvgs) if (id !== source.id) svgs.set(prefix + id, svg)
  for (const [key, style] of Object.entries(sub.styles)) if (!(key in raw.styles)) raw.styles[key] = style
}

/**
 * 组件实例被整体缩放的比例。设计数据里实例自己的盒子是缩放后的，内部节点却还是母版的数值；
 * 母版在同一份数据里时直接比尺寸，否则看有没有一层「从原点铺满、宽高比与实例一致」的子节点（母版的底）。
 * 没有缩放或判断不了时返回 1。
 */
export function instanceScale(node: RawNode, nodes: ReadonlyMap<string, { node: RawNode }>): number {
  if (node.type !== 'INSTANCE') return 1
  const layout = node.layoutStyle ?? {}, width = layout.width ?? 0, height = layout.height ?? 0
  if (!(width > 0 && height > 0)) return 1
  const master = node.componentId ? nodes.get(node.componentId)?.node : undefined
  let size = master?.type === 'COMPONENT' && master.layoutStyle?.width && master.layoutStyle.height ? { width: master.layoutStyle.width, height: master.layoutStyle.height } : undefined
  if (!size) {
    for (const child of node.children ?? []) {
      const box = child.layoutStyle ?? {}
      if (Math.abs(box.relativeX ?? 0) > 0.5 || Math.abs(box.relativeY ?? 0) > 0.5 || !(box.width && box.height) || turn(child).rotate) continue
      if (!size || box.width > size.width) size = { width: box.width, height: box.height }
    }
  }
  if (!size) return 1
  const scale = width / size.width
  // 两个方向的比例一致才算整体缩放；差得很小的（四舍五入、描边外扩）不算。
  if (Math.abs(scale - height / size.height) > 0.02 * scale || Math.abs(scale - 1) < 0.03) return 1
  return scale
}

/**
 * 整理一份设计数据：建节点索引，算出各节点所在坐标系的缩放，把每个纯矢量子树拼成一张图形文件并算出它实际占的盒子。
 * @param vectors 每个矢量节点的原始 SVG 与组件实例属性；没有时矢量节点没有图形文件，记在 missing 里。
 */
export function prepareDocument(layerId: string, raw: RawDsl, vectors: { svgs: ReadonlyMap<string, string>; props?: ReadonlyMap<string, Record<string, string | number | boolean>> } = { svgs: new Map() }): MagicDocument {
  const root = raw.nodes[0]!
  const document: MagicDocument = { layerId, styles: raw.styles, root, nodes: new Map(), vectors: new Map(), scales: new Map(), props: vectors.props ?? new Map(), missing: [] }
  const { pureVector } = vectorClassifier(raw.styles)
  const composer = new VectorComposer(raw.styles, vectors.svgs)
  const index = (node: RawNode, parent: RawNode | undefined) => { if (!document.nodes.has(node.id)) document.nodes.set(node.id, { node, parent }); for (const child of node.children ?? []) index(child, node) }
  index(root, undefined)
  const visit = (node: RawNode, scale: number) => {
    if (scale !== 1) document.scales.set(node.id, scale)
    if (pureVector(node)) {
      const file = composer.file(node, scale)
      if (file) document.vectors.set(node.id, file); else document.missing.push(node.id)
      // 子树里的节点也记下缩放，单独导出其中一个时用得上。
      if (scale !== 1) { const mark = (child: RawNode) => { document.scales.set(child.id, scale); (child.children ?? []).forEach(mark) }; (node.children ?? []).forEach(mark) }
      return
    }
    const inner = scale * instanceScale(node, document.nodes)
    for (const child of node.children ?? []) visit(child, inner)
  }
  visit(root, 1)
  return document
}

/**
 * 给设计树用的数据：以 rootId 为根，矢量子树换成一个带真实盒子的节点（图形文件画到哪里，盒子就是哪里），
 * 缩放过的实例里盒子乘上缩放比例并带上 _scale（字号、描边由设计树按它换算），
 * 这样设计树、规格表与合成的导出结构说的是同一组数。
 */
export function documentDsl(document: MagicDocument, rootId: string): RawDsl | undefined {
  const entry = document.nodes.get(rootId)
  if (!entry) return undefined
  const convert = (node: RawNode): RawNode => {
    const file = document.vectors.get(node.id)
    if (file) return { type: 'PATH', id: node.id, name: node.name, layoutStyle: { width: file.box.width, height: file.box.height, relativeX: file.box.x, relativeY: file.box.y }, ...(node.opacity !== undefined ? { opacity: node.opacity } : {}), ...(node.blendMode ? { blendMode: node.blendMode } : {}), ...(node.mask ? { mask: node.mask } : {}), ...(node.maskVisible ? { maskVisible: true } : {}), path: [{}] }
    const scale = document.scales.get(node.id) ?? 1
    const layout = node.layoutStyle
    let scaled: RawNode = scale === 1 || !layout ? node : { ...node, _scale: scale, layoutStyle: { ...layout, width: (layout.width ?? 0) * scale, height: (layout.height ?? 0) * scale, relativeX: (layout.relativeX ?? 0) * scale, relativeY: (layout.relativeY ?? 0) * scale }, ...(node.borderRadius ? { borderRadius: scaleLengths(node.borderRadius, scale) } : {}) }
    // 蒙版组的盒子按蒙版算，与合成的导出结构一致。
    const clipped = maskedSize(node, document.vectors, scale * instanceScale(node, document.nodes))
    if (clipped && scaled.layoutStyle) scaled = { ...scaled, layoutStyle: { ...scaled.layoutStyle, width: clipped.width, height: clipped.height } }
    return node.children?.length ? { ...scaled, children: node.children.map(convert) } : scaled
  }
  return { styles: document.styles, nodes: [convert(entry.node)] }
}

/** 短哈希：过长的节点 ID 截断后用它保证文件名不撞。 */
function shortHash(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}

/** 素材文件名：图层名加节点 ID，只留文件系统与 URL 都安全的字符。 */
export function assetStem(name: string, id: string): string {
  const safe = name.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'node'
  const tail = id.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return safe + '-' + (tail.length > 36 ? tail.slice(-24).replace(/^-+/, '') + '-' + shortHash(id) : tail)
}

type Mode = 'root' | 'absolute' | 'flow'
interface FlexInfo { flexDirection?: string; justifyContent?: string; alignItems?: string; flexWrap?: string; gap?: string; padding?: string; mainSizing?: string; crossSizing?: string }

/** 把一个节点及其子树写成 HTML，同时收集用到的素材。 */
class HtmlWriter {
  readonly assets = new Map<string, ExportAsset>()
  private readonly images = new Map<string, string>()
  constructor(private readonly document: MagicDocument, private readonly expand: boolean, private readonly exportRoot: string) {}

  private paint(key: string | undefined) { return paint(this.document.styles, key) }

  private imageFile(node: RawNode, url: string): string {
    const known = this.images.get(url)
    if (known) return known
    const extension = /\.(png|jpe?g|webp|gif|avif)(?:$|[?#])/i.exec(url)?.[1]?.toLowerCase() ?? 'png'
    const path = 'asset/images/' + assetStem(node.name ?? 'image', node.id) + '.' + extension
    this.images.set(url, path)
    this.assets.set(path, { path, kind: 'image', url })
    return path
  }

  private vectorFile(node: RawNode, file: VectorFile, folder: 'icons' | 'shapes' = 'icons'): string {
    const path = 'asset/' + folder + '/' + (folder === 'shapes' ? 'mask-' : '') + assetStem(node.name ?? 'vector', node.id) + '.svg'
    this.assets.set(path, { path, kind: 'svg', content: file.svg })
    return path
  }

  /** 位置：区块根是定位基准；自动布局的子项随文档流；其余相对父节点绝对定位，后面的兄弟在上层。 */
  private position(mode: Mode, x: number, y: number, index: number): string[] {
    return mode === 'root' ? ['position: relative'] : mode === 'absolute' ? ['position: absolute', 'left: ' + px(x), 'top: ' + px(y), 'z-index: ' + index] : []
  }

  /** 各类节点共用的外观：不透明度、混合模式、旋转与翻转。 */
  private look(node: RawNode, transform = true): string[] {
    const turned = transform ? cssTransform(node) : undefined
    return [...(node.opacity !== undefined && node.opacity < 0.995 ? ['opacity: ' + fmt(node.opacity)] : []), ...(node.blendMode ? ['mix-blend-mode: ' + node.blendMode] : []), ...(turned ? ['transform: ' + turned] : [])]
  }

  /** 形状与容器的描边：稿面的描边不占布局，写成 outline，内外对齐用 outline-offset 表达。 */
  private stroke(node: RawNode, scale: number): string[] {
    const width = (number(node.strokeWidth) ?? 0) * scale, color = this.paint(node.strokeColor).css
    if (!width || !color) return []
    const solid = /gradient\(/.test(color) ? firstColor(color) ?? color : color
    const offset = node.strokeAlign === 'inside' ? -width : node.strokeAlign === 'outside' ? 0 : -width / 2
    return ['outline: ' + px(width) + ' ' + (node.strokeType && node.strokeType !== 'solid' ? 'dashed' : 'solid') + ' ' + solid, ...(offset ? ['outline-offset: ' + px(offset)] : [])]
  }

  private effects(node: RawNode, scale: number): string[] {
    const value = node.effect ? this.document.styles[node.effect]?.value : undefined
    if (!Array.isArray(value)) return []
    const shadows = value.filter((item): item is string => typeof item === 'string').map(item => /^\s*box-shadow\s*:\s*([\s\S]*?);?\s*$/i.exec(item)?.[1]).filter((item): item is string => !!item)
    return shadows.length ? ['box-shadow: ' + scaleLengths(shadows.join(', '), scale)] : []
  }

  /** 自动布局子项的尺寸：交叉轴拉满、主轴占满剩余空间时不写对应方向的固定值。 */
  private flowSizing(node: RawNode, parent: RawNode | undefined, mode: Mode): { width: boolean; height: boolean; styles: string[] } {
    if (mode !== 'flow') return { width: true, height: true, styles: [] }
    const row = (parent?.flexContainerInfo as FlexInfo | undefined)?.flexDirection !== 'column'
    const stretch = node.alignSelf === 'STRETCH', grow = !!node.flexGrow
    return { width: !(row ? grow : stretch), height: !(row ? stretch : grow), styles: [...(stretch ? ['align-self: stretch'] : []), ...(grow ? ['flex: 1 0 0'] : ['flex: none'])] }
  }

  private open(tag: string, node: RawNode, styles: string[], extra = ''): string {
    return '<' + tag + ' data-node-id="' + escapeAttribute(node.id) + '" data-name="' + escapeAttribute(node.name ?? node.type) + '"' + (styles.length ? ' style="' + escapeAttribute(styles.join('; ')) + '"' : '') + extra
  }

  /** @param scale 节点所在坐标系的缩放：它自己的盒子与数值都乘这个比例。 */
  node(node: RawNode, parent: RawNode | undefined, index: number, mode: Mode, depth: number, scale: number): string {
    const pad = '  '.repeat(depth), layout = node.layoutStyle ?? {}
    const x = (layout.relativeX ?? 0) * scale, y = (layout.relativeY ?? 0) * scale
    // 蒙版组的盒子按蒙版算（见 maskedSize）。
    const clipped = maskedSize(node, this.document.vectors, scale * instanceScale(node, this.document.nodes))
    const width = clipped?.width ?? (layout.width ?? 0) * scale, height = clipped?.height ?? (layout.height ?? 0) * scale
    const flow = this.flowSizing(node, parent, mode)
    const vector = this.document.vectors.get(node.id)
    if (vector) {
      // 纯矢量子树：一张图形文件，摆在它实际画出来的盒子上；翻转、旋转与缩放已经画在文件里。
      const path = this.vectorFile(node, vector)
      // 随文档流的图形：占位按节点的布局盒算，画出来超出盒子的部分（描边、投影）用负外边距让出去，不撑大自动布局。
      const margins = mode === 'flow' ? [vector.box.y - y, x + width - vector.box.x - vector.box.width, y + height - vector.box.y - vector.box.height, vector.box.x - x] : []
      const styles = [...this.position(mode, vector.box.x, vector.box.y, index), 'width: ' + px(vector.box.width), 'height: ' + px(vector.box.height), ...(margins.some(value => Math.abs(value) > 0.25) ? ['margin: ' + margins.map(px).join(' ')] : []), ...flow.styles, ...this.look(node, false)]
      return pad + this.open('img', node, styles, ' src="./' + path + '" />')
    }
    if (node.type === 'TEXT') return pad + this.text(node, mode, index, flow, scale)
    const filled = this.paint(node.fill)
    const children = node.children ?? []
    const radius = node.borderRadius ? scaleLengths(node.borderRadius, scale) : ''
    if (!children.length && filled.image && node.type !== 'INSTANCE') {
      const path = this.imageFile(node, filled.image)
      const styles = [...this.position(mode, x, y, index), 'width: ' + px(width), 'height: ' + px(height), 'object-fit: cover', ...(radius ? ['border-radius: ' + radius] : []), ...this.stroke(node, scale), ...flow.styles, ...this.look(node)]
      return pad + this.open('img', node, styles, ' src="./' + path + '" />')
    }
    const flex = node.flexContainerInfo as FlexInfo | undefined
    const row = flex?.flexDirection !== 'column'
    // 自动布局里尺寸取「自适应」的方向由内容撑开，不写固定值。
    const hugWidth = !!flex && (row ? flex.mainSizing : flex.crossSizing) === 'auto', hugHeight = !!flex && (row ? flex.crossSizing : flex.mainSizing) === 'auto'
    const styles: string[] = []
    if (!hugWidth && flow.width) styles.push('width: ' + px(width))
    if (!hugHeight && flow.height) styles.push('height: ' + px(height))
    if (flex) {
      // 区块根宽度自适应时用 inline-flex：单独打开导出文件，块级的 flex 会被撑到视口宽，那不是稿面的宽度。
      styles.push('display: ' + (mode === 'root' && hugWidth ? 'inline-flex' : 'flex'), 'flex-direction: ' + (row ? 'row' : 'column'), 'justify-content: ' + (flex.justifyContent ?? 'flex-start'), 'align-items: ' + (flex.alignItems ?? 'flex-start'))
      if (flex.flexWrap) styles.push('flex-wrap: ' + flex.flexWrap)
      if (flex.gap) styles.push('gap: ' + scaleLengths(flex.gap, scale))
      if (flex.padding) styles.push('padding: ' + scaleLengths(flex.padding, scale))
    }
    if (filled.css) styles.push('background: ' + filled.css)
    else if (filled.image) styles.push('background: url(./' + this.imageFile(node, filled.image) + ') center / cover no-repeat')
    if (radius) styles.push('border-radius: ' + radius)
    styles.push(...this.stroke(node, scale), ...this.effects(node, scale))
    styles.push(...this.position(mode, x, y, index), ...flow.styles)
    // 随文档流的容器要给自己绝对定位的子节点当定位基准。
    if (mode === 'flow' && !flex && children.length) styles.push('position: relative')
    styles.push(...this.look(node))
    const instance = node.type === 'INSTANCE'
    if (instance && !this.expand && node.id !== this.exportRoot) {
      // 结构总览里组件实例不展开：内部结构在它自己的区块导出里。
      const props = this.document.props.get(node.id)
      const name = node.componentInfo?.name ?? node.name ?? ''
      return pad + this.open('ui-component', node, styles, ' name="' + escapeAttribute(name) + '" props=\'' + JSON.stringify(props ?? {}).replace(/&/g, '&amp;').replace(/'/g, '&#39;') + '\'></ui-component>')
    }
    const inner = scale * instanceScale(node, this.document.nodes)
    // 画板根节点、整体缩放过的实例都裁掉超出的内容，与画布一致。
    if ((!parent && node.type === 'FRAME') || inner !== scale) styles.push('overflow: hidden')
    const extra = node.type === 'COMPONENT' || instance ? ' data-type="' + (instance ? 'instance' : 'component') + '"' : ''
    if (!children.length) return pad + this.open('div', node, styles, extra + '></div>')
    const body = flex ? children.map((child, position) => this.node(child, node, position, 'flow', depth + 1, inner)) : this.masked(node, children, styles, depth, inner, width, height)
    return pad + this.open('div', node, styles, extra + '>') + '\n' + body.join('\n') + '\n' + pad + '</div>'
  }

  /**
   * 绝对定位的一组子节点，带蒙版时把蒙版之后的同级节点裁进蒙版形状。
   * 蒙版排在第一位、是矩形而且与容器一样大时，直接给容器写 overflow: hidden 与圆角；
   * 其余情况用一个铺满容器的无名层包住蒙版与被裁的节点，矩形用 clip-path，不规则形状用 mask-image。
   * 这一层不做定位（不写 position），里面的节点仍然相对容器绝对定位：坐标不变，定位基准也还是稿面里的父节点。
   */
  private masked(node: RawNode, children: readonly RawNode[], styles: string[], depth: number, scale: number, boxWidth: number, boxHeight: number): string[] {
    const at = children.findIndex(child => child.mask)
    const plain = (list: readonly RawNode[], offset: number, level: number, flat = false) => list.map((child, position) => this.node(child, node, flat ? 0 : offset + position, 'absolute', level, scale))
    if (at === -1) return plain(children, 0, depth + 1)
    const mask = children[at]!, layout = mask.layoutStyle ?? {}
    const vector = this.document.vectors.get(mask.id)
    const rect: Box = vector?.box ?? { x: (layout.relativeX ?? 0) * scale, y: (layout.relativeY ?? 0) * scale, width: (layout.width ?? 0) * scale, height: (layout.height ?? 0) * scale }
    const sameBox = Math.abs(rect.x) <= 0.5 && Math.abs(rect.y) <= 0.5 && Math.abs(rect.width - boxWidth) <= 0.5 && Math.abs(rect.height - boxHeight) <= 0.5
    const visible = mask.maskVisible ? [mask] : []
    const maskRadius = mask.borderRadius ? scaleLengths(mask.borderRadius, scale) : ''
    if (!vector && at === 0 && sameBox) {
      styles.push('overflow: hidden', ...(maskRadius && !styles.some(style => style.startsWith('border-radius')) ? ['border-radius: ' + maskRadius] : []))
      return plain([...visible, ...children.slice(1)], visible.length ? 0 : 1, depth + 1)
    }
    let clip: string[]
    if (vector) {
      // 不规则形状：蒙版自己显示时它已经是一张图标文件，直接拿来当蒙版；不显示时单独存到 shapes。
      const path = this.vectorFile(mask, vector, mask.maskVisible ? 'icons' : 'shapes')
      const size = px(vector.box.width) + ' ' + px(vector.box.height), place = px(vector.box.x) + ' ' + px(vector.box.y)
      clip = ['-webkit-mask-image: url(./' + path + ')', 'mask-image: url(./' + path + ')', '-webkit-mask-size: ' + size, 'mask-size: ' + size, '-webkit-mask-position: ' + place, 'mask-position: ' + place, '-webkit-mask-repeat: no-repeat', 'mask-repeat: no-repeat']
    } else {
      clip = ['clip-path: inset(' + [rect.y, boxWidth - rect.x - rect.width, boxHeight - rect.y - rect.height, rect.x].map(px).join(' ') + (maskRadius ? ' round ' + maskRadius : '') + ')']
    }
    const pad = '  '.repeat(depth + 1)
    const inside = plain([...visible, ...children.slice(at + 1)], visible.length ? at : at + 1, depth + 2)
    const wrapper = pad + '<div style="' + escapeAttribute(['width: ' + px(boxWidth), 'height: ' + px(boxHeight), ...clip].join('; ')) + '">\n' + inside.join('\n') + '\n' + pad + '</div>'
    // 蒙版层没有 z-index，按书写顺序叠在前面的兄弟之上：前面的兄弟也都不抬层级，免得反过来盖住它。
    return [...plain(children.slice(0, at), 0, depth + 1, true), wrapper]
  }

  /** 文字节点：单行文字宽度随内容；定宽文字写宽度并换行。各段样式不同时取最长的一段，逐段的取值在设计树文件里。 */
  private text(node: RawNode, mode: Mode, index: number, flow: { width: boolean; height: boolean; styles: string[] }, scale: number): string {
    const layout = node.layoutStyle ?? {}
    const runs = node.text ?? []
    const content = runs.map(run => run.text ?? '').join('')
    const main = [...runs].sort((a, b) => (b.text ?? '').length - (a.text ?? '').length)[0]
    const font = (main?.font ? this.document.styles[main.font]?.value : undefined) as { family?: string; size?: number; weight?: string | number; lineHeight?: string | number; letterSpacing?: string | number; decoration?: string; case?: string } | undefined
    const color = this.paint(node.textColor?.[0]?.color ?? node.fill).css
    const gradient = !!color && /gradient\(/.test(color)
    const styles: string[] = []
    if (gradient) styles.push('background-image: ' + color, 'background-clip: text', '-webkit-background-clip: text', 'text-fill-color: transparent', '-webkit-text-fill-color: transparent')
    else if (color) styles.push('color: ' + color)
    if (font?.size) styles.push('font-size: ' + px(font.size * scale))
    if (font?.family) styles.push('font-family: ' + font.family)
    if (node.textAlign) styles.push('text-align: ' + node.textAlign)
    if (number(font?.weight)) styles.push('font-weight: ' + number(font?.weight))
    const lineHeight = font?.lineHeight === undefined || font.lineHeight === 'auto' ? undefined : /^[\d.]+$/.test(String(font.lineHeight)) ? px(Number(font.lineHeight) * scale) : scaleLengths(String(font.lineHeight), scale)
    if (lineHeight) styles.push('line-height: ' + lineHeight)
    const spacing = font?.letterSpacing === undefined || font.letterSpacing === 'auto' ? undefined : /%$/.test(String(font.letterSpacing)) ? fmt(parseFloat(String(font.letterSpacing)) / 100) + 'em' : /^-?[\d.]+$/.test(String(font.letterSpacing)) ? px(Number(font.letterSpacing) * scale) : scaleLengths(String(font.letterSpacing), scale)
    if (spacing && spacing !== '0em' && spacing !== '0px') styles.push('letter-spacing: ' + spacing)
    if (font?.decoration && font.decoration !== 'none') styles.push('text-decoration: ' + (/strike|through/i.test(font.decoration) ? 'line-through' : 'underline'))
    if (font?.case && font.case !== 'none') styles.push('text-transform: ' + (/upper/i.test(font.case) ? 'uppercase' : /lower/i.test(font.case) ? 'lowercase' : 'capitalize'))
    // 文字描边。纯色字：-webkit-text-stroke 加 paint-order，外描边的线宽写两倍，由填充盖住内侧一半。
    // 渐变字的填充是透明的（渐变靠背景裁切显示），盖不住描边的内侧一半，改用四个方向的 drop-shadow 在字形外面长出一圈。
    const strokeWidth = (number(node.strokeWidth) ?? 0) * scale, stroke = this.paint(node.strokeColor).css
    if (strokeWidth && stroke) {
      const solid = /gradient\(/.test(stroke) ? firstColor(stroke) ?? stroke : stroke
      if (gradient && node.strokeAlign !== 'inside') { const reach = px(node.strokeAlign === 'outside' ? strokeWidth : strokeWidth / 2); styles.push('filter: ' + [[reach, '0'], ['-' + reach, '0'], ['0', reach], ['0', '-' + reach]].map(([dx, dy]) => 'drop-shadow(' + dx + ' ' + dy + ' 0 ' + solid + ')').join(' ')) }
      else styles.push('-webkit-text-stroke: ' + px(node.strokeAlign === 'outside' ? strokeWidth * 2 : strokeWidth) + ' ' + solid, 'paint-order: stroke fill')
    }
    // 文字自己是区块根：行内元素不认宽度，行高也按行内盒算；写成 inline-block，和它在页面上绝对定位后的样子一致。
    if (mode === 'root') styles.push('display: inline-block')
    if (node.textMode === 'single-line' || !node.textMode) styles.push('white-space: nowrap')
    else if (flow.width) styles.push('width: ' + px((layout.width ?? 0) * scale))
    styles.push(...this.position(mode, (layout.relativeX ?? 0) * scale, (layout.relativeY ?? 0) * scale, index), ...flow.styles.filter(style => style !== 'flex: none'), ...this.look(node))
    return this.open('span', node, styles, '>') + content.split(/\r?\n/).map(escapeText).join('<br />') + '</span>'
  }
}

/**
 * 合成一个节点的导出结构。
 * @param options.expand 是否展开组件实例：结构总览（根节点）不展开，区块导出展开。
 * @param options.standalone 是否包成完整的 HTML 文档（区块导出文件）。
 * @returns 节点不在这份数据里时为 undefined。
 */
export function synthesize(document: MagicDocument, nodeId: string, options: { expand: boolean; standalone: boolean }): Synthesized | undefined {
  const entry = document.nodes.get(nodeId)
  if (!entry) return undefined
  const writer = new HtmlWriter(document, options.expand, nodeId)
  // 被导出的节点自己是定位基准：它在父节点里的位置不写进导出。
  const body = writer.node(entry.node, nodeId === document.root.id ? undefined : entry.parent, 0, 'root', 0, document.scales.get(nodeId) ?? 1)
  const name = entry.node.name ?? entry.node.type
  const assets = [...writer.assets.values()]
  const html = options.standalone
    ? '<!DOCTYPE html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>' + escapeText(name) + '</title>\n    <style>\n      *,*::before,*::after { box-sizing: border-box }\n      body { padding: 0; margin: 0 }\n      p { margin: 0 }\n    </style>\n  </head>\n  <body>\n' + body + '\n\n  </body>\n</html>\n'
    : body + '\n'
  return { nodeId, name, html, assets, counts: { images: assets.filter(asset => asset.path.startsWith('asset/images/')).length, icons: assets.filter(asset => asset.path.startsWith('asset/icons/')).length, shapes: assets.filter(asset => asset.path.startsWith('asset/shapes/')).length } }
}
