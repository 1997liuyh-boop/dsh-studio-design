/**
 * 垫底的装饰图层合成一张背景图。
 * 活动页的面板底下常叠着四五层装饰（底板、彩带、角花、星星）：骨架以前逐层定位，一个面板就是五六个
 * absolute left-[..] top-[..] w-[..] h-[..]。开发拿到这种稿子会把它们切成一张面板背景图——这里照这个做法：
 * 同一个容器下面连续的装饰图层在浏览器里合成一张透明底的图，写成容器自己的 background；
 * 伸到容器外面的合成一张图、只留一个定位元素。
 * 切图的习惯也一并照做：
 *   · 容器自己已经有几张背景图时，一起并进这张合成图——一个面板一张底图，不是三层背景再叠一张图；
 *   · 合成图按实际画出来的像素裁边（转过角度的图层外接矩形比画面大一圈，按盒子算会被误判成伸出容器）；
 *   · 差不多铺满容器的，补齐到容器的边、尺寸写 100%：容器多宽它多宽，不留下「距左 40、宽 710」这种只在稿面宽度下成立的数；
 *   · 只有一张图垫底、又完全在容器里面的，不用合成，直接写成容器的背景。
 * 分两半：分组与改写元素树是纯计算；合成要浏览器（由宿主给），没有浏览器时骨架保持原样。
 */
import { loadChromium } from './measure.ts'
import { edgeAnchor } from './layoutPlan.ts'
import type { SkeletonElement } from './layoutSkeleton.ts'

type Decl = [property: string, value: string]

export interface BackdropGroup {
  /** 这一组最下面那层的节点 ID，也是合成图的文件名。 */
  key: string
  /** 组里各层的节点 ID，自下而上。 */
  layers: string[]
  /** 组里所有带节点 ID 的元素（各层与它们的子孙）：合成之后页面上没有这些元素。 */
  nodes: string[]
  /** 排在容器所有垫底层的最下面：合成图可以直接当容器的背景。 */
  base: boolean
  /** 容器自己的背景图也并进这张合成图（它的背景全是按位置铺的图片，没有底色、渐变与圆角）。 */
  background?: true
  /** 这一组只有一张没有别的效果的图：不用重新合成，只量它实际画出来的范围，在容器里面就直接写成容器的背景。 */
  single?: true
}
export interface BackdropShot {
  key: string
  /** 合成图在项目里的路径（相对项目根）；single 的组没有合成图，用图层自己的文件。 */
  path?: string
  /** 合成图（single 时是图层自己的盒子）相对容器内边距盒的位置与尺寸（设计稿像素）。 */
  left: number
  top: number
  width: number
  height: number
  /** 画出来的内容都在容器里面（容器裁切时按裁切后的范围算），而且容器的圆角不会裁到它。 */
  inside: boolean
  /** 容器内边距盒的尺寸：定位的合成图靠它判断贴哪条边。 */
  frameWidth?: number
  frameHeight?: number
  /** 这张图横向（纵向）补齐到了容器的两边：宽（高）写 100%。 */
  spanX?: boolean
  spanY?: boolean
}
export interface BackdropCapture extends Omit<BackdropShot, 'path'> { image?: Buffer }

const has = (element: SkeletonElement, property: string, value?: string) => element.decls.some(([name, current]) => name === property && (value === undefined || current === value))
const behind = (element: SkeletonElement) => has(element, 'position', 'absolute') && has(element, 'z-index', '-1')
const walk = (element: SkeletonElement, visit: (element: SkeletonElement) => void) => { visit(element); for (const child of element.children) walk(child, visit) }

/**
 * 这一层能不能并进合成图：里面不能有文字（文字要留成真的文字），也不能有混合模式（它取决于下面叠着什么，合成进图里就丢了）。
 */
function mergeable(layer: SkeletonElement): boolean {
  if (!layer.id) return false
  let ok = true
  walk(layer, element => { if ((element.text !== undefined && element.text.trim()) || has(element, 'mix-blend-mode') || has(element, 'background-clip')) ok = false })
  return ok
}

/** 一张没有别的效果的图：只有位置、层级与尺寸，直接写成背景不会丢东西。 */
const plainImage = (layer: SkeletonElement) => layer.tag === 'img' && !!layer.attrs?.src && !layer.children.length
  && layer.decls.every(([property]) => ['position', 'left', 'top', 'right', 'bottom', 'z-index', 'width', 'height', 'max-width'].includes(property))

/** 容器的背景是不是全由按位置铺的图片组成（没有底色与渐变），容器自己也没有圆角：这样的背景并进合成图不会走样。 */
function imageBackground(container: SkeletonElement): boolean {
  const background = container.decls.find(([property]) => property === 'background')?.[1]
  if (!background || has(container, 'border-radius')) return false
  // 多层背景按括号外的逗号分开。
  const layers: string[] = []
  let depth = 0, start = 0
  for (let index = 0; index < background.length; index += 1) {
    const char = background[index]
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ',' && depth === 0) { layers.push(background.slice(start, index)); start = index + 1 }
  }
  layers.push(background.slice(start))
  return layers.every(layer => /^\s*url\([^)]+\)\s+\S+\s+\S+\s+\/\s+\S+\s+\S+\s+no-repeat\s*$/.test(layer))
}

interface Run { layers: SkeletonElement[]; base: boolean; background: boolean; single: boolean }

/**
 * 容器下面的垫底层分成几段连续的、可以合成的图层。带图形（图片、矢量）而且不止一个元素的才值得合成：纯色块留给 CSS。
 * 只有一张图的一段：容器自己还有背景图时一起合成，否则只看它能不能直接写成背景。
 */
function runsOf(container: SkeletonElement): Run[] {
  const layers = container.children.filter(behind), runs: Run[] = []
  const backed = imageBackground(container)
  let current: SkeletonElement[] = [], start = 0
  const close = () => {
    let elements = 0, graphic = false
    for (const layer of current) walk(layer, element => { elements += 1; if (element.tag === 'img' || element.graphic || element.decls.some(([property, value]) => property === 'background' && /url\(/.test(value))) graphic = true })
    const base = start === 0, alone = elements === 1 && current.length === 1 && plainImage(current[0]!)
    if (elements >= 2 && graphic) runs.push({ layers: current, base, background: base && backed, single: false })
    else if (alone) runs.push({ layers: current, base, background: base && backed, single: !(base && backed) })
    current = []
  }
  for (const [order, layer] of layers.entries()) {
    if (!mergeable(layer)) { close(); continue }
    if (!current.length) start = order
    current.push(layer)
  }
  close()
  // 不在最下面的单张图写不成背景（它下面还压着别的图层）：保持原样。
  return runs.filter(run => !run.single || run.base)
}

/** 整棵元素树里可以合成的各组。合成掉的图层里面不再往下找。 */
export function backdropGroups(page: SkeletonElement): BackdropGroup[] {
  const groups: BackdropGroup[] = []
  const visit = (element: SkeletonElement) => {
    const runs = runsOf(element), taken = new Set<SkeletonElement>()
    for (const run of runs) {
      const nodes: string[] = []
      for (const layer of run.layers) { taken.add(layer); walk(layer, item => { if (item.id) nodes.push(item.id) }) }
      groups.push({ key: run.layers[0]!.id!, layers: run.layers.map(layer => layer.id!), nodes, base: run.base, ...(run.background ? { background: true as const } : {}), ...(run.single ? { single: true as const } : {}) })
    }
    for (const child of element.children) if (!taken.has(child)) visit(child)
  }
  visit(page)
  return groups
}

const px = (value: number) => Math.round(value * 10) / 10 + 'px'
/** 与骨架里定位元素同一条规矩（edgeAnchor）：明显贴着容器右边（下边）的，位置按那条边写。 */
function anchors(shot: BackdropShot): { right?: number; bottom?: number } {
  const edge = edgeAnchor({ x: shot.left, y: shot.top, width: shot.width, height: shot.height }, { x: 0, y: 0, width: shot.frameWidth ?? 0, height: shot.frameHeight ?? 0 })
  return { ...(edge.byRight ? { right: edge.right } : {}), ...(edge.byBottom ? { bottom: edge.bottom } : {}) }
}

/** 一层背景的写法：铺满的方向写 0 与 100%；贴右（下）边的按那条边定位。 */
function backgroundLayer(url: string, shot: BackdropShot): string {
  const edge = anchors(shot)
  const keyed = !shot.spanX && !shot.spanY && (edge.right !== undefined || edge.bottom !== undefined)
  const position = keyed ? (edge.right !== undefined ? 'right ' + px(edge.right) : 'left ' + px(shot.left)) + ' ' + (edge.bottom !== undefined ? 'bottom ' + px(edge.bottom) : 'top ' + px(shot.top))
    : (shot.spanX ? '0px' : px(shot.left)) + ' ' + (shot.spanY ? '0px' : px(shot.top))
  return url + ' ' + position + ' / ' + (shot.spanX ? '100%' : px(shot.width)) + ' ' + (shot.spanY ? '100%' : px(shot.height)) + ' no-repeat'
}

/**
 * 按合成结果改写元素树：组里的图层拿掉，换成容器的一层背景（或一张定位的图）。
 * 没拿到合成结果的组保持原样；单张图不在容器里面的也保持原样。
 * @returns merged 每张图顶替了哪些节点：比对时这些节点在页面上没有元素是对的。
 */
export function applyBackdrops(page: SkeletonElement, shots: ReadonlyMap<string, BackdropShot>): { page: SkeletonElement; merged: { image: string; nodes: string[] }[] } {
  const merged: { image: string; nodes: string[] }[] = []
  const rebuild = (element: SkeletonElement): SkeletonElement => {
    const runs = runsOf(element).filter(run => { const shot = shots.get(run.layers[0]!.id!); return !!shot && (run.single ? shot.inside : !!shot.path) })
    if (!runs.length) return { ...element, children: element.children.map(rebuild) }
    let decls = [...element.decls]
    const children: SkeletonElement[] = [], dropped = new Set<SkeletonElement>()
    const replaced = new Map<SkeletonElement, SkeletonElement>()
    for (const run of runs) {
      const shot = shots.get(run.layers[0]!.id!)!, nodes: string[] = []
      for (const layer of run.layers) { dropped.add(layer); walk(layer, item => { if (item.id) nodes.push(item.id) }) }
      const file = run.single ? run.layers[0]!.attrs!.src! : '/' + shot.path!.replace(/^\/+/, '')
      merged.push({ image: file.replace(/^\/+/, ''), nodes })
      const url = 'url(' + file + ')'
      // 容器自己的背景图已经画在合成图里：原来的背景拿掉。
      if (run.background) decls = decls.filter(([property]) => property !== 'background')
      if (run.base && shot.inside) {
        // 合成图叠在容器原有的背景上面：多层背景里先写的在上。
        const layer = backgroundLayer(url, shot)
        const existing = decls.find(([property]) => property === 'background')
        decls = existing ? decls.map((decl): Decl => decl === existing ? ['background', layer + ', ' + existing[1]] : decl) : [...decls, ['background', layer]]
      } else {
        const edge = anchors(shot)
        replaced.set(run.layers[0]!, { tag: 'img', name: '装饰合成图', decls: [['position', 'absolute'],
          shot.spanX ? ['left', '0px'] : edge.right !== undefined ? ['right', px(edge.right)] : ['left', px(shot.left)],
          edge.bottom !== undefined ? ['bottom', px(edge.bottom)] : ['top', px(shot.top)],
          ['z-index', '-1'], ['width', shot.spanX ? '100%' : px(shot.width)], ['height', px(shot.height)], ['max-width', 'none']], attrs: { src: file, alt: '' }, children: [] })
      }
    }
    for (const child of element.children) {
      const stand = replaced.get(child)
      if (stand) { children.push(stand); continue }
      if (!dropped.has(child)) children.push(rebuild(child))
    }
    // 垫底层都并进背景之后，容器不用再自成一层；一个定位的子项都不剩时也不用再当定位的参照。
    if (!children.some(behind)) decls = decls.filter(([property]) => property !== 'isolation')
    if (!children.some(child => has(child, 'position', 'absolute'))) decls = decls.filter(([property, value]) => !(property === 'position' && value === 'relative'))
    return { ...element, decls, children }
  }
  return { page: rebuild(page), merged }
}

interface Probe {
  /** 这一组按盒子算的范围（整页坐标，已取整）。 */
  x: number; y: number; width: number; height: number
  /** 容器内边距盒（整页坐标）。 */
  frame: { x: number; y: number; width: number; height: number }
  /** 第一层自己的盒子（整页坐标）。 */
  layer: { x: number; y: number; width: number; height: number }
  clipped: boolean
  rounded: boolean
}

/**
 * 页面内执行：量出一组图层的范围与容器的盒子，并把页面切到「只显示这一组」。
 * 这个函数整体序列化后在页面里执行：辅助函数写成对象方法，不写成具名的函数变量（带 keepNames 的转译会给后者包一层页面里没有的 __name）。
 */
function isolate(input: { layers: string[]; mark: string; background: boolean }): Probe | undefined {
  type Rect = { left: number; top: number; right: number; bottom: number }
  const tools = {
    find(id: string): HTMLElement | undefined { return [...document.querySelectorAll('[data-design]')].find(item => item.getAttribute('data-design') === id) as HTMLElement | undefined },
    join(a: Rect | undefined, b: Rect | undefined): Rect | undefined { return !a ? b : !b ? a : { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) } },
    cut(a: Rect | undefined, b: Rect): Rect | undefined {
      if (!a) return undefined
      const rect = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) }
      return rect.right > rect.left && rect.bottom > rect.top ? rect : undefined
    },
    /** 元素画出来的范围：盒子之外还有外阴影与 outline；裁切内容的元素，子孙画不到它外面。 */
    drawn(element: Element): Rect | undefined {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element)
      if (style.display === 'none') return undefined
      let grow = 0
      if (style.outlineStyle !== 'none') grow = Math.max(grow, (parseFloat(style.outlineWidth) || 0) + Math.max(0, parseFloat(style.outlineOffset) || 0))
      for (const shadow of style.boxShadow === 'none' ? [] : style.boxShadow.split(/,(?![^(]*\))/)) {
        if (/inset/.test(shadow)) continue
        const numbers = (shadow.replace(/rgba?\([^)]*\)|#[0-9a-f]+/gi, '').match(/-?[\d.]+px/g) ?? []).map(value => parseFloat(value))
        grow = Math.max(grow, Math.abs(numbers[0] ?? 0) + (numbers[2] ?? 0) + (numbers[3] ?? 0), Math.abs(numbers[1] ?? 0) + (numbers[2] ?? 0) + (numbers[3] ?? 0))
      }
      const own: Rect | undefined = rect.width > 0 && rect.height > 0 ? { left: rect.left - grow, top: rect.top - grow, right: rect.right + grow, bottom: rect.bottom + grow } : undefined
      let inner: Rect | undefined
      for (const child of element.children) inner = tools.join(inner, tools.drawn(child))
      if (inner && style.overflow !== 'visible') inner = tools.cut(inner, { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
      return tools.join(own, inner)
    },
  }
  for (const element of document.querySelectorAll('[' + input.mark + ']')) element.removeAttribute(input.mark)
  for (const element of document.querySelectorAll('[data-backdrop-stand]')) element.remove()
  const layers = input.layers.map(id => tools.find(id))
  if (layers.some(layer => !layer)) return undefined
  const container = layers[0]!.parentElement
  if (!container) return undefined
  const outer = container.getBoundingClientRect(), style = getComputedStyle(container)
  const marked: Element[] = [...layers as HTMLElement[]]
  // 容器自己的背景图：容器本身是藏起来的（它的底色不能进合成图），用一个只带背景的替身垫在这一组最下面。
  if (input.background && style.backgroundImage !== 'none') {
    const stand = document.createElement('div')
    stand.setAttribute('data-backdrop-stand', '')
    stand.style.cssText = 'position:absolute;left:0;top:0;z-index:-1;pointer-events:none;width:' + container.clientWidth + 'px;height:' + container.clientHeight + 'px'
    stand.style.backgroundImage = style.backgroundImage
    stand.style.backgroundPosition = style.backgroundPosition
    stand.style.backgroundSize = style.backgroundSize
    stand.style.backgroundRepeat = style.backgroundRepeat
    container.insertBefore(stand, container.firstChild)
    marked.push(stand)
  }
  let union: Rect | undefined
  for (const layer of marked) union = tools.join(union, tools.drawn(layer))
  const frame = { left: outer.left, top: outer.top, right: outer.right, bottom: outer.bottom }
  const clipped = style.overflow !== 'visible'
  if (clipped) union = tools.cut(union, frame)
  if (!union) return undefined
  const box = { left: Math.floor(union.left), top: Math.floor(union.top), right: Math.ceil(union.right), bottom: Math.ceil(union.bottom) }
  const rounded = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius'].some(corner => (parseFloat(style[corner as 'borderTopLeftRadius']) || 0) > 0)
  for (const layer of marked) layer.setAttribute(input.mark, '')
  const first = layers[0]!.getBoundingClientRect()
  return {
    x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.right - box.left, height: box.bottom - box.top,
    frame: { x: outer.left + container.clientLeft + window.scrollX, y: outer.top + container.clientTop + window.scrollY, width: container.clientWidth, height: container.clientHeight },
    layer: { x: first.left + window.scrollX, y: first.top + window.scrollY, width: first.width, height: first.height },
    clipped, rounded,
  }
}

/** 合成图的面积上限（设计稿像素）：再大的不合成，免得一张图几兆。 */
export const BACKDROP_MAX_AREA = 2_500_000
/** 合成图离容器的边不超过容器这个方向尺寸的这个比例时，补齐到容器的边。 */
const SNAP = 0.06

/**
 * 截图里真正画了东西的范围（设计稿像素，相对截图左上角）；整张透明时返回 undefined。
 * 几乎看不见的像素（阴影最外面那一圈）不算。
 */
export function inkBounds(image: { width: number; height: number; data: Uint8Array }, scale: number): { left: number; top: number; right: number; bottom: number } | undefined {
  let left = image.width, top = image.height, right = -1, bottom = -1
  for (let y = 0; y < image.height; y += 1) {
    const row = y * image.width * 4
    for (let x = 0; x < image.width; x += 1) {
      if (image.data[row + x * 4 + 3]! <= 8) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      bottom = y
    }
  }
  if (right < 0) return undefined
  return { left: Math.floor(left / scale), top: Math.floor(top / scale), right: Math.ceil((right + 1) / scale), bottom: Math.ceil((bottom + 1) / scale) }
}

/**
 * 量出来的范围定成最后的合成范围：在容器里面、离两边又都很近的方向补齐到容器的边。
 * 纯计算，便于单独测试。
 */
export function settleBackdrop(drawn: { left: number; top: number; right: number; bottom: number }, frame: { x: number; y: number; width: number; height: number }, clipped: boolean, rounded: boolean): { x: number; y: number; width: number; height: number; inside: boolean; spanX: boolean; spanY: boolean } {
  const frameRight = frame.x + frame.width, frameBottom = frame.y + frame.height
  const insideX = drawn.left >= Math.floor(frame.x) && drawn.right <= Math.ceil(frameRight), insideY = drawn.top >= Math.floor(frame.y) && drawn.bottom <= Math.ceil(frameBottom)
  const spanX = insideX && drawn.left - frame.x <= frame.width * SNAP && frameRight - drawn.right <= frame.width * SNAP
  const spanY = insideY && drawn.top - frame.y <= frame.height * SNAP && frameBottom - drawn.bottom <= frame.height * SNAP
  return {
    x: spanX ? frame.x : drawn.left, y: spanY ? frame.y : drawn.top, width: spanX ? frame.width : drawn.right - drawn.left, height: spanY ? frame.height : drawn.bottom - drawn.top,
    inside: insideX && insideY && (clipped || !rounded), spanX, spanY,
  }
}

/**
 * 在浏览器里把各组图层合成透明底的图（2 倍）。
 * 每组先按盒子的范围截一张，按实际画出来的像素裁边，再定最后的范围（必要时补齐到容器的边）截第二张。
 * @param options.url 骨架预览页的地址（本地文件用 file:// 地址，素材要能按页面里写的路径取到）。
 * @param options.width 设计稿宽度：页面按这个宽度渲染。
 * @returns 各组的合成结果；量不到、太大或截图失败的组不在里面。single 的组只有范围、没有图。
 */
export async function renderBackdrops(options: { module: string; url: string; width: number; groups: readonly BackdropGroup[]; signal?: AbortSignal; timeoutMs?: number }): Promise<BackdropCapture[]> {
  if (!options.groups.length) return []
  const timeout = options.timeoutMs ?? 20_000, mark = 'data-backdrop', scale = 2
  const { decodePng } = await import('./compare.ts')
  const chromium = await loadChromium(options.module)
  const browser = await chromium.launch({ headless: true })
  const abort = () => { void browser.close() }
  options.signal?.addEventListener('abort', abort, { once: true })
  const result: BackdropCapture[] = []
  try {
    const context = await browser.newContext({ viewport: { width: Math.max(320, Math.round(options.width)), height: 900 }, deviceScaleFactor: scale, reducedMotion: 'reduce' })
    const page = await context.newPage()
    page.setDefaultTimeout(timeout)
    await page.goto(options.url, { waitUntil: 'load' })
    // 只显示当前这一组：别的元素（连同它们的底色）都藏起来，页面底色透明。
    await page.addStyleTag({ content: 'html, body { background: transparent !important } html * { visibility: hidden !important } [' + mark + '], [' + mark + '] * { visibility: visible !important }' })
    const shoot = (clip: { x: number; y: number; width: number; height: number }) => page.screenshot({ type: 'png', fullPage: true, omitBackground: true, clip, animations: 'disabled', caret: 'hide', timeout })
    for (const group of options.groups) {
      options.signal?.throwIfAborted()
      try {
        const probe = await page.evaluate(isolate, { layers: group.layers, mark, background: !!group.background })
        if (!probe || probe.width < 1 || probe.height < 1 || probe.width * probe.height > BACKDROP_MAX_AREA) continue
        const rough = await shoot({ x: probe.x, y: probe.y, width: probe.width, height: probe.height })
        const ink = inkBounds(decodePng(rough), scale)
        // 整张透明（图层的文件没取到、或者都被裁在容器外面）：没有东西可合成。
        if (!ink) continue
        const settled = settleBackdrop({ left: probe.x + ink.left, top: probe.y + ink.top, right: probe.x + ink.right, bottom: probe.y + ink.bottom }, probe.frame, probe.clipped, probe.rounded)
        const frame = { frameWidth: probe.frame.width, frameHeight: probe.frame.height }
        if (group.single) {
          result.push({ key: group.key, left: probe.layer.x - probe.frame.x, top: probe.layer.y - probe.frame.y, width: probe.layer.width, height: probe.layer.height, inside: settled.inside, ...frame })
          continue
        }
        const same = settled.x === probe.x && settled.y === probe.y && settled.width === probe.width && settled.height === probe.height
        const image = same ? rough : await shoot({ x: settled.x, y: settled.y, width: settled.width, height: settled.height })
        result.push({ key: group.key, left: settled.x - probe.frame.x, top: settled.y - probe.frame.y, width: settled.width, height: settled.height, inside: settled.inside, spanX: settled.spanX, spanY: settled.spanY, ...frame, image })
      } catch (error) { if (options.signal?.aborted) throw error }
    }
  } finally {
    options.signal?.removeEventListener('abort', abort)
    await browser.close().catch(() => undefined)
  }
  return result
}
