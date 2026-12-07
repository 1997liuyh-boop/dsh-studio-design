/**
 * 设计稿之外的切图。
 * 设计师常把切好的图摆在画板外面（整块的按钮、面板的边框、整页的背景），或者直接发文件；稿面里对应的那个节点
 * 还是一堆图层。这些图和稿面节点的名字多半对不上（切图叫「模块3」，稿面里叫「容器 129776」），同尺寸的又常有好几个，
 * 所以对应关系由用户在需求里写明，一行一条：
 *   切图 <稿面节点>：<来源>                    整个节点换成这张图，里面的图层不再画；
 *   切图 <稿面节点> 背景：<来源>               这张图当容器的背景（铺满），容器里的内容照常排；
 *   切图 <稿面节点> 背景：<上>、<中>、<下>      三段式背景：上下两段固定，中间一段随内容拉伸（左、中、右同理）。
 * 稿面节点写图层名、节点 ID 或语义别名（整张页面写「页面」）；来源写切图图层的 MasterGo 链接、同一页里的节点 ID，
 * 或项目里的图片文件路径。
 * 这里是纯计算：解析需求、算摆放尺寸、改写骨架的元素树。取图在 reader.ts。
 */
import type { SkeletonElement } from './layoutSkeleton.ts'

type Decl = [property: string, value: string]

export type SlicePart = 'start' | 'middle' | 'end'

export interface SliceSource {
  /** 需求里写的原文。 */
  text: string
  /** node = 画布里的切图图层；file = 项目里的图片文件；unknown = 认不出来。 */
  kind: 'node' | 'file' | 'unknown'
  nodeId?: string
  /** 链接里带的文件与页面；只写节点 ID 时没有，按设计稿所在的文件与页面取。 */
  fileId?: string
  pageId?: string
  /** 项目相对路径。 */
  path?: string
  /** 三段式背景里它是哪一段。 */
  part?: SlicePart
}

export interface SliceRequest {
  /** 归一后的写法：判断两次需求点的是不是同一批切图。 */
  key: string
  /** 稿面节点：图层名、节点 ID 或别名。 */
  target: string
  mode: 'replace' | 'background'
  /** 三段式背景的方向：y = 上中下，x = 左中右。 */
  axis?: 'x' | 'y'
  sources: SliceSource[]
  /** 这一行写得不对（来源认不出来、张数不对）：不取图，原因写进还原方案。 */
  problem?: string
}

const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|avif|svg)$/i
const PART_LABEL: Record<string, { part: SlicePart; axis: 'x' | 'y' }> = {
  上: { part: 'start', axis: 'y' }, 顶: { part: 'start', axis: 'y' }, top: { part: 'start', axis: 'y' },
  中: { part: 'middle', axis: 'y' }, 中间: { part: 'middle', axis: 'y' }, middle: { part: 'middle', axis: 'y' }, center: { part: 'middle', axis: 'y' },
  下: { part: 'end', axis: 'y' }, 底: { part: 'end', axis: 'y' }, bottom: { part: 'end', axis: 'y' },
  左: { part: 'start', axis: 'x' }, left: { part: 'start', axis: 'x' },
  右: { part: 'end', axis: 'x' }, right: { part: 'end', axis: 'x' },
}
const unquote = (text: string) => text.trim().replace(/^[「“"'`<]+|[」”"'`>]+$/g, '').trim()

/** 「节点」与「来源」之间的分隔：全角冒号、等号、箭头，或不夹在两个数字之间的半角冒号（164:77634 是节点 ID，不是分隔）。 */
function separatorAt(body: string): { index: number; length: number } | undefined {
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]!
    if (char === '：' || char === '=' || char === '→' || char === '←') return { index, length: 1 }
    if ((char === '-' && body[index + 1] === '>') || (char === '<' && body[index + 1] === '-')) return { index, length: 2 }
    if (char === ':' && !(/\d/.test(body[index - 1] ?? '') && /\d/.test(body[index + 1] ?? ''))) return { index, length: 1 }
  }
  return undefined
}

function sourceOf(text: string): SliceSource {
  const value = unquote(text)
  if (/^https:\/\/mastergo\.com\//i.test(value)) {
    try {
      const url = new URL(value.replace(/&amp;/g, '&')), nodeId = url.searchParams.get('layer_id') ?? '', page = url.searchParams.get('page_id') ?? ''
      const fileId = url.pathname.split('/')[1] === 'file' ? url.pathname.split('/')[2] ?? '' : url.searchParams.get('file') ?? ''
      if (nodeId) return { text: value, kind: 'node', nodeId, ...(fileId ? { fileId } : {}), ...(page && page !== 'M' ? { pageId: page } : {}) }
    } catch (error) { /* 不是完整的链接 */ }
    return { text: value, kind: 'unknown' }
  }
  if (/^\d+:\d+$/.test(value)) return { text: value, kind: 'node', nodeId: value }
  if (IMAGE_FILE.test(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return { text: value, kind: 'file', path: value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '') }
  return { text: value, kind: 'unknown' }
}

/**
 * 需求里的「切图 <稿面节点>[ 背景]：<来源>」。只认整行这样写的；来源一个都认不出来的行当作普通的话，不理会。
 * 同一个节点写了两次时以后一次为准。
 */
export function requestedSlices(request: string): SliceRequest[] {
  const found = new Map<string, SliceRequest>()
  // 一行里用分号、句号连着写了好几条的，拆成一行一条。
  const text = request.replace(/[；;。][ \t]*(?=(?:背景切图|外部切图|切图|切圖)[ \t]+\S)/g, '\n')
  for (const [, keyword, body] of text.matchAll(/^[ \t]*(?:[-*·•][ \t]*)?(?:\d+[.、)）][ \t]*)?(背景切图|外部切图|切图|切圖)[ \t]+(\S.*)$/gm)) {
    const split = separatorAt(body!)
    if (!split) continue
    let target = unquote(body!.slice(0, split.index)), mode: SliceRequest['mode'] = keyword === '背景切图' ? 'background' : 'replace'
    // 「模块3 背景」「模块3（背景）」「模块3 的背景图」：这张图当背景。图层名本身就叫「背景」的不算。
    const stripped = target.replace(/[ \t]*[（(]?[ \t]*(?:的)?(?:背景图?|底图|background)[ \t]*[）)]?$/i, '')
    if (stripped !== target && unquote(stripped)) { target = unquote(stripped); mode = 'background' }
    if (!target || target.length > 80) continue
    const sources: SliceSource[] = []
    let label: { part: SlicePart; axis: 'x' | 'y' } | undefined, axis: 'x' | 'y' | undefined, labelled = false
    for (const raw of body!.slice(split.index + split.length).split(/[、，,；;。\s]+/)) {
      let token = unquote(raw)
      if (!token) continue
      // 「上 164:1」「上=164:1」「上：a.png」：段名可以单独一个词，也可以连着写。
      const whole = PART_LABEL[token.toLowerCase()]
      if (whole) { label = whole; continue }
      const prefixed = token.match(/^(上|顶|中间|中|下|底|左|右|top|middle|center|bottom|left|right)[=:：](.+)$/i)
      if (prefixed) { label = PART_LABEL[prefixed[1]!.toLowerCase()]; token = unquote(prefixed[2]!) }
      const source = sourceOf(token)
      if (label) { source.part = label.part; labelled = true; if (label.part !== 'middle' || !axis) axis = label.part === 'middle' ? axis ?? label.axis : label.axis }
      label = undefined
      sources.push(source)
    }
    if (!sources.some(source => source.kind !== 'unknown')) continue
    const entry: SliceRequest = { key: '', target, mode, sources }
    const unknown = sources.filter(source => source.kind === 'unknown')
    if (unknown.length) entry.problem = '来源「' + unknown.map(source => source.text.slice(0, 60)).join('」「') + '」认不出来：写切图图层的 MasterGo 链接（要带 layer_id）、同一页里的节点 ID，或项目里的图片文件路径'
    else if (sources.length === 3) {
      // 三张就是三段式背景：没写段名的按上、中、下的顺序。
      entry.mode = 'background'
      entry.axis = axis ?? 'y'
      if (!labelled) sources.forEach((source, order) => { source.part = (['start', 'middle', 'end'] as const)[order] })
      const parts = new Set(sources.map(source => source.part))
      if (parts.size !== 3 || parts.has(undefined)) entry.problem = '三段式背景要上、中、下（或左、中、右）各一张'
      else sources.sort((a, b) => ['start', 'middle', 'end'].indexOf(a.part!) - ['start', 'middle', 'end'].indexOf(b.part!))
    } else if (sources.length !== 1) entry.problem = '一个节点对应一张切图；当背景用时可以给上、中、下三张（现在给了 ' + sources.length + ' 张）'
    else delete sources[0]!.part
    entry.key = [entry.mode, entry.axis ?? '', target, ...sources.map(source => source.kind === 'node' ? (source.fileId ?? '') + '#' + source.nodeId : source.kind === 'file' ? source.path : source.text)].join('|')
    found.set(target, entry)
  }
  return [...found.values()]
}

/** 两批切图要求是不是同一批（与顺序无关）。 */
export const sliceKeys = (keys: readonly string[]) => [...keys].sort().join('\n')

/**
 * 切图按稿面多大摆。
 * 画布里截的图知道是几倍（scale）；项目里的文件不知道，取折算后最接近节点盒子的倍数（1、2、3 倍）。
 * 折算后和节点盒子差不到 3% 的按盒子摆（fit）；差得多的——切图带着盒子外的投影、光晕，或干脆比节点大一圈——
 * 按切图自己的尺寸居中摆在盒子上，盒子照旧占位，返回四边各伸出多少（比盒子小时是负数）。
 */
export function slicePlacement(pixel: { width: number; height: number }, box: { width: number; height: number }, scale?: number): { width: number; height: number; scale: number; fit: boolean; bleed?: { left: number; top: number; right: number; bottom: number } } {
  const distance = (factor: number) => Math.abs(Math.log(pixel.width / factor / Math.max(1, box.width))) + Math.abs(Math.log(pixel.height / factor / Math.max(1, box.height)))
  const used = scale ?? [1, 2, 3].reduce((best, factor) => distance(factor) < distance(best) - 1e-9 ? factor : best, 1)
  const width = Math.round(pixel.width / used * 10) / 10, height = Math.round(pixel.height / used * 10) / 10
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1.5, b * 0.03)
  if (box.width <= 0 || box.height <= 0 || (near(width, box.width) && near(height, box.height))) return { width, height, scale: used, fit: true }
  const x = Math.round((width - box.width) / 2 * 10) / 10, y = Math.round((height - box.height) / 2 * 10) / 10
  return { width, height, scale: used, fit: false, bleed: { left: x, top: y, right: x, bottom: y } }
}

export interface ExternalBackground {
  nodeId: string
  /** 一张（铺满）或三张（起、中、止）；路径相对项目根，尺寸是图片像素。 */
  images: { path: string; pixelWidth?: number; pixelHeight?: number }[]
  axis?: 'x' | 'y'
  /** 容器在稿面里的尺寸：三段式按它把首尾两段折成稿面像素。 */
  box: { width: number; height: number }
}
export interface ExternalBackgroundResult {
  /** ok = 写成了背景；leaf = 这个节点在骨架里是一张图或一段文字，没有内容可留；missing = 骨架里没有这个节点；size = 三段式缺图片尺寸。 */
  status: 'ok' | 'leaf' | 'missing' | 'size'
  /** 不再画的垫底图层（一层一个名字）。 */
  layers: string[]
  /** 这些图层与它们的子孙的节点 ID：页面上没有它们的元素是对的。 */
  nodes: string[]
  /** 容器原来自己有背景（底色、渐变或底图），已经拿掉。 */
  replaced: boolean
}

const has = (element: SkeletonElement, property: string, value?: string) => element.decls.some(([name, current]) => name === property && (value === undefined || current === value))
/** 垫在内容下面的装饰图层：骨架里它们是绝对定位、z-index 为 -1 的子元素。 */
const behind = (element: SkeletonElement) => has(element, 'position', 'absolute') && has(element, 'z-index', '-1')
const px = (value: number) => Math.round(value * 10) / 10 + 'px'
const url = (path: string) => 'url(/' + path.replace(/^\/+/, '') + ')'

/**
 * 背景的写法。一张：铺满容器。三张：首尾两段按容器的宽（左中右时按高）等比折成稿面像素、贴两头，
 * 中间一段铺在两段之间、随容器拉伸——容器里的内容多了少了，上下的花边不变形。
 */
export function externalBackgroundValue(item: ExternalBackground): string | undefined {
  if (item.images.length === 1) return url(item.images[0]!.path) + ' 0px 0px / 100% 100% no-repeat'
  if (item.images.length !== 3 || item.images.some(image => !image.pixelWidth || !image.pixelHeight)) return undefined
  const [start, middle, end] = item.images as [ExternalBackground['images'][number], ExternalBackground['images'][number], ExternalBackground['images'][number]]
  if (item.axis === 'x') {
    const first = start.pixelWidth! * item.box.height / start.pixelHeight!, last = end.pixelWidth! * item.box.height / end.pixelHeight!
    return [url(start.path) + ' 0px 0px / ' + px(first) + ' 100% no-repeat', url(end.path) + ' 100% 0px / ' + px(last) + ' 100% no-repeat', url(middle.path) + ' ' + px(first) + ' 0px / calc(100% - ' + px(first + last) + ') 100% no-repeat'].join(', ')
  }
  const first = start.pixelHeight! * item.box.width / start.pixelWidth!, last = end.pixelHeight! * item.box.width / end.pixelWidth!
  return [url(start.path) + ' 0px 0px / 100% ' + px(first) + ' no-repeat', url(end.path) + ' 0px 100% / 100% ' + px(last) + ' no-repeat', url(middle.path) + ' 0px ' + px(first) + ' / 100% calc(100% - ' + px(first + last) + ') no-repeat'].join(', ')
}

/**
 * 把外部切图写成容器的背景：容器原来的背景与投影、垫在内容下面的装饰图层都由这张图代替，内容照常排。
 * 压在内容上面的图层（角标、悬浮件）不动——那不是背景。
 */
export function applyExternalBackgrounds(page: SkeletonElement, items: readonly ExternalBackground[]): { page: SkeletonElement; results: Map<string, ExternalBackgroundResult> } {
  const wanted = new Map(items.map(item => [item.nodeId, item] as const)), results = new Map<string, ExternalBackgroundResult>()
  const rebuild = (element: SkeletonElement): SkeletonElement => {
    const item = element.id ? wanted.get(element.id) : undefined
    if (!item || results.has(item.nodeId)) return { ...element, children: element.children.map(rebuild) }
    if (element.tag === 'img' || element.text !== undefined || !element.children.length) { results.set(item.nodeId, { status: 'leaf', layers: [], nodes: [], replaced: false }); return element }
    const value = externalBackgroundValue(item)
    if (!value) { results.set(item.nodeId, { status: 'size', layers: [], nodes: [], replaced: false }); return { ...element, children: element.children.map(rebuild) } }
    const layers: string[] = [], nodes: string[] = []
    const collect = (layer: SkeletonElement) => { if (layer.id) nodes.push(layer.id); layer.children.forEach(collect) }
    for (const layer of element.children.filter(behind)) { layers.push(layer.name ?? layer.id ?? layer.tag); collect(layer) }
    const replaced = element.decls.some(([property]) => property === 'background' || property === 'box-shadow')
    results.set(item.nodeId, { status: 'ok', layers, nodes, replaced })
    const decls: Decl[] = [...element.decls.filter(([property]) => property !== 'background' && property !== 'box-shadow'), ['background', value]]
    return { ...element, decls, children: element.children.filter(child => !behind(child)).map(rebuild) }
  }
  const next = rebuild(page)
  for (const item of items) if (!results.has(item.nodeId)) results.set(item.nodeId, { status: 'missing', layers: [], nodes: [], replaced: false })
  return { page: next, results }
}
