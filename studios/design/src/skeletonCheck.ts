/**
 * 骨架自检：页面骨架交给模型之前，工作室自己把它渲染出来，和画布的整页截图比一遍。
 * 骨架是照设计数据推出来的，蒙版、混合、缺的素材这类情况数据里看不出来——画出来却是一块色块、一片空白。
 * 以前这种错要等模型写完页面、跑了比对才发现；这里提前到预读：
 *   - 画出来和稿面差得很多、里面又没有文字的节点：取一张节点整图换上，再画一遍确认确实变好了才留下。
 *   - 其余差得很多的地方：记下来，写进还原方案和还原说明，提醒不要照抄骨架。
 * 纯计算，不碰文件与浏览器：图片与盒子由调用方给。
 */
import type { SkeletonElement } from './layoutSkeleton.ts'

/** 解码后的图片（RGBA）。 */
export interface CheckImage { width: number; height: number; data: Uint8Array }
export interface CheckBox { x: number; y: number; width: number; height: number }

/** 小格的边长（稿面 px）：按小格的平均色比，字体回落、抗锯齿、半像素的错位都落在一格里，不算差异。 */
export const CHECK_CELL = 8
/** 两边小格平均色各通道相差超过它，这一格算不一致。 */
export const CHECK_CELL_TOLERANCE = 40
/** 不一致的小格占到这个比例，算「画出来和稿面差得很多」。 */
export const CHECK_HIGH = 0.45
/** 换上整图之后，不一致的比例要降到原来的这么多以下（并且不再算「差得很多」）才算修好。 */
export const CHECK_IMPROVED = 0.6
/** 换上整图之后算不算修好。 */
export const improved = (before: number, after: number): boolean => after < CHECK_HIGH && after <= before * CHECK_IMPROVED
/** 小于这个面积（稿面 px²）的节点不单独看：几格的事，噪音大于信息。 */
export const CHECK_MIN_AREA = 6400
/** 自动换整图的节点面积上限（稿面 px²）：再大的整块换成一张图，等于放弃了里面的结构。 */
export const CHECK_MAX_FIX_AREA = 600_000
/** 一次预读最多自动换几张整图：每张都要画布截一次图。 */
export const CHECK_MAX_FIXES = 4
/** 最多记几处「仍有差异」。 */
export const CHECK_MAX_FLAGS = 6

/**
 * 两张图里各取一块，按小格的平均色比。
 * @param design 画布截图；designScale 是它每个稿面 px 有几个像素（整页截图可能是半尺寸）。
 * @param actual 骨架的截图；actualScale 同理。
 * @returns ratio 是不一致小格的比例；两块大小不一样时，多出来的部分全算不一致。cells 为 0 表示没有可比的范围。
 */
export function coarseMismatch(design: CheckImage, designBox: CheckBox, designScale: number, actual: CheckImage, actualBox: CheckBox, actualScale = 1, cell = CHECK_CELL, tolerance = CHECK_CELL_TOLERANCE): { ratio: number; cells: number } {
  const width = Math.min(designBox.width, actualBox.width), height = Math.min(designBox.height, actualBox.height)
  if (width < 1 || height < 1) return { ratio: 0, cells: 0 }
  const columns = Math.ceil(width / cell), rows = Math.ceil(height / cell)
  // 一格的平均色：超出图片范围的像素不计；整格都在图片外面时返回 undefined。
  const mean = (image: CheckImage, box: CheckBox, scale: number, column: number, row: number): [number, number, number] | undefined => {
    const x0 = Math.max(0, Math.round((box.x + column * cell) * scale)), y0 = Math.max(0, Math.round((box.y + row * cell) * scale))
    const x1 = Math.min(image.width, Math.round((box.x + Math.min(width, (column + 1) * cell)) * scale)), y1 = Math.min(image.height, Math.round((box.y + Math.min(height, (row + 1) * cell)) * scale))
    if (x1 <= x0 || y1 <= y0) return undefined
    let r = 0, g = 0, b = 0
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
      const at = (y * image.width + x) * 4, alpha = image.data[at + 3]! / 255
      r += image.data[at]! * alpha + 255 * (1 - alpha); g += image.data[at + 1]! * alpha + 255 * (1 - alpha); b += image.data[at + 2]! * alpha + 255 * (1 - alpha)
    }
    const count = (x1 - x0) * (y1 - y0)
    return [r / count, g / count, b / count]
  }
  let cells = 0, off = 0
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const a = mean(design, designBox, designScale, column, row), b = mean(actual, actualBox, actualScale, column, row)
    // 两边都在画面外（被页面裁掉的装饰）：不比。只有一边在画面里：算不一致。
    if (!a && !b) continue
    cells += 1
    if (!a || !b || Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) > tolerance) off += 1
  }
  if (!cells) return { ratio: 0, cells: 0 }
  // 大小不一样：按较大的那块算总面积，多出来的部分全算不一致。
  const larger = Math.max(designBox.width, actualBox.width) * Math.max(designBox.height, actualBox.height), extra = Math.max(0, larger / (width * height) - 1)
  return { ratio: Math.round(Math.min(1, (off + cells * extra) / (cells * (1 + extra))) * 1000) / 1000, cells }
}

/** 骨架里一个节点的自检结果。 */
export interface CheckFinding {
  nodeId: string
  name?: string
  /** 不一致小格的比例。 */
  ratio: number
  /** 稿面上的盒子（相对页面左上角，稿面 px）。 */
  box: CheckBox
  /** 骨架画出来的盒子。 */
  drawn: CheckBox
  /** 可以自动换成节点整图：里面没有文字、不太大、画布截得到、也不是已经换过的整图。 */
  fixable: boolean
  /** 整图从哪个节点截：一般就是它自己；实例内部的节点画布不给单独截，借主组件里对应的那个节点。 */
  source?: string
  /** 不能自动换的原因。 */
  why?: 'text' | 'large' | 'instance' | 'whole'
}

/**
 * 从骨架里挑出画出来和稿面差得很多的节点，由外向内：
 *   能换整图的节点整个报出来，不再往里看；不能换的（里面有文字、太大）先看它的子节点，子节点里没有再报它自己。
 * @param drawn 骨架渲染后各节点的盒子（按 data-design）。
 * @param designBoxes 各节点在稿面上的盒子（相对页面左上角）。
 * @param whole 已经用整图实现的节点。
 * @param twins 实例内部的节点 → 这张稿里它的主组件中对应的节点（同样大小）：截后者的图可以给前者用。
 */
export function checkSkeleton(page: SkeletonElement, input: { design: CheckImage; designScale: number; actual: CheckImage; actualScale?: number; drawn: ReadonlyMap<string, CheckBox>; designBoxes: ReadonlyMap<string, CheckBox>; whole?: ReadonlySet<string>; twins?: ReadonlyMap<string, string> }): { similarity: number; checked: number; findings: CheckFinding[] } {
  const hasText = (element: SkeletonElement): boolean => element.text !== undefined && element.text.trim() !== '' || element.children.some(hasText)
  let checked = 0
  const measure = (element: SkeletonElement): { ratio: number; box: CheckBox; drawn: CheckBox } | undefined => {
    const box = element.id ? input.designBoxes.get(element.id) : undefined, drawn = element.id ? input.drawn.get(element.id) : undefined
    if (!box || !drawn || box.width * box.height < CHECK_MIN_AREA || drawn.width < 1 || drawn.height < 1) return undefined
    const result = coarseMismatch(input.design, box, input.designScale, input.actual, drawn, input.actualScale ?? 1)
    if (result.cells < 16) return undefined
    checked += 1
    return { ratio: result.ratio, box, drawn }
  }
  const visit = (element: SkeletonElement): CheckFinding[] => {
    const own = measure(element)
    // 往里看；里面报出来的全是它自己（一个实例）内部截不了图的节点、它又没有文字时，改成报整个实例：实例本身画布能截。
    const inner = (): CheckFinding[] => {
      const deeper = element.children.flatMap(visit)
      const id = element.id, box = id ? input.designBoxes.get(id) : undefined, drawn = id ? input.drawn.get(id) : undefined
      if (!id || id.includes('/') || !box || !drawn || !deeper.length || !deeper.every(finding => finding.why === 'instance' && finding.nodeId.startsWith(id + '/'))) return deeper
      if (hasText(element) || box.width * box.height > CHECK_MAX_FIX_AREA || input.whole?.has(id)) return deeper
      return [{ nodeId: id, ...(element.name ? { name: element.name } : {}), ratio: own?.ratio ?? Math.max(...deeper.map(finding => finding.ratio)), box, drawn, fixable: true, source: id }]
    }
    if (!own || own.ratio < CHECK_HIGH) return inner()
    const twin = element.id!.includes('/') ? input.twins?.get(element.id!) : undefined
    const why: CheckFinding['why'] = input.whole?.has(element.id!) ? 'whole' : hasText(element) ? 'text' : own.box.width * own.box.height > CHECK_MAX_FIX_AREA ? 'large' : element.id!.includes('/') && !twin ? 'instance' : undefined
    const finding: CheckFinding = { nodeId: element.id!, ...(element.name ? { name: element.name } : {}), ratio: own.ratio, box: own.box, drawn: own.drawn, fixable: !why, ...(why ? { why } : { source: twin ?? element.id! }) }
    if (finding.fixable || why === 'whole') return [finding]
    // 里面有文字或太大：先看子节点里有没有更具体的；实例内部的节点画布不给单独截图，往里看也一样，直接报它。
    if (why === 'instance') return [finding]
    const deeper = inner()
    return deeper.length ? deeper : [finding]
  }
  const rootBox = page.id ? input.designBoxes.get(page.id) : undefined, rootDrawn = page.id ? input.drawn.get(page.id) : undefined
  const overall = rootBox && rootDrawn ? coarseMismatch(input.design, rootBox, input.designScale, input.actual, rootDrawn, input.actualScale ?? 1) : { ratio: 0, cells: 0 }
  const findings = page.children.flatMap(visit)
  return { similarity: Math.round((1 - overall.ratio) * 1000) / 1000, checked, findings }
}

/** 自检的结论：写进清单，还原方案与还原说明从这里取。 */
export interface SkeletonCheck {
  /** ok = 比过了；skipped = 没法比（note 说明原因）。 */
  status: 'ok' | 'skipped'
  note?: string
  /** 骨架与画布截图按小格比的相似度（0–1）；换过整图的话是换完之后的。 */
  similarity?: number
  /** 比了多少个节点。 */
  checked?: number
  /** 自动换成节点整图的：before / after 是换之前、之后不一致小格的比例。 */
  fixed?: { nodeId: string; name?: string; before: number; after: number; image: string }[]
  /** 仍然差得很多、没有自动处理的：reason 说明为什么没换。pair 是对照图（左稿面、右骨架）。 */
  flagged?: { nodeId: string; name?: string; ratio: number; reason: string; pair?: string }[]
  /** 骨架的整页截图。 */
  image?: string
}

/** 没有自动换整图的原因，给人看的说法。 */
export function flagReason(finding: Pick<CheckFinding, 'why'>, attempt?: 'failed' | 'no-better' | 'limit' | 'budget'): string {
  if (attempt === 'failed') return '想换成节点整图，画布没有截到'
  if (attempt === 'no-better') return '换成节点整图后仍然对不上，已换回'
  if (attempt === 'limit') return '自动换整图的数量已到上限'
  if (attempt === 'budget') return '预读时间不够，没有去截节点整图'
  return finding.why === 'text' ? '里面有文字，没有自动换成整图' : finding.why === 'large' ? '范围太大，没有自动换成整图' : finding.why === 'instance' ? '是实例内部的节点，画布不能单独截图' : finding.why === 'whole' ? '已经用了节点整图，仍然对不上' : '没有自动处理'
}

/** 自检结论写成几句话（不带句号）：还原方案与过程日志都用它。 */
export function describeSelfCheck(check: SkeletonCheck): string[] {
  if (check.status !== 'ok') return ['骨架自检没有做：' + (check.note ?? '原因不明')]
  const named = (item: { nodeId: string; name?: string }) => '「' + (item.name ?? item.nodeId) + '」'
  const fixed = check.fixed ?? [], flagged = check.flagged ?? []
  // 同名的（同一个组件用了几次）只写一遍。
  const listed = (items: readonly { nodeId: string; name?: string }[]) => { const names = [...new Set(items.map(named))]; return names.slice(0, 6).join('、') + (names.length > 6 ? ' 等' : '') }
  const lines = ['骨架自检：工作室把骨架渲染出来和整页参考图比过，按小格比相似度 ' + Math.round((check.similarity ?? 0) * 100) + '%（比了 ' + (check.checked ?? 0) + ' 个节点）' + (fixed.length || flagged.length ? '' : '，没有发现画得明显不对的地方')]
  if (fixed.length) lines.push('有 ' + fixed.length + ' 处照设计数据画出来和稿面对不上，已自动换成节点整图：' + listed(fixed))
  if (flagged.length) lines.push((fixed.length ? '还有 ' : '有 ') + flagged.length + ' 处差得多、没有自动处理：' + flagged.map(item => named(item) + '（' + item.reason + '）').join('、') + '；对照图（左稿面、右骨架）在 ' + (flagged.find(item => item.pair)?.pair?.replace(/[^/]+$/, '') ?? 'docs/design/self-check/') + '，还原时会重点核对，想整体出图可以在需求里写「整图 <节点>」')
  return lines
}
