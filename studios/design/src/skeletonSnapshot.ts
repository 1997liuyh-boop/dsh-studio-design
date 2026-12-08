/**
 * 骨架快照：在浏览器里打开骨架预览页，截一张整页图，并量出每个节点画在哪里。
 * 骨架自检（skeletonCheck.ts）拿它和画布的整页截图比。只有这一个文件碰浏览器。
 */
import { loadChromium } from './measure.ts'

/** 快照：image 是整页截图（PNG，每个稿面 px 一个像素），boxes 是带 data-design 的元素相对页面左上角的盒子。 */
export interface SkeletonSnapshot { image: Buffer; boxes: { id: string; x: number; y: number; width: number; height: number }[] }

/** 在页面里执行：量出带 data-design 的元素相对页面左上角的盒子，和页面的总高度。里面不能有嵌套的函数（转译后会带上页面里没有的辅助函数）。 */
function collectBoxes(): { boxes: SkeletonSnapshot['boxes']; height: number } {
  const boxes: SkeletonSnapshot['boxes'] = []
  for (const element of Array.from(document.querySelectorAll('[data-design]'))) {
    const rect = element.getBoundingClientRect()
    boxes.push({ id: element.getAttribute('data-design') ?? '', x: rect.x + window.scrollX, y: rect.y + window.scrollY, width: rect.width, height: rect.height })
  }
  return { boxes, height: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) }
}

/** 整页截图的高度上限（px）：再高的页面浏览器截不下来。 */
export const SNAPSHOT_MAX_HEIGHT = 16_000

/**
 * @param options.url 骨架预览页的地址（本地文件用 file:// 地址，素材要能按页面里写的路径取到）。
 * @param options.width 设计稿宽度：页面按这个宽度渲染。
 * @returns 页面太高或截图失败时返回 undefined。
 */
export async function renderSnapshot(options: { module: string; url: string; width: number; signal?: AbortSignal; timeoutMs?: number }): Promise<SkeletonSnapshot | undefined> {
  const timeout = options.timeoutMs ?? 30_000
  const chromium = await loadChromium(options.module)
  const browser = await chromium.launch({ headless: true })
  const abort = () => { void browser.close() }
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const context = await browser.newContext({ viewport: { width: Math.max(320, Math.round(options.width)), height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' })
    const page = await context.newPage()
    page.setDefaultTimeout(timeout)
    await page.goto(options.url, { waitUntil: 'load' })
    const measured = await page.evaluate(collectBoxes)
    if (!measured.boxes.length || measured.height > SNAPSHOT_MAX_HEIGHT) return undefined
    const image = await page.screenshot({ type: 'png', fullPage: true, animations: 'disabled', caret: 'hide', timeout })
    return { image, boxes: measured.boxes }
  } catch (error) {
    if (options.signal?.aborted) throw error
    return undefined
  } finally {
    options.signal?.removeEventListener('abort', abort)
    await browser.close().catch(() => undefined)
  }
}
