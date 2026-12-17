/**
 * 批注用的页面截图：按设计稿宽度打开实现页面，截一张整页图，并量出每个带 data-design 的元素画在哪里、
 * 页面上实测的几项样式。面板拿截图给用户点选，批注拿盒子定位节点。只有这一个文件为批注碰浏览器。
 */
import { loadChromium, resetScroll, scrollThrough } from './measure.ts'
import type { BoardNode, PageSnapshot } from './annotations.ts'

/** 整页截图的高度上限（px）：再高的页面只截到这里。 */
export const CAPTURE_MAX_HEIGHT = 16_000
/** 一张页面最多记多少个节点。 */
const MAX_NODES = 1500

/**
 * 在页面里执行：量出带 data-design 的元素。
 * 整个函数会被序列化后送进页面，里面不能有具名的函数变量（带 keepNames 的转译会包一层页面里没有的辅助函数），辅助逻辑写成对象方法。
 */
function collectNodes(limit: number): { nodes: BoardNode[]; width: number; height: number } {
  const nodes: BoardNode[] = []
  const tool = {
    /** 四个方向的值压成 CSS 的简写：全相同只写一个。 */
    sides(top: string, right: string, bottom: string, left: string): string {
      if (top === right && right === bottom && bottom === left) return top
      return top === bottom && right === left ? top + ' ' + right : top + ' ' + right + ' ' + bottom + ' ' + left
    },
    /** 页面上实测的几项样式，压成一行：只写和「细节调整」有关、且不是默认值的。 */
    styles(element: Element, style: CSSStyleDeclaration, hasText: boolean): string {
      const parts: string[] = []
      if (hasText) parts.push('font ' + style.fontSize + '/' + style.lineHeight + ' ' + style.fontWeight, 'color ' + style.color)
      if (hasText && style.textAlign !== 'start' && style.textAlign !== 'left') parts.push('text-align ' + style.textAlign)
      if (hasText && style.letterSpacing !== 'normal' && style.letterSpacing !== '0px') parts.push('letter-spacing ' + style.letterSpacing)
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent') parts.push('background ' + style.backgroundColor)
      const padding = tool.sides(style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft)
      if (padding !== '0px') parts.push('padding ' + padding)
      const margin = tool.sides(style.marginTop, style.marginRight, style.marginBottom, style.marginLeft)
      if (margin !== '0px') parts.push('margin ' + margin)
      if (style.display.includes('flex') || style.display.includes('grid')) {
        parts.push(style.display + (style.display.includes('flex') ? ' ' + style.flexDirection : ''))
        if (style.rowGap !== 'normal' && style.rowGap !== '0px' || style.columnGap !== 'normal' && style.columnGap !== '0px') parts.push('gap ' + (style.rowGap === style.columnGap ? style.rowGap : style.rowGap + ' ' + style.columnGap))
        if (style.justifyContent !== 'normal') parts.push('justify ' + style.justifyContent)
        if (style.alignItems !== 'normal') parts.push('align ' + style.alignItems)
      }
      if (style.position !== 'static' && style.position !== 'relative') parts.push('position ' + style.position)
      const radius = tool.sides(style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius)
      if (radius !== '0px') parts.push('radius ' + radius)
      if (style.borderTopStyle !== 'none' && style.borderTopWidth !== '0px') parts.push('border ' + style.borderTopWidth + ' ' + style.borderTopColor)
      if (style.opacity !== '1') parts.push('opacity ' + style.opacity)
      if (style.boxShadow !== 'none') parts.push('shadow')
      if (element instanceof HTMLImageElement) parts.push('img ' + element.naturalWidth + '×' + element.naturalHeight + ' ' + style.objectFit)
      return parts.join('; ').slice(0, 240)
    },
  }
  for (const element of Array.from(document.querySelectorAll('[data-design]'))) {
    if (nodes.length >= limit) break
    const id = element.getAttribute('data-design') ?? ''
    if (!id) continue
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element)
    if (rect.width < 1 || rect.height < 1 || style.display === 'none' || style.visibility === 'hidden') continue
    let own = ''
    for (const child of Array.from(element.childNodes)) if (child.nodeType === 3) own += child.textContent ?? ''
    const direct = own.replace(/\s+/g, ' ').trim()
    const text = (direct || (element instanceof HTMLElement ? element.innerText : element.textContent ?? '').replace(/\s+/g, ' ').trim()).slice(0, 40)
    const styles = tool.styles(element, style, !!direct)
    nodes.push({
      id, tag: element.tagName.toLowerCase(),
      box: { x: Math.round((rect.left + window.scrollX) * 10) / 10, y: Math.round((rect.top + window.scrollY) * 10) / 10, width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 },
      ...(text ? { text } : {}), ...(styles ? { styles } : {}),
    })
  }
  return { nodes, width: document.documentElement.clientWidth, height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) }
}

/**
 * 截取实现页面。
 * @param options.module playwright 入口文件绝对路径。
 * @param options.url 页面地址（预览服务）。
 * @param options.width 设计稿宽度：页面按这个宽度渲染，截图里一个稿面 px 一个像素。
 */
export async function capturePage(options: { module: string; url: string; width: number; signal?: AbortSignal; timeoutMs?: number }): Promise<PageSnapshot> {
  const timeout = options.timeoutMs ?? 45_000
  const chromium = await loadChromium(options.module)
  const browser = await chromium.launch({ headless: true })
  const abort = () => { void browser.close() }
  options.signal?.addEventListener('abort', abort, { once: true })
  const warnings: string[] = []
  try {
    const width = Math.max(320, Math.round(options.width))
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'zh-CN' })
    const page = await context.newPage()
    page.setDefaultTimeout(timeout)
    // 开发服务常挂着热更新的长连接，等不到「网络空闲」：等不到就按已经加载出来的页面截。
    try { await page.goto(options.url, { waitUntil: 'networkidle', timeout: 20_000 }) }
    catch (error) { options.signal?.throwIfAborted(); await page.goto(options.url, { waitUntil: 'load' }) }
    // 关掉动画与过渡，滚一遍触发懒加载，再复位：截图和盒子才是页面静止时的样子。
    await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }' })
    await page.evaluate(scrollThrough)
    await page.waitForTimeout(300)
    await page.evaluate(resetScroll)
    const measured = await page.evaluate(collectNodes as (arg: never) => ReturnType<typeof collectNodes>, MAX_NODES)
    const height = Math.min(measured.height, CAPTURE_MAX_HEIGHT)
    if (measured.height > CAPTURE_MAX_HEIGHT) warnings.push('页面高 ' + measured.height + 'px，截图只到 ' + CAPTURE_MAX_HEIGHT + 'px，再往下的内容没有截到')
    if (measured.nodes.length >= MAX_NODES) warnings.push('页面上带 data-design 的元素超过 ' + MAX_NODES + ' 个，只记了前 ' + MAX_NODES + ' 个')
    const image = await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width, height }, animations: 'disabled', caret: 'hide', scale: 'css', timeout })
    return { image, width, height, nodes: measured.nodes.filter(node => node.box.y < height), warnings }
  } finally {
    options.signal?.removeEventListener('abort', abort)
    await browser.close().catch(() => undefined)
  }
}
