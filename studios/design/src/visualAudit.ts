/**
 * 看图验收：整页比对之后，把差异最集中的几个区域各做成一张「左设计稿、右页面」的对照图，
 * 交给会话里的看图工具（dsh-vision-router 的 vision_describe），让视觉模型说出具体是哪里不同。
 *
 * 为什么要有这一步：像素比对只能说「这一块有 43% 的像素不一样」，写代码的模型看不了图，只能对着数字猜；
 * 逐节点的数值比对又抓不到整块缺失、层叠错、图用错这类问题。视觉模型量不准像素，但看得出「少了一个关闭按钮」。
 * 所以它只当验收员：指出问题、帮着排除噪音，不写页面，它的判断也不计入实测的失败数。
 *
 * 只在会话开启了识图（看图工具对这个 Agent 可见）时才做：图片会发给看图插件配置的视觉供应商，开不开由用户在会话里决定。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Image } from './compare.ts'

/** 一轮比对最多看几块、一共最多花多久：看图是整个比对里最慢的一步，不让它拖长每一轮。 */
export const VISUAL_MAX_TILES = 3
export const VISUAL_BUDGET_MS = 90_000
export const VISUAL_CALL_MS = 45_000
/** 对照图每半边最高多少像素：再高视觉模型会把图缩得看不清，取其中差异最密的一段。 */
export const VISUAL_TILE_MAX_HEIGHT = 1400

/** 一张待看的对照图：对应哪个区块、图片在项目里的位置、这个区块里不一致像素的比例。 */
export interface VisualTile {
  nodeId: string; name: string; image: string; ratio: number
  /** 这张图不是某个区块，而是整页里不一致像素最密的一段（通栏）：结论单列，不接在区块的像素差异后面。 */
  band?: true
}
/** 整页横段的高度（页面像素）与入选门槛：这一段里（已选区块之外）不一致的像素不低于 8%。 */
export const VISUAL_BAND_ROWS = 1000
export const VISUAL_BAND_MIN_RATIO = 0.08

export const VISUAL_KINDS = ['missing', 'extra', 'image', 'text', 'color', 'position', 'size', 'clipped', 'other'] as const
export type VisualKind = typeof VISUAL_KINDS[number]
const KIND_LABEL: Record<VisualKind, string> = { missing: '页面上缺少', extra: '页面上多出', image: '图片不是同一张', text: '文字不同', color: '颜色不同', position: '位置不同', size: '大小不同', clipped: '被遮挡或裁切', other: '其他不同' }

/** 视觉模型指出的一处不同：是哪个元素、稿面与页面各是什么样。 */
export interface VisualFinding { kind: VisualKind; what: string; design?: string; page?: string }

export interface VisualTileReport extends VisualTile {
  /** 视觉模型认为左右两半看不出明显不同。 */
  same?: boolean
  findings: VisualFinding[]
  /** 对照图和上一轮一模一样，直接沿用了上一轮的结论。 */
  cached?: true
  /** 这一块没看成的原因。 */
  error?: string
}

export interface VisualAudit {
  /** done = 至少看成了一块；off = 会话没有开启识图；unavailable = 看图工具这次不可用；skipped = 这次调用关掉了。 */
  status: 'done' | 'off' | 'unavailable' | 'skipped'
  note?: string
  tiles: VisualTileReport[]
  /** 看图后端出了故障（限流、超时、认证失败）：调用方据此在一段时间内不再尝试。 */
  backendDown?: string
}

type Box = { x: number; y: number; width: number; height: number }
const area = (box: Box) => box.width * box.height
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/**
 * 挑出值得看的区域：不一致比例不低于四分之一、面积够大的区块，按不一致的像素量从多到少取前几个。
 * 和已选区域大半重叠的（父子区块）不重复看。
 */
export function pickVisualRegions<T extends Box & { ratio: number }>(regions: readonly T[], max = VISUAL_MAX_TILES): T[] {
  const chosen: T[] = []
  const ranked = regions.filter(region => region.ratio >= 0.25 && area(region) >= 4000).sort((a, b) => b.ratio * area(b) - a.ratio * area(a))
  for (const region of ranked) {
    if (chosen.length >= max) break
    if (chosen.some(item => overlap(item, region) >= 0.6 * Math.min(area(item), area(region)))) continue
    chosen.push(region)
  }
  return chosen
}

/** 整页里的一段：从第 y 行起 rows 行，mismatched 是其中（已选区块之外）不一致的像素数。 */
export interface HotBand { y: number; rows: number; mismatched: number; ratio: number }

/**
 * 整页里不一致像素最密的几段（通栏、各 rows 行高）。
 * 按区块的不一致比例挑，会漏掉「大区块里只错了一处」：首屏一千多像素高，大标题错位只占它一成多，到不了四分之一。
 * 人看整页时最先看到的恰恰是这种地方，所以再按像素量挑几段，和区块互补。
 * @param taken 已经选中的区块（差异图坐标）：它们里面的像素不重复计。
 */
export function hotBands(mask: Uint8Array, width: number, height: number, rows: number, max: number, taken: readonly Box[] = [], minRatio = VISUAL_BAND_MIN_RATIO): HotBand[] {
  const size = Math.min(rows, height)
  if (size <= 0 || width <= 0 || max <= 0) return []
  const perRow = new Float64Array(height)
  for (let y = 0; y < height; y += 1) {
    const spans = taken.filter(box => y >= box.y && y < box.y + box.height)
    let sum = 0
    for (let x = 0; x < width; x += 1) if (mask[y * width + x] && !spans.some(box => x >= box.x && x < box.x + box.width)) sum += 1
    perRow[y] = sum
  }
  const bands: HotBand[] = []
  while (bands.length < max) {
    let current = 0
    for (let row = 0; row < size; row += 1) current += perRow[row]!
    let best = current, offset = 0
    for (let row = size; row < height; row += 1) { current += perRow[row]! - perRow[row - size]!; if (current > best) { best = current; offset = row - size + 1 } }
    if (best < minRatio * width * size) break
    bands.push({ y: offset, rows: size, mismatched: best, ratio: Math.round(best / (width * size) * 1000) / 1000 })
    // 选过的行清零：下一段只看别处
    for (let row = offset; row < offset + size; row += 1) perRow[row] = 0
  }
  return bands
}

/**
 * 区域比 rows 高时，取其中不一致像素最多的连续 rows 行。
 * @returns 这一段相对区域顶部的行偏移。
 */
export function densestRows(mask: Uint8Array, maskWidth: number, x: number, y: number, width: number, height: number, rows: number): number {
  if (rows >= height) return 0
  const perRow = new Uint32Array(height)
  for (let row = 0; row < height; row += 1) { let sum = 0; const start = (y + row) * maskWidth + x; for (let column = 0; column < width; column += 1) sum += mask[start + column]!; perRow[row] = sum }
  let current = 0
  for (let row = 0; row < rows; row += 1) current += perRow[row]!
  let best = current, offset = 0
  for (let row = rows; row < height; row += 1) { current += perRow[row]! - perRow[row - rows]!; if (current > best) { best = current; offset = row - rows + 1 } }
  return offset
}

/** 对照图：左设计稿、右页面，中间一条深色竖线分开，白底。两半按顶对齐、各自保持原尺寸。 */
export function pairImage(design: Image, page: Image, gutter = 16): Image {
  const width = design.width + gutter + page.width, height = Math.max(design.height, page.height)
  const data = new Uint8Array(width * height * 4).fill(255)
  const draw = (panel: Image, offset: number) => {
    for (let y = 0; y < panel.height; y += 1) for (let x = 0; x < panel.width; x += 1) {
      const from = (y * panel.width + x) * 4, to = (y * width + offset + x) * 4, alpha = panel.data[from + 3]! / 255
      for (let channel = 0; channel < 3; channel += 1) data[to + channel] = Math.round(panel.data[from + channel]! * alpha + 255 * (1 - alpha))
    }
  }
  draw(design, 0); draw(page, design.width + gutter)
  const line = design.width + Math.floor(gutter / 2) - 1
  for (let y = 0; y < height; y += 1) for (let x = line; x < line + 2; x += 1) { const to = (y * width + x) * 4; data[to] = 40; data[to + 1] = 40; data[to + 2] = 40 }
  return { width, height, data }
}

/** 交给视觉模型的问题：只要肉眼明显的不同，回答限定成一个 JSON 对象。 */
export function visualQuestion(name: string): string {
  return [
    '这张图被中间一条深色竖线分成左右两半：左半是设计稿，右半是按它实现的网页，两边是同一个区域「' + name.replace(/\s+/g, ' ').slice(0, 40) + '」。',
    '请对照左右两半，只找肉眼明显能看出的不同：右半缺了左半有的东西、右半多出了东西、图片不是同一张、文字内容不同、颜色明显不同、位置或大小明显不同、内容被遮挡或裁切。',
    '忽略字体粗细与渲染的细微差别、抗锯齿，以及几个像素以内的偏移。看不清的地方不要猜。',
    '只回一个 JSON 对象，不要任何别的文字，形如：',
    '{"same": false, "differences": [{"kind": "missing", "what": "右上角的关闭按钮", "design": "有一个白色的叉号按钮", "page": "这里是空的"}]}',
    'kind 只能是 missing（右半缺少）、extra（右半多出）、image（图片不同）、text（文字不同）、color（颜色不同）、position（位置不同）、size（大小不同）、clipped（被遮挡或裁切）、other 之一；',
    'what 用元素上的文字或外观说明是哪个元素；design 与 page 分别写它在左半、右半是什么样。最多列 6 条，最明显的排前面。',
    '左右看不出明显不同时回 {"same": true, "differences": []}。',
  ].join('\n')
}

const clip = (value: unknown, length: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, length) : ''

/**
 * 解析视觉模型的回答。回答外面套了代码块、前后带几句话都认；
 * 看图工具自己的故障结果（ok:false，带 VISION_ 开头的代码）单独标出来——那是后端的问题，换个问法没有用。
 */
export function parseVisualAnswer(answer: string): { same: boolean; findings: VisualFinding[] } | { failed: string; backend: boolean } {
  const start = answer.indexOf('{'), end = answer.lastIndexOf('}')
  let parsed: unknown
  if (start >= 0 && end > start) { try { parsed = JSON.parse(answer.slice(start, end + 1)) } catch { /* 不是合法的 JSON，下面按格式不对处理 */ } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { failed: '视觉模型的回答不是约定的 JSON：' + clip(answer, 80), backend: false }
  const body = parsed as Record<string, unknown>
  if (body.ok === false) return { failed: clip(body.code, 60) || clip(body.message, 120) || clip(body.error, 120) || '看图后端不可用', backend: true }
  if (!Array.isArray(body.differences) && typeof body.same !== 'boolean') return { failed: '视觉模型的回答里没有 differences：' + clip(answer, 80), backend: false }
  const findings: VisualFinding[] = []
  for (const item of Array.isArray(body.differences) ? body.differences : []) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>, what = clip(row.what, 60)
    if (!what) continue
    const kind = (VISUAL_KINDS as readonly string[]).includes(String(row.kind)) ? row.kind as VisualKind : 'other'
    const design = clip(row.design, 80), page = clip(row.page, 80)
    findings.push({ kind, what, ...(design ? { design } : {}), ...(page ? { page } : {}) })
    if (findings.length >= 6) break
  }
  return { same: findings.length === 0, findings }
}

/** 把一块的看图结论写成一句话，接在这一块的像素差异说明后面。 */
export function describeVisualFindings(findings: readonly VisualFinding[]): string {
  return findings.map((item, index) => (index + 1) + ') ' + KIND_LABEL[item.kind] + '：' + item.what + (item.design || item.page ? '（' + [item.design ? '稿面 ' + item.design : '', item.page ? '页面 ' + item.page : ''].filter(Boolean).join('；') + '）' : '')).join('；')
}

export interface VisualAuditOptions {
  /** 上几轮看过的对照图（按图片内容认）：图没变就不再问一遍。 */
  cache: Map<string, { same: boolean; findings: VisualFinding[] }>
  budgetMs?: number
  callMs?: number
  signal?: AbortSignal
}

/**
 * 逐块把对照图交给看图工具并收集结论。
 * 后端出故障（限流、超时、调用报错）时后面的几块不再尝试；只是回答格式不对时只跳过那一块。
 * @param ask 调用看图工具：给图片的绝对路径和问题，返回它的回答原文。
 */
export async function runVisualAudit(root: string, tiles: readonly VisualTile[], ask: (image: string, question: string, signal: AbortSignal) => Promise<string>, options: VisualAuditOptions): Promise<VisualAudit> {
  const started = Date.now(), budget = options.budgetMs ?? VISUAL_BUDGET_MS, reports: VisualTileReport[] = []
  let down: string | undefined
  for (const tile of tiles.slice(0, VISUAL_MAX_TILES)) {
    options.signal?.throwIfAborted()
    let bytes: Buffer
    try { bytes = await readFile(join(root, tile.image)) } catch { reports.push({ ...tile, findings: [], error: '对照图读不到' }); continue }
    const key = createHash('sha256').update(tile.nodeId).update(bytes).digest('hex')
    const known = options.cache.get(key)
    if (known) { reports.push({ ...tile, same: known.same, findings: known.findings, cached: true }); continue }
    const left = budget - (Date.now() - started)
    if (down || left < 8000) { reports.push({ ...tile, findings: [], error: down ?? '这一轮的看图时间用完了' }); continue }
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(new Error('看图超时')), Math.min(options.callMs ?? VISUAL_CALL_MS, left))
    const onAbort = () => controller.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const parsed = parseVisualAnswer(await ask(join(root, tile.image), visualQuestion(tile.name), controller.signal))
      if ('failed' in parsed) { if (parsed.backend) down = parsed.failed; reports.push({ ...tile, findings: [], error: parsed.failed }) }
      else { options.cache.set(key, parsed); reports.push({ ...tile, same: parsed.same, findings: parsed.findings }) }
    } catch (error) {
      options.signal?.throwIfAborted()
      down = (error instanceof Error ? error.message : String(error)).slice(0, 160) || '看图工具调用失败'
      reports.push({ ...tile, findings: [], error: down })
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort) }
  }
  const seen = reports.filter(item => !item.error)
  if (!seen.length) return { status: 'unavailable', note: '看图验收没有做成：' + (down ?? reports[0]?.error ?? '没有可看的对照图') + '。这一轮照实测的差异清单修改即可。', tiles: reports, ...(down ? { backendDown: down } : {}) }
  const found = seen.reduce((sum, item) => sum + item.findings.length, 0)
  return {
    status: 'done', tiles: reports, ...(down ? { backendDown: down } : {}),
    note: '看图验收看了 ' + seen.length + ' 块差异最大的区域，指出 ' + found + ' 处不同（写在对应区块的 page-pixel 差异说明里）。这是视觉模型对照左右两图的判断，用来定位问题，不是实测：和实测差异对得上的先改；对不上的先打开 where 指的代码确认，确认不了就不改。',
  }
}
