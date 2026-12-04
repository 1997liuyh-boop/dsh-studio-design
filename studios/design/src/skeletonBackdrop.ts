/**
 * 垫底的装饰图层合成一张背景图。
 * 活动页的面板底下常叠着四五层装饰（底板、彩带、角花、星星）：骨架以前逐层定位，一个面板就是五六个
 * absolute left-[..] top-[..] w-[..] h-[..]。开发拿到这种稿子会把它们切成一张面板背景图——这里照这个做法：
 * 同一个容器下面连续的装饰图层在浏览器里合成一张透明底的图，写成容器自己的 background；
 * 伸到容器外面的合成一张图、只留一个定位元素。
 * 分两半：分组与改写元素树是纯计算；合成要浏览器（由宿主给），没有浏览器时骨架保持原样。
 */
import { loadChromium } from './measure.ts'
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
}
export interface BackdropShot {
  key: string
  /** 合成图在项目里的路径（相对项目根）。 */
  path: string
  /** 合成图相对容器内边距盒的位置与尺寸（设计稿像素）。 */
  left: number
  top: number
  width: number
  height: number
  /** 整张图都在容器里面（容器裁切时按裁切后的范围算），而且容器的圆角不会裁到它。 */
  inside: boolean
}
export interface BackdropCapture extends Omit<BackdropShot, 'path'> { image: Buffer }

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

/** 容器下面的垫底层分成几段连续的、可以合成的图层。只有带图形（图片、矢量）而且不止一个元素的才值得合成：纯色块留给 CSS。 */
function runsOf(container: SkeletonElement): { layers: SkeletonElement[]; base: boolean }[] {
  const layers = container.children.filter(behind), runs: { layers: SkeletonElement[]; base: boolean }[] = []
  let current: SkeletonElement[] = [], start = 0
  const close = () => {
    let elements = 0, graphic = false
    for (const layer of current) walk(layer, element => { elements += 1; if (element.tag === 'img' || element.graphic || element.decls.some(([property, value]) => property === 'background' && /url\(/.test(value))) graphic = true })
    if (elements >= 2 && graphic) runs.push({ layers: current, base: start === 0 })
    current = []
  }
  for (const [order, layer] of layers.entries()) {
    if (!mergeable(layer)) { close(); continue }
    if (!current.length) start = order
    current.push(layer)
  }
  close()
  return runs
}

/** 整棵元素树里可以合成的各组。合成掉的图层里面不再往下找。 */
export function backdropGroups(page: SkeletonElement): BackdropGroup[] {
  const groups: BackdropGroup[] = []
  const visit = (element: SkeletonElement) => {
    const runs = runsOf(element), taken = new Set<SkeletonElement>()
    for (const run of runs) {
      const nodes: string[] = []
      for (const layer of run.layers) { taken.add(layer); walk(layer, item => { if (item.id) nodes.push(item.id) }) }
      groups.push({ key: run.layers[0]!.id!, layers: run.layers.map(layer => layer.id!), nodes, base: run.base })
    }
    for (const child of element.children) if (!taken.has(child)) visit(child)
  }
  visit(page)
  return groups
}

const px = (value: number) => Math.round(value * 10) / 10 + 'px'

/**
 * 按合成结果改写元素树：组里的图层拿掉，换成容器的一层背景（或一张定位的图）。
 * 没拿到合成图的组保持原样。
 * @returns merged 每张合成图顶替了哪些节点：比对时这些节点在页面上没有元素是对的。
 */
export function applyBackdrops(page: SkeletonElement, shots: ReadonlyMap<string, BackdropShot>): { page: SkeletonElement; merged: { image: string; nodes: string[] }[] } {
  const merged: { image: string; nodes: string[] }[] = []
  const rebuild = (element: SkeletonElement): SkeletonElement => {
    const runs = runsOf(element).filter(run => shots.has(run.layers[0]!.id!))
    if (!runs.length) return { ...element, children: element.children.map(rebuild) }
    let decls = [...element.decls]
    const children: SkeletonElement[] = [], dropped = new Set<SkeletonElement>()
    const replaced = new Map<SkeletonElement, SkeletonElement>()
    for (const run of runs) {
      const shot = shots.get(run.layers[0]!.id!)!, nodes: string[] = []
      for (const layer of run.layers) { dropped.add(layer); walk(layer, item => { if (item.id) nodes.push(item.id) }) }
      merged.push({ image: shot.path, nodes })
      const url = 'url(/' + shot.path.replace(/^\/+/, '') + ')'
      if (run.base && shot.inside) {
        // 合成图叠在容器原有的背景上面：多层背景里先写的在上。
        const layer = url + ' ' + px(shot.left) + ' ' + px(shot.top) + ' / ' + px(shot.width) + ' ' + px(shot.height) + ' no-repeat'
        const existing = decls.find(([property]) => property === 'background')
        decls = existing ? decls.map((decl): Decl => decl === existing ? ['background', layer + ', ' + existing[1]] : decl) : [...decls, ['background', layer]]
      } else {
        replaced.set(run.layers[0]!, { tag: 'img', name: '装饰合成图', decls: [['position', 'absolute'], ['left', px(shot.left)], ['top', px(shot.top)], ['z-index', '-1'], ['width', px(shot.width)], ['height', px(shot.height)], ['max-width', 'none']], attrs: { src: '/' + shot.path.replace(/^\/+/, ''), alt: '' }, children: [] })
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

/**
 * 页面内执行：量出一组图层的可见范围（相对容器的内边距盒），并把页面切到「只显示这一组」。
 * 这个函数整体序列化后在页面里执行：辅助函数写成对象方法，不写成具名的函数变量（带 keepNames 的转译会给后者包一层页面里没有的 __name）。
 */
function isolate(input: { layers: string[]; mark: string }): { left: number; top: number; width: number; height: number; x: number; y: number; inside: boolean } | undefined {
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
  const layers = input.layers.map(id => tools.find(id))
  if (layers.some(layer => !layer)) return undefined
  const container = layers[0]!.parentElement
  if (!container) return undefined
  let union: Rect | undefined
  for (const layer of layers) union = tools.join(union, tools.drawn(layer!))
  const outer = container.getBoundingClientRect(), style = getComputedStyle(container)
  const frame = { left: outer.left, top: outer.top, right: outer.right, bottom: outer.bottom }
  const clipped = style.overflow !== 'visible'
  if (clipped) union = tools.cut(union, frame)
  if (!union) return undefined
  const box = { left: Math.floor(union.left), top: Math.floor(union.top), right: Math.ceil(union.right), bottom: Math.ceil(union.bottom) }
  const rounded = ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius'].some(corner => (parseFloat(style[corner as 'borderTopLeftRadius']) || 0) > 0)
  const inside = box.left >= Math.floor(frame.left) && box.top >= Math.floor(frame.top) && box.right <= Math.ceil(frame.right) && box.bottom <= Math.ceil(frame.bottom) && (clipped || !rounded)
  for (const layer of layers) layer!.setAttribute(input.mark, '')
  return { left: box.left - outer.left - container.clientLeft, top: box.top - outer.top - container.clientTop, width: box.right - box.left, height: box.bottom - box.top, x: box.left + window.scrollX, y: box.top + window.scrollY, inside }
}

/** 合成图的面积上限（设计稿像素）：再大的不合成，免得一张图几兆。 */
export const BACKDROP_MAX_AREA = 2_500_000

/**
 * 在浏览器里把各组图层合成透明底的图（2 倍）。
 * @param options.url 骨架预览页的地址（本地文件用 file:// 地址，素材要能按页面里写的路径取到）。
 * @param options.width 设计稿宽度：页面按这个宽度渲染。
 * @returns 各组的合成结果；量不到、太大或截图失败的组不在里面。
 */
export async function renderBackdrops(options: { module: string; url: string; width: number; groups: readonly BackdropGroup[]; signal?: AbortSignal; timeoutMs?: number }): Promise<BackdropCapture[]> {
  if (!options.groups.length) return []
  const timeout = options.timeoutMs ?? 20_000, mark = 'data-backdrop'
  const chromium = await loadChromium(options.module)
  const browser = await chromium.launch({ headless: true })
  const abort = () => { void browser.close() }
  options.signal?.addEventListener('abort', abort, { once: true })
  const result: BackdropCapture[] = []
  try {
    const context = await browser.newContext({ viewport: { width: Math.max(320, Math.round(options.width)), height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
    const page = await context.newPage()
    page.setDefaultTimeout(timeout)
    await page.goto(options.url, { waitUntil: 'load' })
    // 只显示当前这一组：别的元素（连同它们的底色）都藏起来，页面底色透明。
    await page.addStyleTag({ content: 'html, body { background: transparent !important } html * { visibility: hidden !important } [' + mark + '], [' + mark + '] * { visibility: visible !important }' })
    for (const group of options.groups) {
      options.signal?.throwIfAborted()
      try {
        const box = await page.evaluate(isolate, { layers: group.layers, mark })
        if (!box || box.width < 1 || box.height < 1 || box.width * box.height > BACKDROP_MAX_AREA) continue
        const image = await page.screenshot({ type: 'png', fullPage: true, omitBackground: true, clip: { x: box.x, y: box.y, width: box.width, height: box.height }, animations: 'disabled', caret: 'hide', timeout })
        result.push({ key: group.key, left: box.left, top: box.top, width: box.width, height: box.height, inside: box.inside, image })
      } catch (error) { if (options.signal?.aborted) throw error }
    }
  } finally {
    options.signal?.removeEventListener('abort', abort)
    await browser.close().catch(() => undefined)
  }
  return result
}
