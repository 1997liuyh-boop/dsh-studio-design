/**
 * Playwright 测量：按设计稿基准宽度打开实现页面，读取 data-design 节点的几何与计算样式并逐块截图；
 * 同一浏览器再渲染区块导出 HTML，得到设计侧的节点几何。Playwright 不随插件打包，
 * 从环境变量 DSH_PLAYWRIGHT_MODULE、目标项目、插件目录、宿主工作目录或 DSH_HARNESS_ROOT 解析。
 */
import { readdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { MeasuredNode, Measurer } from './compare.ts'

interface Locator { first(): Locator; screenshot(options: object): Promise<Buffer> }
interface Page {
  setDefaultTimeout(ms: number): void
  goto(url: string, options?: object): Promise<unknown>
  setContent(html: string, options?: object): Promise<unknown>
  setViewportSize(size: { width: number; height: number }): Promise<void>
  evaluate<T>(script: (arg: never) => T, arg?: unknown): Promise<T>
  addStyleTag(options: { content: string }): Promise<unknown>
  waitForTimeout(ms: number): Promise<void>
  locator(selector: string): Locator
  screenshot(options: object): Promise<Buffer>
  close(): Promise<void>
}
interface Browser { newContext(options: object): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }
interface Playwright { chromium: { launch(options: object): Promise<Browser> } }

async function exists(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile() }
  catch (error) { return false }
}

/** 版本排序：正式版优先，再按版本号降序。 */
function newest(names: string[]): string | undefined {
  const parse = (name: string) => { const version = /@(\d+)\.(\d+)\.(\d+)(-[^_]+)?/.exec(name); return version ? { pre: version[4] ? 1 : 0, parts: [Number(version[1]), Number(version[2]), Number(version[3])] } : undefined }
  return names.filter(parse).sort((a, b) => { const x = parse(a)!, y = parse(b)!; if (x.pre !== y.pre) return x.pre - y.pre; for (let i = 0; i < 3; i += 1) if (x.parts[i] !== y.parts[i]) return y.parts[i]! - x.parts[i]!; return 0 })[0]
}

/**
 * 解析 playwright 入口文件：显式路径 → 各根目录的常规解析 → 沿祖先目录查找 pnpm 虚拟仓库里的 playwright。
 * @returns 入口文件的绝对路径；找不到返回 undefined。
 */
export async function locatePlaywright(options: { explicit?: string; roots: string[] }): Promise<string | undefined> {
  if (options.explicit) return await exists(options.explicit) ? options.explicit : undefined
  const roots = [...new Set(options.roots.filter(Boolean))]
  for (const root of roots) {
    const require = createRequire(join(root, 'noop.js'))
    for (const name of ['playwright', 'playwright-core']) {
      try { const entry = require.resolve(name); if (await exists(entry)) return entry }
      catch (error) { /* 该目录解析不到，继续其他候选。 */ }
    }
  }
  for (const root of roots) {
    let dir = root
    for (let depth = 0; depth < 8; depth += 1) {
      for (const name of ['playwright', 'playwright-core']) {
        const direct = join(dir, 'node_modules', name, 'index.js')
        if (await exists(direct)) return direct
        const store = join(dir, 'node_modules', '.pnpm')
        let entries: string[] = []
        try { entries = (await readdir(store)).filter(entry => entry.startsWith(name + '@')) }
        catch (error) { entries = [] }
        const best = newest(entries)
        if (best) { const entry = join(store, best, 'node_modules', name, 'index.js'); if (await exists(entry)) return entry }
      }
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  return undefined
}

/** 上一次能启动的兜底方式：同一个进程里不再重复试已知会失败的那个。 */
let workingFallback: object | undefined

/** 报错是不是「Playwright 自带的浏览器没装」：只有这种情况才改用系统浏览器，其他启动错误照常抛出。 */
export function browserMissing(message: string): boolean {
  return /Executable doesn't exist|executable doesn't exist|Looks like Playwright|playwright install|找不到可执行文件/i.test(message)
}

/**
 * 启动无头浏览器：先用 Playwright 自带的；它没装（只装了 playwright 包、没下载浏览器）时依次改用
 * DSH_BROWSER_PATH 指的浏览器、系统装的 Chrome、Edge。比对、骨架自检、交互断言、批注截图都走这里。
 * @param chromium Playwright 的 chromium 入口。
 * @throws 自带的和系统的都启动不了时抛出，并说明怎么装。
 */
export async function launchBrowser<B>(chromium: { launch(options: object): Promise<B> }, options: object): Promise<B> {
  if (workingFallback) {
    try { return await chromium.launch({ ...options, ...workingFallback }) }
    catch (error) { workingFallback = undefined }
  }
  try { return await chromium.launch(options) }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!browserMissing(message)) throw error
    const candidates: object[] = [...(process.env.DSH_BROWSER_PATH ? [{ executablePath: process.env.DSH_BROWSER_PATH }] : []), { channel: 'chrome' }, { channel: 'msedge' }]
    // 调用方指定的浏览器路径就是没装的那个：兜底时去掉，不然它会压过 channel。
    const { executablePath: _missing, ...rest } = options as { executablePath?: string }
    for (const candidate of candidates) {
      try { const browser = await chromium.launch({ ...rest, ...candidate }); workingFallback = candidate; return browser }
      catch (fallback) { /* 这个也启动不了，试下一个 */ }
    }
    throw new Error('Playwright 自带的浏览器没有安装，系统里也没找到能用的 Chrome 或 Edge（' + message.split('\n')[0]!.slice(0, 160) + '）。任选一种：装 Chrome 或 Edge；在目标项目里执行 npx playwright install chromium；或设置 DSH_BROWSER_PATH 指向一个 Chromium 内核浏览器的可执行文件。装好后重试')
  }
}

/**
 * 载入 Playwright 入口并取出 chromium；入口没有 chromium 时抛错并给出路径，便于排查 DSH_PLAYWRIGHT_MODULE。
 * 返回的 launch 带系统浏览器兜底（见 launchBrowser）。
 */
export async function loadChromium(module: string): Promise<Playwright['chromium']> {
  const loaded = await import(pathToFileURL(module).href) as Playwright & { default?: Playwright }
  const chromium = loaded.chromium ?? loaded.default?.chromium
  if (!chromium) throw new Error('Playwright 模块没有 chromium 入口：' + module)
  return { launch: options => launchBrowser(chromium, options) }
}

/** 页面内执行：按属性找节点，返回绝对矩形、文字与计算样式。 */
function collect(input: { attribute: string; ids: string[] }): Record<string, MeasuredNode> {
  const out: Record<string, MeasuredNode> = {}
  // 颜色统一成 rgb：Tailwind v4 的主题色是 oklch，计算样式原样返回它，与规格表里的 #rrggbb 没法比。
  // 画一个像素再读回来，浏览器替我们完成任意颜色空间到 sRGB 的换算；认不出的写法原样返回。
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const context = canvas.getContext('2d', { willReadFrequently: true })
  const converted = new Map<string, string>()
  const fonts = new Map<string, boolean>()
  // 这个函数整体序列化后在页面里执行：内部的辅助函数写成对象方法，不写成具名的函数变量——
  // 带 keepNames 的转译（tsx 跑测试时）会给后者包一层页面里并不存在的 __name 调用。
  const convert = {
    /**
     * 字体是不是真的可用：只看样式里写没写不够，没安装的字体浏览器会悄悄回落，文字宽度就变了。
     * 拿它配两种兜底字体各量一次，和单用兜底字体量出来的一样宽，就是没有这个字体。
     */
    fontMissing(families: string): boolean {
      const first = (families.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '')
      if (!context || !first || /^(?:serif|sans-serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace|cursive|fantasy|inherit|initial|-apple-system|blinkmacsystemfont)$/i.test(first)) return false
      const known = fonts.get(first)
      if (known !== undefined) return known
      const sample = 'mmmmmmmmlli 永東國 0123456789'
      const widths = ['monospace', 'serif'].map(base => { context.font = '72px "' + first + '", ' + base; const own = context.measureText(sample).width; context.font = '72px ' + base; return own === context.measureText(sample).width })
      const missing = widths.every(Boolean)
      fonts.set(first, missing)
      return missing
    },
    rgb(value: string): string {
      if (!context || !value || /^(?:rgba?\(|#)/.test(value)) return value
      const known = converted.get(value)
      if (known !== undefined) return known
      const sentinel = '#010203'
      context.fillStyle = sentinel
      context.fillStyle = value
      let result = value
      if (context.fillStyle !== sentinel) {
        context.clearRect(0, 0, 1, 1); context.fillRect(0, 0, 1, 1)
        const data = context.getImageData(0, 0, 1, 1).data
        result = data[3] === 255 ? 'rgb(' + data[0] + ', ' + data[1] + ', ' + data[2] + ')' : 'rgba(' + data[0] + ', ' + data[1] + ', ' + data[2] + ', ' + Math.round(data[3]! / 255 * 1000) / 1000 + ')'
      }
      converted.set(value, result)
      return result
    },
    /** 阴影、渐变里嵌着的颜色函数逐个换算。 */
    colors(value: string): string {
      return value.replace(/(?:oklch|oklab|lch|lab|hsla?|hwb|color|color-mix)\((?:[^()]|\([^()]*\))*\)/g, match => convert.rgb(match))
    },
    /** 元素没被带 overflow 的祖先裁掉的面积占比（0–1）：文字换行后被胶囊裁掉一行、定位偏出容器都会小于 1。 */
    visible(element: Element, rect: DOMRect): number {
      const area = rect.width * rect.height
      if (!area) return 0
      let left = rect.left, top = rect.top, right = rect.right, bottom = rect.bottom
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
        const box = parent.getBoundingClientRect()
        if (style.overflowX !== 'visible') { left = Math.max(left, box.left); right = Math.min(right, box.right) }
        if (style.overflowY !== 'visible') { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom) }
      }
      return Math.max(0, right - left) * Math.max(0, bottom - top) / area
    },
  }
  for (const id of input.ids) {
    const element = document.querySelector('[' + input.attribute + '="' + CSS.escape(id) + '"]')
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element)
    const own = element instanceof HTMLElement ? element.innerText : element.textContent ?? ''
    out[id] = {
      rect: { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height },
      scrollWidth: element.scrollWidth, scrollHeight: element.scrollHeight,
      // 直接带文字的元素：样式里的首选字体本机没有时记一笔。
      ...([...element.childNodes].some(child => child.nodeType === 3 && !!child.textContent?.trim()) && convert.fontMissing(style.fontFamily) ? { fontMissing: true } : {}),
      // 可见性：被隐藏（hidden 属性、display: none、visibility: hidden），或被祖先裁掉一部分。
      ...(style.display === 'none' || style.visibility === 'hidden' || element.closest('[hidden]') ? { hidden: true } : {}),
      visibleRatio: Math.round(convert.visible(element, rect) * 100) / 100,
      // RebornImage 的 data-design 落在根 div 上，真正的图片是它的直接子 img：一并取原图尺寸与 object-fit。
      ...((() => { const image = element instanceof HTMLImageElement ? element : element.querySelector(':scope > img'); if (!(image instanceof HTMLImageElement)) return {}; const own = image.getBoundingClientRect(); return { image: { src: image.currentSrc || image.src, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight, objectFit: getComputedStyle(image).objectFit, width: own.width, height: own.height } } })()),
      ...(element.tagName !== 'IMG' && element.querySelector(':scope > img.peer') ? { rebornImage: true } : {}),
      // 整个元素就是一张图：它自己是 img，或只包着一个 img、没有别的内容。用节点整图实现的节点，里面的子节点在页面上本来就不存在。
      ...(element.tagName === 'IMG' || (element.childElementCount === 1 && element.firstElementChild instanceof HTMLImageElement && !(element.textContent ?? '').trim()) ? { wholeImage: true } : {}),
      // 元素里有图片、同时还有看得见的文字或别的带标记的元素：图片文件名、文字与带标记元素的个数。
      // 用来查「节点整图上又叠了一遍文字 / 图层」——整图里已经画着这些内容，再叠就出现两遍。
      ...((() => {
        if (element.tagName === 'IMG') return {}
        const images = [...element.querySelectorAll('img')].map(image => (image.currentSrc || image.src).split(/[?#]/)[0]!.split('/').pop() ?? '').filter(Boolean)
        if (!images.length) return {}
        let seen = ''
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node && seen.length < 60; node = walker.nextNode()) {
          const value = node.textContent?.trim(), parent = node.parentElement
          if (!value || !parent) continue
          // 只给读屏用的文字（1px 见方、透明、隐藏）不算叠在图上。
          const box = parent.getBoundingClientRect(), look = getComputedStyle(parent)
          if (box.width < 4 || box.height < 4 || look.visibility === 'hidden' || Number(look.opacity) === 0) continue
          seen += (seen ? ' ' : '') + value
        }
        const marked = element.querySelectorAll('[' + input.attribute + ']').length
        return seen || marked ? { around: { images: images.slice(0, 12), text: seen.slice(0, 60), marked } } : {}
      })()),
      text: own.replace(/\s+/g, ' ').trim().slice(0, 200),
      // 定位基准：最近的已定位祖先上的节点标记（没有标记记空串）。
      ...(element instanceof HTMLElement && element.offsetParent ? { offsetParent: element.offsetParent.getAttribute(input.attribute) ?? '' } : {}),
      styles: {
        fontSize: style.fontSize, lineHeight: style.lineHeight, fontWeight: style.fontWeight, fontFamily: style.fontFamily, color: convert.rgb(style.color), backgroundColor: convert.rgb(style.backgroundColor),
        radius: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius], borderWidth: style.borderTopWidth, borderStyle: style.borderTopStyle, borderColor: convert.rgb(style.borderTopColor),
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        opacity: style.opacity, boxShadow: convert.colors(style.boxShadow), backgroundImage: convert.colors(style.backgroundImage), textOverflow: style.textOverflow, whiteSpace: style.whiteSpace,
        lineClamp: (style as CSSStyleDeclaration & { webkitLineClamp?: string }).webkitLineClamp || 'none',
        textStrokeWidth: (style as CSSStyleDeclaration & { webkitTextStrokeWidth?: string }).webkitTextStrokeWidth || '0px',
        textStrokeColor: convert.rgb((style as CSSStyleDeclaration & { webkitTextStrokeColor?: string }).webkitTextStrokeColor || ''),
        filter: style.filter,
        display: style.display, position: style.position, flexDirection: style.flexDirection, rowGap: style.rowGap, columnGap: style.columnGap,
      },
    }
  }
  return out
}

/** 页面内执行：逐屏滚动触发懒加载后回到顶部。 */
export async function scrollThrough(): Promise<void> {
  const step = Math.max(400, window.innerHeight)
  for (let y = 0; y < document.documentElement.scrollHeight; y += step) { window.scrollTo(0, y); await new Promise(resolve => setTimeout(resolve, 60)) }
  window.scrollTo(0, 0)
  await (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready
}

/**
 * 页面内执行：把窗口和所有被滚动过的容器复位。
 * 元素截图会先把目标滚进可视区，overflow: hidden 的容器（如整页的根）也会被它在内部滚动——
 * 容器自己的矩形不变，里面所有节点的位置却一起偏了。复位后再量才是页面本来的样子。
 */
export function resetScroll(): void {
  for (const element of document.querySelectorAll('*')) if (element.scrollTop || element.scrollLeft) { element.scrollTop = 0; element.scrollLeft = 0 }
  window.scrollTo(0, 0)
}

/** 页面内执行：文档的内容宽度，大于视口即出现横向滚动。 */
function contentWidth(): number {
  return Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0)
}

/**
 * 创建 Playwright 测量函数。
 * @param options.module playwright 入口文件绝对路径。
 * @param options.timeoutMs 单次页面操作上限，默认 60 秒。
 */
export function playwrightMeasurer(options: { module: string; signal?: AbortSignal; timeoutMs?: number }): Measurer {
  const timeout = options.timeoutMs ?? 60_000
  return async job => {
    const chromium = await loadChromium(options.module)
    const browser = await chromium.launch({ headless: true })
    const abort = () => { void browser.close() }
    options.signal?.addEventListener('abort', abort, { once: true })
    const warnings: string[] = []
    try {
      const context = await browser.newContext({ viewport: { width: job.width, height: job.height }, deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'zh-CN' })
      const page = await context.newPage()
      page.setDefaultTimeout(timeout)
      await page.goto(job.url, { waitUntil: 'networkidle' })
      // 关闭动画与过渡，保证截图稳定；滚动一遍触发懒加载。
      await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }' })
      await page.evaluate(scrollThrough)
      await page.waitForTimeout(300)
      const design = await context.newPage()
      design.setDefaultTimeout(timeout)
      const blocks = []
      // 先把所有区块的节点量完，再开始截图：截图会滚动页面与内部容器，夹在中间量会把后面区块的位置量偏。
      const measured = new Map<string, Record<string, MeasuredNode>>()
      for (const block of job.blocks) {
        options.signal?.throwIfAborted()
        measured.set(block.nodeId, await page.evaluate(collect, { attribute: 'data-design', ids: block.ids }))
      }
      // 整页截图：在任何区块截图之前截，页面还没有被滚动过；连同页面根的矩形一起返回，compare 按它裁出设计稿对应的范围。
      let pageShot: { image: Buffer; root?: MeasuredNode['rect']; reference?: Buffer } | undefined
      if (job.pageShot) {
        try {
          options.signal?.throwIfAborted()
          await page.evaluate(resetScroll)
          const root = (await page.evaluate(collect, { attribute: 'data-design', ids: [job.pageShot.rootId] }))[job.pageShot.rootId]
          pageShot = { image: await page.screenshot({ type: 'png', fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css', timeout }), ...(root ? { root: root.rect } : {}) }
          // 兜底参考页：画布的整页参考图没拿到时，把工作室按设计数据渲染的那一页在同样的宽度下截下来，当作对比图的设计稿一侧。
          if (job.pageShot.referenceHtml) {
            try {
              await design.setViewportSize({ width: job.width, height: job.height })
              await design.goto(pathToFileURL(job.pageShot.referenceHtml).href, { waitUntil: 'load' })
              await design.evaluate(scrollThrough)
              await design.evaluate(resetScroll)
              // 只截页面根的范围：有内容横向溢出时整页截图会比设计稿宽，缩放之后高度就和设计稿对不上了。
              const frame = await design.evaluate((id: string) => {
                const element = [...document.querySelectorAll('[data-design]')].find(item => item.getAttribute('data-design') === id)
                if (!element) return undefined
                const rect = element.getBoundingClientRect()
                return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height }
              }, job.pageShot.rootId)
              const clip = frame && frame.width >= 1 && frame.height >= 1 ? { x: Math.max(0, Math.round(frame.x)), y: Math.max(0, Math.round(frame.y)), width: Math.round(frame.width), height: Math.round(frame.height) } : undefined
              pageShot.reference = await design.screenshot({ type: 'png', fullPage: true, ...(clip ? { clip } : {}), animations: 'disabled', caret: 'hide', scale: 'css', timeout })
            } catch (error) { warnings.push('兜底参考页截图失败，这次没有并排对比图：' + (error instanceof Error ? error.message : String(error)).slice(0, 200)) }
          }
        } catch (error) { warnings.push('整页截图失败，整页图片对比没有做：' + (error instanceof Error ? error.message : String(error)).slice(0, 200)) }
      }
      for (const block of job.blocks) {
        options.signal?.throwIfAborted()
        const nodes = measured.get(block.nodeId)!
        let screenshot: Buffer | undefined
        // 被隐藏的区块截不到图，等它「变得可见」只会白等到超时；隐藏本身由 compare 报出。
        if (nodes[block.nodeId] && !nodes[block.nodeId]!.hidden && nodes[block.nodeId]!.rect.width > 0 && nodes[block.nodeId]!.rect.height > 0) {
          try { screenshot = await page.locator('[data-design="' + block.nodeId.replace(/"/g, '\\"') + '"]').first().screenshot({ type: 'png', animations: 'disabled', scale: 'css', caret: 'hide', timeout }) }
          catch (error) { warnings.push(block.nodeId + '：区块截图失败：' + (error instanceof Error ? error.message : String(error))) }
        }
        let designNodes: Record<string, MeasuredNode> | undefined
        if (block.exportHtml) {
          try {
            // 视口宽度取区块设计宽度：导出 HTML 的根没有宽度时按视口撑开，这样它的盒子才等于设计稿里的盒子。
            await design.setViewportSize({ width: Math.max(1, block.width ?? job.width), height: job.height })
            await design.goto(pathToFileURL(block.exportHtml).href, { waitUntil: 'load' })
            // 导出 HTML 里的 <img> 是行内元素，行盒会给容器多算约 4px 基线间隙；按块显示后容器高度才等于稿面。
            await design.addStyleTag({ content: 'img { display: block; }' })
            await design.evaluate(scrollThrough)
            designNodes = await design.evaluate(collect, { attribute: 'data-node-id', ids: block.ids })
          } catch (error) { warnings.push(block.nodeId + '：导出 HTML 渲染失败，位置只按规格表比对：' + (error instanceof Error ? error.message : String(error))) }
        }
        blocks.push({ nodeId: block.nodeId, nodes, design: designNodes, screenshot })
      }
      // 整页位置：用各区块在导出 HTML 里渲染出的尺寸生成骨架页，在基准宽度下量出区块在稿面整页里的位置。
      let layout: { design: Record<string, MeasuredNode>; root?: MeasuredNode } | undefined
      if (job.page) {
        try {
          options.signal?.throwIfAborted()
          const rendered: Record<string, { width: number; height: number }> = {}
          for (const block of blocks) { const rect = block.design?.[block.nodeId]?.rect; if (rect) rendered[block.nodeId] = { width: rect.width, height: rect.height } }
          await design.setViewportSize({ width: job.width, height: job.height })
          await design.setContent(job.page.build(rendered), { waitUntil: 'load' })
          await page.evaluate(resetScroll)
          layout = { design: await design.evaluate(collect, { attribute: 'data-node-id', ids: job.page.ids }), root: (await page.evaluate(collect, { attribute: 'data-design', ids: [job.page.rootId] }))[job.page.rootId] }
        } catch (error) { warnings.push('整页位置没有比对：骨架页渲染失败：' + (error instanceof Error ? error.message : String(error))) }
      }
      // 小屏复测：把同一页面的视口缩到指定宽度再量一遍，供 compare 核对各节点是否等比缩小。
      let narrow: { width: number; nodes: Record<string, MeasuredNode>; documentWidth?: number } | undefined
      if (job.narrow) {
        try {
          options.signal?.throwIfAborted()
          await page.setViewportSize({ width: job.narrow.width, height: job.height })
          await page.evaluate(scrollThrough)
          await page.evaluate(resetScroll)
          await page.waitForTimeout(300)
          narrow = { width: job.narrow.width, nodes: await page.evaluate(collect, { attribute: 'data-design', ids: job.narrow.ids }), documentWidth: await page.evaluate(contentWidth) }
        } catch (error) { warnings.push('小屏复测没有完成：' + (error instanceof Error ? error.message : String(error))) }
      }
      return { blocks, warnings, ...(layout ? { page: layout } : {}), ...(narrow ? { narrow } : {}), ...(pageShot ? { pageShot } : {}) }
    } finally {
      options.signal?.removeEventListener('abort', abort)
      await browser.close().catch(() => {})
    }
  }
}
