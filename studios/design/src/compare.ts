/**
 * 几何与像素审计：用浏览器实测实现页面里 data-design 节点的位置、尺寸与计算样式，
 * 与预读规格表（manifest.blocks[].spec）及导出 HTML 在同一浏览器里的渲染结果逐项比对，
 * 再把每个区块的截图与 MasterGo 预览图做像素比对。测量函数可注入，比对与像素算法不依赖浏览器，
 * 结果写进目标项目 docs/design/compare-report.json，差异图写进 docs/design/compare/。
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { inside, readOptional, text } from './project.ts'
import { createHash } from 'node:crypto'
import { CHECKLIST_PATH, MANIFEST_PATH, imageSize, writeJsonAtomic, type BlockRecord, type Manifest } from './reader.ts'
import { normalizeColor, parseGradient, parseShadows, pxValue, type NodeSpec } from './spec.ts'
import type { ComponentLibrary } from './library.ts'
import { collapseOffsets, compareLayout, pageSkeleton, type PlacedBlock } from './layout.ts'
import { diffRegions, nodesIn, sideBySide } from './regions.ts'
import { VISUAL_BAND_ROWS, VISUAL_MAX_TILES, VISUAL_TILE_MAX_HEIGHT, densestRows, describeVisualFindings, hotBands, pairImage, pickVisualRegions, type VisualAudit, type VisualTile } from './visualAudit.ts'
import { readFile as readBinary } from 'node:fs/promises'
import { designRoot, parseNodeTree } from './reader.ts'
import { NARROW_WIDTH, type UnitPlan } from './unit.ts'
import { applyPlacementsToTree } from './anomalies.ts'
import { flowGroups, type PlannedNode } from './layoutPlan.ts'
import { RESTORE_DROP, ROUNDS_DIR, implementationFiles, restoreRound, trackRound } from './rounds.ts'

export interface Rect { x: number; y: number; width: number; height: number }
/** 浏览器 getComputedStyle 的原始字符串，比对时再归一化。 */
export interface MeasuredStyles {
  fontSize?: string
  lineHeight?: string
  fontWeight?: string
  fontFamily?: string
  color?: string
  backgroundColor?: string
  /** 四角圆角 [左上, 右上, 右下, 左下]。 */
  radius?: [string, string, string, string]
  borderWidth?: string
  borderStyle?: string
  borderColor?: string
  /** 内边距 [上, 右, 下, 左]。 */
  padding?: [string, string, string, string]
  opacity?: string
  /** box-shadow 的计算值；测量时已把 oklch 等颜色换算成 rgb。 */
  boxShadow?: string
  /** background-image 的计算值（渐变）。 */
  backgroundImage?: string
  textOverflow?: string
  whiteSpace?: string
  /** -webkit-line-clamp 的计算值：none 或行数。 */
  lineClamp?: string
  /** -webkit-text-stroke 的线宽与颜色。 */
  textStrokeWidth?: string
  textStrokeColor?: string
  /** filter 的计算值：渐变字的描边常用几个方向的 drop-shadow 来做。 */
  filter?: string
  display?: string
  /** position 的计算值：static / relative / absolute / fixed / sticky。 */
  position?: string
  flexDirection?: string
  rowGap?: string
  columnGap?: string
}
export interface MeasuredNode {
  rect: Rect
  text?: string
  /** 样式里的首选字体本机没有，浏览器回落到了别的字体：文字宽度和稿面不一样。 */
  fontMissing?: boolean
  styles?: MeasuredStyles
  /** 内容滚动尺寸：大于盒子即内容溢出（导出 HTML 在回落字体下 nowrap 文字撑宽时会这样）。 */
  scrollWidth?: number
  scrollHeight?: number
  /** img 元素：实际加载的图片尺寸与 object-fit，用于判断小图被拉伸。 */
  /** width / height 是图片自己的渲染尺寸：节点是容器、图片是它的子元素时，两者不一样大。 */
  image?: { src: string; naturalWidth: number; naturalHeight: number; objectFit: string; width?: number; height?: number }
  /** 节点是 RebornImage 的根（直接子元素是组件内部带 peer 类的 img）。 */
  rebornImage?: boolean
  /** 整个元素就是一张图（它自己是 img，或只包着一个 img）：用节点整图实现的节点。 */
  wholeImage?: boolean
  /** 元素里有图片、同时还有看得见的文字或别的带标记的元素：图片文件名、那些文字、带标记元素的个数。 */
  around?: { images: string[]; text: string; marked: number }
  /** 元素被隐藏：hidden 属性、display: none 或 visibility: hidden（含祖先）。 */
  hidden?: boolean
  /** 没被带 overflow 的祖先裁掉的面积占比（0–1）；老的测量结果没有此字段。 */
  visibleRatio?: number
  /**
   * 定位基准：这个元素的 offsetParent（最近的已定位祖先）上的节点标记；祖先没有标记时为空串，没有 offsetParent（如 fixed）时不带此字段。
   * 用来判断绝对定位的元素是不是相对稿面里的那个父节点摆放的。
   */
  offsetParent?: string
}
export interface MeasureBlock {
  nodeId: string
  /** 需要测量的节点 ID（含区块根）。 */
  ids: string[]
  /** 区块导出 HTML 的绝对路径；测量函数在同一浏览器里渲染它，得到设计侧的节点几何。 */
  exportHtml?: string
  /** 区块在设计稿里的宽度：渲染导出 HTML 时视口设为这个宽度，flex: 1 / align-self: stretch 的根才不会撑满整页。 */
  width?: number
}
export interface MeasureJob {
  url: string; width: number; height: number; blocks: MeasureBlock[]
  /**
   * 整页位置：各区块量完之后，测量函数用它们在导出 HTML 里渲染出的尺寸调用 build 得到骨架页，
   * 在基准宽度下渲染并量出 ids 的矩形（设计稿整页里的区块位置），同时在实现页面上找 rootId 对应的元素。
   */
  page?: { rootId: string; ids: string[]; build(rendered: Record<string, { width: number; height: number }>): string }
  /** 小屏复测：基准宽度量完之后把视口缩到这个宽度，再量一遍 ids。 */
  narrow?: { width: number; ids: string[] }
  /**
   * 整页截图：在基准宽度下截一张整页图，并量出 rootId 对应元素的矩形。
   * referenceHtml 是一份本地 HTML 的绝对路径：画布的整页参考图没拿到时，把它在同样的宽度下渲染并截图，当作对比图的设计稿一侧。
   */
  pageShot?: { rootId: string; referenceHtml?: string }
}
export interface BlockMeasurement {
  nodeId: string
  /** 实现页面里按 data-design 找到的节点，矩形为页面绝对坐标。 */
  nodes: Record<string, MeasuredNode>
  /** 导出 HTML 渲染后按 data-node-id 找到的节点，矩形为该页面的绝对坐标。 */
  design?: Record<string, MeasuredNode>
  /** 区块根元素的 PNG 截图。 */
  screenshot?: Buffer
  error?: string
}
export interface MeasureResult {
  blocks: BlockMeasurement[]; warnings: string[]
  /** 骨架页里各节点的矩形（含根），以及实现页面上标记了设计稿根节点的元素（没标记时为空）。 */
  page?: { design: Record<string, MeasuredNode>; root?: MeasuredNode }
  /** 小屏复测的结果：视口宽度、各节点的矩形，以及文档内容宽度（大于视口即横向溢出）。 */
  narrow?: { width: number; nodes: Record<string, MeasuredNode>; documentWidth?: number }
  /** 整页截图（PNG）与页面根元素的矩形；reference 是 referenceHtml 渲染出的截图。 */
  pageShot?: { image: Buffer; root?: Rect; reference?: Buffer }
}
/** 测量函数：真实实现用 Playwright，测试里可注入假数据。 */
export type Measurer = (job: MeasureJob) => Promise<MeasureResult>

export interface Difference {
  block: string
  node: string
  name?: string
  field: string
  expected: string
  actual: string
  /** 数值字段的差值绝对值（px）。 */
  delta?: number
  /** 位置类字段带方向的差值（实测 − 设计，px）：正数偏右 / 偏下。 */
  signed?: number
  /** 合并项：多少个节点有同样的偏移，此时 node 是它们共同的父容器（整页位置的合并项是页面根）。 */
  count?: number
  /** 这个节点在实现文件里的位置（文件:行号）：照它直接去改。找不到（节点没有标记，或标记是动态绑定的）时没有。 */
  where?: string
  /** 合并项涉及的节点 ID（最多 12 个）。 */
  nodes?: string[]
  /** fail 需要修复；hint 只记录（字体族不同、文字节点的自适应尺寸）。 */
  level: 'fail' | 'hint'
  /** 降级为 hint 的原因：font = 本机缺字体导致的文字度量差；overflow = 导出 HTML 渲染溢出；annotation = 这个节点按用户批注调整过。 */
  reason?: 'font' | 'overflow' | 'annotation'
  /** 排序权重：越大越靠前。 */
  weight: number
}
export interface PixelResult {
  /** 1 - 不一致像素 / 比对像素。 */
  similarity: number
  mismatched: number
  total: number
  width: number
  height: number
  designWidth: number
  designHeight: number
  /** 预览图与截图尺寸不同，已把预览图按宽度缩放后比较重叠区域。 */
  scaled: boolean
  /** 预览图含阴影外扩，已按节点盒居中裁掉外圈再比。 */
  cropped?: true
  diffImage?: string
  actualImage?: string
  /** 相似度低于 0.9 时的并排对照图：左稿面预览、中页面实测、右差异。 */
  sideImage?: string
  /** 不一致像素成片的区域（区块内坐标），按面积从大到小，最多 6 处。 */
  hotspots?: Hotspot[]
}
/** 一处像素差异区域及其对应的节点。 */
export interface Hotspot {
  x: number; y: number; width: number; height: number
  /** 这片区域占该区块全部不一致像素的比例。 */
  share: number
  /** 页面上落在这片区域里的节点（最具体的在前），形如「节点 ID 名称」。 */
  nodes: string[]
  /** 稿面这片区域里有、页面上没有找到 data-design 的节点：多半是漏做或没标记。 */
  designOnly?: string[]
}
export interface BlockReport {
  nodeId: string
  name: string
  /** folded：这个区块在页面骨架里没有单独的元素（写成了父容器的背景、裁切，或并进了一张节点整图），页面上本来就没有它。 */
  status: 'ok' | 'missing-root' | 'no-spec' | 'error' | 'folded'
  specNodes: number
  measured: number
  /** 规格表里有、页面上没找到 data-design 的节点（最多列 50 个）。 */
  unmeasured: string[]
  failures: number
  hints: number
  pixel?: PixelResult
  /** 整页图片对比里落在这个区块盒子内的结果：比逐区块的隔离预览图可信（那是单个图层的渲染，页面上却叠着别的内容）。 */
  page?: { similarity: number; mismatched: number; total: number }
  pixelIssue?: string
  /** 导出 HTML 渲染溢出，位置差异已降为提示。 */
  designOverflow?: true
  error?: string
}
export const FIDELITY_THRESHOLD = 0.9
export interface CompareResult {
  agentAction: 'repair' | 'verify'
  stage: 'compare'
  ready: boolean
  round: number
  url: string
  width: number
  thresholdPx: number
  issues: string[]
  warnings: string[]
  blocks: BlockReport[]
  /** 按权重排序的差异（最多 150 条，完整清单在 report 文件里）。 */
  differences: Difference[]
  summary: { blocks: number; measuredBlocks: number; specNodes: number; measured: number; failures: number; hints: number; /** 其中因本机缺字体降级的提示数。 */ fontHints: number; /** 其中因导出 HTML 渲染溢出降级的提示数。 */ overflowHints: number; similarity?: number; /** 整页位置（page-x / page-y）里需要修复的条数。 */ layoutFailures?: number; /** 小屏复测：视口宽度、核对的节点数与没有等比缩放的节点数；没做时没有此字段。 */ narrow?: { width: number; compared: number; failures: number }; /** 不能靠写进「剩余差异」放行的失败：缺字、图片被拉伸、小屏没缩放、元素找不到。按字段计数。 */ blocking?: { field: string; count: number }[]; /** 整页图片对比的相似度；没做时没有此字段。 */ pageSimilarity?: number }
  /**
   * 整页图片对比：页面整页截图对设计稿整页参考图逐像素比。regions 是不一致最集中的区块（按不一致的面积排序）。
   * 没有做（没有参考图、只比部分区块或截图失败）时没有此字段。
   */
  page?: PageCompare
  /** 整页位置比对的概况；没有做（只比部分区块、测量函数不支持或渲染失败）时说明原因。 */
  layout?: { compared: number; rootMeasured: boolean; offset: { x: number; y: number }; skipped?: string }
  /** 轮次记录：这是这份设计稿的第几次整页比对，以及此前整页相似度最高的是哪一轮；只比部分区块时没有。 */
  history?: { round: number; best?: { round: number; pageSimilarity: number }; snapshots: string; /** 这一轮比最好的一轮差得多，工作室已把这些实现文件恢复到 round 那一轮的版本。 */ restored?: { round: number; files: string[] } }
  report: string
  next: string
}

/** 同尺寸原图严格逐像素比对，包含透明通道，保留最小差异矩形。 */
export function exactPixels(actual: Image, design: Image, marked?: Uint8Array) {
  const { width, height } = design
  if (actual.width !== width || actual.height !== height) return
  let mismatched = 0, left = width, top = height, right = -1, bottom = -1
  for (let i = 0; i < width * height; i++) {
    const p = i * 4
    if (actual.data[p] === design.data[p] && actual.data[p + 1] === design.data[p + 1] &&
        actual.data[p + 2] === design.data[p + 2] && actual.data[p + 3] === design.data[p + 3]) continue
    const x = i % width, y = Math.floor(i / width)
    mismatched++
    marked?.set([230, 40, 40, 255], p)
    left = Math.min(left, x); top = Math.min(top, y)
    right = Math.max(right, x); bottom = Math.max(bottom, y)
  }
  return { mismatched, total: width * height, ...(mismatched ? { bounds: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } } : {}) }
}

export interface PageCompare {
  exact?: ReturnType<typeof exactPixels>
  /** 1 - 不一致像素 / 比对像素。 */
  similarity: number
  width: number
  /** 设计稿参考图与页面截图各自的高度（按页面宽度折算后），不相等时只比重叠的部分。 */
  designHeight: number
  actualHeight: number
  /** 参考图按宽度缩放过（半尺寸截的参考图）。 */
  scaled: boolean
  /** 并排对照图：左设计稿、中页面、右差异标红。 */
  sideImage?: string
  diffImage?: string
  /**
   * 对比图左侧用的是什么：canvas = 画布截的设计稿整页图；skeleton = 画布截图没拿到，用的是工作室按设计数据渲染的参考页
   * （布局、文字、切图都来自设计数据，但字体与特效和画布不完全一样）——这时相似度只供参考，不参与放行与回退。
   */
  reference?: 'canvas' | 'skeleton'
  /** 看图验收用的对照图：差异最集中的几个区域，各一张「左设计稿、右页面」。只在有画布原图的整页比对里生成。 */
  visualTiles?: VisualTile[]
  /** 看图验收的结论（视觉模型对照上面几张图的判断）；没做时 status 与 note 说明原因。 */
  visual?: VisualAudit
  /**
   * 骨架基线：预读时工作室自己写的页面骨架、同样对着这张参考图算出的相似度，和页面上比骨架差得多的区块
   * （skeleton / page 是各自不一致的比例；image 是「左稿面、中骨架、右页面」的对照图）。
   * 页面是从骨架改出来的：骨架对得上、页面对不上的地方，是改写时带进来的。
   */
  baseline?: { similarity: number; regressed: { nodeId: string; name: string; skeleton: number; page: number; image?: string }[] }
  regions: { nodeId: string; name: string; /** 这个区块盒子里不一致的比例。 */ ratio: number; x: number; y: number; width: number; height: number; /** 不一致的那些像素在设计稿与页面上各自的平均色；相差很大时才带，说明是大面积底色不同（缺底色、缺底图或图层顺序不对）。 */ designColor?: string; actualColor?: string }[]
}

/**
 * 一个区域里不一致的像素在设计稿与页面上各自的平均色。两者相差很大（各通道差的平方和开方不小于 48）时返回，否则返回空对象。
 * @param design 已缩到与页面截图同宽的设计稿图。
 */
export function regionColors(mask: Uint8Array, width: number, height: number, box: Rect, scale: number, design: Image, actual: Image): { designColor?: string; actualColor?: string } {
  const x0 = Math.max(0, Math.round(box.x * scale)), y0 = Math.max(0, Math.round(box.y * scale))
  const x1 = Math.min(width, design.width, actual.width, Math.round((box.x + box.width) * scale)), y1 = Math.min(height, design.height, actual.height, Math.round((box.y + box.height) * scale))
  const sums = [0, 0, 0, 0, 0, 0]
  let count = 0
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
    if (!mask[y * width + x]) continue
    const d = (y * design.width + x) * 4, a = (y * actual.width + x) * 4
    for (let channel = 0; channel < 3; channel += 1) { sums[channel]! += design.data[d + channel]!; sums[3 + channel]! += actual.data[a + channel]! }
    count += 1
  }
  if (count < 200) return {}
  const mean = sums.map(value => Math.round(value / count))
  if (Math.hypot(mean[0]! - mean[3]!, mean[1]! - mean[4]!, mean[2]! - mean[5]!) < 48) return {}
  const hexOf = (r: number, g: number, b: number) => '#' + [r, g, b].map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase()
  return { designColor: hexOf(mean[0]!, mean[1]!, mean[2]!), actualColor: hexOf(mean[3]!, mean[4]!, mean[5]!) }
}

/**
 * 把整页差异归到区块：统计每个盒子里不一致像素的比例。
 * @param mask 每像素一字节，1 表示不一致；宽度为 width。
 * @param scale 盒子坐标（设计稿像素）到差异图像素的倍数。
 */
export function attributeDiff(mask: Uint8Array, width: number, height: number, boxes: readonly { nodeId: string; name: string; box: Rect }[], scale = 1): { nodeId: string; name: string; ratio: number; mismatched: number; total: number; box: Rect }[] {
  return boxes.map(entry => {
    const x0 = Math.max(0, Math.round(entry.box.x * scale)), y0 = Math.max(0, Math.round(entry.box.y * scale))
    const x1 = Math.min(width, Math.round((entry.box.x + entry.box.width) * scale)), y1 = Math.min(height, Math.round((entry.box.y + entry.box.height) * scale))
    let mismatched = 0
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) if (mask[y * width + x]) mismatched += 1
    const total = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
    return { nodeId: entry.nodeId, name: entry.name, ratio: total ? Math.round(mismatched / total * 1000) / 1000 : 0, mismatched, total, box: entry.box }
  })
}

export const COMPARE_REPORT_PATH = 'docs/design/compare-report.json'
export const COMPARE_DIR = 'docs/design/compare'
/** 位置与尺寸的容差（px）。 */
export const POSITION_TOLERANCE = 2
/** 像素比对的颜色阈值（pixelmatch 同义，0–1）。 */
export const PIXEL_THRESHOLD = 0.1
const MAX_DIFFERENCES = 150
/** 用户一眼能看到的缺陷：文字被隐藏或裁掉、图片被拉伸、小屏下没有缩放、该有的元素找不到。verify 不接受用说明代替修复。 */
export const BLOCKING_FIELDS = ['text-hidden', 'text-clipped', 'stretch', 'narrow-size', 'data-design', 'layout-mode', 'removed', 'whole-image'] as const
/** 骨架基线：页面上某个区块不一致的比例比骨架高出这么多、且自身不低于下面这个比例，才算「改写时改坏了」。 */
export const BASELINE_DROP = 0.15, BASELINE_MIN = 0.2
/** 修复把以前还原对的内容删掉或改坏：排在所有差异的最前面。 */
const REGRESSION_WEIGHT = 700
/** 文档流内容被写成绝对定位：排在整页位置之后、单节点差异之前。 */
const LAYOUT_MODE_WEIGHT = 540
/** 绝对定位的根因诊断排在单节点差异的最前面：它一条顶替该节点的 x / y，并说明该改什么。 */
const POSITION_WEIGHT = 520
const weights = { textVisible: 510, narrow: 340, textStroke: 270, bitmap: 330, coverage: 60, truncate: 90, text: 100, radius: 150, border: 150, lineHeight: 200, shadow: 240, opacity: 260, fontWeight: 300, gap: 310, padding: 320, stretch: 350, fontSize: 400, gradient: 480, color: 500, background: 500 }

const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[^\s"'<>）)]*)?$/

/** 清单「预览地址」行里登记的本机地址；骨架占位符（括号开头）不算登记。 */
export function checklistPreviewUrl(markdown: string | null): string | undefined {
  if (!markdown) return undefined
  const match = /预览地址\s*[:：]\s*([^\n]*)/.exec(markdown)
  if (!match) return undefined
  const value = match[1]!.trim()
  if (!value || value.startsWith('（') || value.startsWith('(')) return undefined
  const url = /https?:\/\/\S+/.exec(value)?.[0]?.replace(/[，。；,;）)`]+$/, '')
  return url && loopback.test(url) ? url : undefined
}

/** 预览地址只接受回环地址：工具参数 → 实现清单 → 框架默认（workspaceUrl 是旧版页面保存的地址，现在不再传入）。 */
export function resolvePreviewUrl(options: { override?: unknown; checklist: string | null; workspaceUrl?: string; fallback?: string }): string {
  const override = options.override === undefined ? '' : text(options.override, 512).trim()
  const candidate = override || checklistPreviewUrl(options.checklist) || options.workspaceUrl || options.fallback || ''
  if (!candidate) throw new Error('没有预览地址：请先启动预览，并把本机地址写进 ' + CHECKLIST_PATH + ' 的「预览地址」行，或传入 url 参数')
  if (!loopback.test(candidate)) throw new Error('预览地址只接受本机回环地址（http://localhost:端口/…）：' + candidate)
  return candidate
}

const relative = (node: MeasuredNode, root: MeasuredNode): Rect => ({ x: node.rect.x - root.rect.x, y: node.rect.y - root.rect.y, width: node.rect.width, height: node.rect.height })
const round1 = (value: number) => Math.round(value * 10) / 10
const px = (value: number) => round1(value) + 'px'
const family = (value: string | undefined) => value?.split(',')[0]?.replace(/["']/g, '').trim().toLowerCase() ?? ''

/** 圆角解析：px 取数值，百分比 ≥ 50% 视为全圆。 */
function radiusPx(value: string | undefined, width: number, height: number): number | undefined {
  if (!value) return undefined
  const first = value.trim().split(/\s+/)[0]!
  if (first.endsWith('%')) return Number(first.slice(0, -1)) >= 50 ? Math.min(width, height) / 2 : Number(first.slice(0, -1)) / 100 * Math.min(width, height)
  return pxValue(first)
}
/** 圆角达到短边一半即为胶囊 / 圆形，两边都是胶囊时视为相等（238px 与 9999px 同义）。 */
function sameRadius(expected: number, actual: number, width: number, height: number): boolean {
  const limit = Math.max(0, Math.min(width, height) / 2 - 0.5)
  if (expected >= limit && actual >= limit) return true
  return Math.abs(expected - actual) < 0.5
}

/**
 * 两个归一后的颜色（#rrggbb 或 #rrggbbaa）是否相同：每个通道（含透明度）相差不超过 2。
 * 不是这种写法的（解析不了的原始字符串）按字面比较。
 */
export function sameColor(expected: string, actual: string): boolean {
  if (expected === actual) return true
  const channels = (value: string) => /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(value) ? [1, 3, 5, 7].map(index => index < value.length ? parseInt(value.slice(index, index + 2), 16) : 255) : undefined
  const a = channels(expected), b = channels(actual)
  return !!a && !!b && a.every((channel, index) => Math.abs(channel - b[index]!) <= 2)
}

/** 两组阴影是否一致：层数相同，每层的偏移、模糊、扩展各差不到 1px，颜色（按通道容差）与内外阴影相同。 */
export function sameShadows(expected: readonly string[], actual: readonly string[] | undefined): boolean {
  if (!actual || actual.length !== expected.length) return false
  return expected.every((layer, index) => {
    const a = layer.split(' '), b = actual[index]!.split(' ')
    if (a.length !== b.length) return false
    return a.every((part, position) => { const x = Number(part), y = Number(b[position]); return Number.isFinite(x) && Number.isFinite(y) ? Math.abs(x - y) < 1 : part === b[position] || sameColor(part, b[position]!) })
  })
}

/** 渐变方向归一成角度：to right = 90deg、to bottom（缺省）= 180deg；径向渐变与认不出的写法原样返回。 */
export function gradientAngle(gradient: NonNullable<NodeSpec['gradient']>): string {
  if (gradient.kind !== 'linear') return gradient.direction ?? ''
  const direction = (gradient.direction ?? 'to bottom').toLowerCase().trim()
  const named: Record<string, number> = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270, 'to top right': 45, 'to right top': 45, 'to bottom right': 135, 'to right bottom': 135, 'to bottom left': 225, 'to left bottom': 225, 'to top left': 315, 'to left top': 315 }
  if (direction in named) return named[direction] + 'deg'
  const degrees = /^(-?[\d.]+)deg$/.exec(direction)
  return degrees ? ((Math.round(Number(degrees[1])) % 360) + 360) % 360 + 'deg' : direction
}

/**
 * 比对一个规格节点：几何按容差，颜色、字号、字重、行高、圆角、描边精确；字体族不同只提示。
 * @param spec - 预读规格。
 * @param actual - 实现页面测得的节点；undefined 表示页面上没有 data-design。
 * @param actualRoot - 实现页面的区块根，位置相对它计算。
 * @param design - 导出 HTML 渲染后的同一节点（有则位置与尺寸以它为准）。
 * @param designRoot - 导出 HTML 渲染后的区块根。
 */
export function compareNode(block: string, spec: NodeSpec, actual: MeasuredNode, actualRoot: MeasuredNode, design: MeasuredNode | undefined, designRoot: MeasuredNode | undefined, options: { tolerance?: number; designUnreliable?: boolean; /** 它或它的同级里有回落字体的文字：横向差异按字体提示。 */ fontShifted?: boolean; /** 设计稿本身放大的位图文件名，不按拉伸报错。 */ designScaled?: ReadonlySet<string>; /** 不使用组件库时为 none：位图不要求用 RebornImage。 */ library?: ComponentLibrary; /** 稿面里的定位父节点：页面上测到的它（没标记时为空）、名字，以及它自己是否也在规格表里参与比对。 */ parent?: { id: string; name?: string; measured?: MeasuredNode; compared?: boolean } } = {}): Difference[] {
  const result: Difference[] = []
  const tolerance = options.tolerance ?? POSITION_TOLERANCE
  const base = { block, node: spec.id, name: spec.name }
  const rect = relative(actual, actualRoot)
  const rendered = design && designRoot ? relative(design, designRoot) : undefined
  // 导出 HTML 渲染溢出时它的几何不可信：尺寸退回规格表，位置只提示。
  const designRect = options.designUnreliable ? undefined : rendered
  const styles = actual.styles ?? {}
  // 本机缺稿面字体时文字度量不同：该文字节点的横向位置与宽度差异只提示并标明原因，避免淹没真实差异。
  // 字体对不上有两种：样式里没写稿面的字体；写了但本机没装，浏览器悄悄回落。两种情况文字宽度都和稿面不一样。
  // fontShifted：这个节点自己不是文字，但它或它的同级里有回落字体的文字——随文字宽度变的容器、被文字挤开的同级，横向差异同样来自字体。
  const fontMismatch = !!(spec.text !== undefined && (actual.fontMissing || spec.fontFamily && styles.fontFamily && !family(styles.fontFamily).includes(spec.fontFamily.toLowerCase()) && !styles.fontFamily.toLowerCase().includes(spec.fontFamily.toLowerCase()))) || !!options.fontShifted
  const numeric = (field: string, expected: number | undefined, value: number, level: Difference['level'] = 'fail', reason?: Difference['reason']) => {
    if (expected === undefined) return
    const delta = Math.abs(expected - value)
    // 被回落字体连带的节点只放过小幅的横向差异：差得多就不是字体的事了。
    if (level === 'hint' && reason === 'font' && options.fontShifted && spec.text === undefined && delta > 24) { level = 'fail'; reason = undefined }
    // 位置字段记下方向，后面把一批朝同一方向偏了同样距离的节点归并到共同父容器。
    if (delta > tolerance) result.push({ ...base, field, expected: px(expected), actual: px(value), delta: round1(delta), ...(field === 'x' || field === 'y' ? { signed: round1(value - expected) } : {}), level, weight: round1(delta), ...(level === 'hint' && reason ? { reason } : {}) })
  }
  // 文字节点没有显式宽高时随字体变化，尺寸差异只提示；显式尺寸与位置仍按容差判定。
  const horizontal = (fallback: Difference['level']): [Difference['level'], Difference['reason'] | undefined] => options.designUnreliable ? ['hint', 'overflow'] : fontMismatch ? ['hint', 'font'] : [fallback, undefined]
  numeric('width', designRect?.width ?? spec.width, rect.width, ...horizontal(spec.textual && spec.width === undefined ? 'hint' : 'fail'))
  numeric('height', designRect?.height ?? spec.height, rect.height, spec.textual && spec.height === undefined ? 'hint' : 'fail')
  if (rendered && spec.id !== block) {
    numeric('x', rendered.x, rect.x, ...horizontal('fail'))
    numeric('y', rendered.y, rect.y, options.designUnreliable ? 'hint' : 'fail', options.designUnreliable ? 'overflow' : undefined)
  }
  const exact = (field: keyof typeof weights, expected: string | number | undefined, value: string | number | undefined, delta?: number) => {
    if (expected === undefined || value === undefined || String(expected) === String(value)) return
    // 颜色各通道差 2 以内视为相同：主题色用 oklch 定义时，换算回 sRGB 的舍入会差 1，肉眼无法分辨。
    if ((field === 'color' || field === 'background' || field === 'border') && sameColor(String(expected), String(value))) return
    result.push({ ...base, field, expected: String(expected), actual: String(value), delta, level: 'fail', weight: weights[field] + (delta ?? 0) })
  }
  if (spec.text !== undefined) {
    const actualText = actual.text?.replace(/\s+/g, ' ').trim()
    if (actualText !== undefined && actualText !== spec.text) result.push({ ...base, field: 'text', expected: spec.text, actual: actualText.slice(0, 120), level: 'fail', weight: weights.text })
    exact('fontSize', spec.fontSize === undefined ? undefined : spec.fontSize + 'px', styles.fontSize, spec.fontSize !== undefined && pxValue(styles.fontSize) !== undefined ? Math.abs(spec.fontSize - pxValue(styles.fontSize)!) : undefined)
    exact('lineHeight', spec.lineHeight === undefined ? undefined : spec.lineHeight + 'px', styles.lineHeight, spec.lineHeight !== undefined && pxValue(styles.lineHeight) !== undefined ? Math.abs(spec.lineHeight - pxValue(styles.lineHeight)!) : undefined)
    exact('fontWeight', spec.fontWeight, styles.fontWeight === undefined ? undefined : styles.fontWeight === 'normal' ? 400 : styles.fontWeight === 'bold' ? 700 : Number(styles.fontWeight))
    exact('color', spec.color, normalizeColor(styles.color) ?? styles.color)
    if (fontMismatch) result.push({ ...base, field: 'fontFamily', expected: spec.fontFamily!, actual: family(styles.fontFamily), level: 'hint', weight: 0, reason: 'font' })
  }
  if (spec.background !== undefined) exact('background', spec.background, normalizeColor(styles.backgroundColor) ?? styles.backgroundColor)
  if (spec.radius && styles.radius) {
    const expectedBox = { width: designRect?.width ?? spec.width ?? rect.width, height: designRect?.height ?? spec.height ?? rect.height }
    const corners = ['左上', '右上', '右下', '左下']
    for (let index = 0; index < 4; index += 1) {
      const expected = spec.radius[index]!, value = radiusPx(styles.radius[index], rect.width, rect.height)
      if (value === undefined || sameRadius(expected, value, expectedBox.width, expectedBox.height)) continue
      result.push({ ...base, field: 'radius' + corners[index], expected: px(expected), actual: px(value), delta: round1(Math.abs(expected - value)), level: 'fail', weight: weights.radius + Math.abs(expected - value) })
      break
    }
  }
  // 位图被放大超过 1.25 倍（object-fit 不是 none / scale-down）：导出的是裁切或缩略图却被拉到稿面尺寸。SVG 无固有像素，不判。
  const image = actual.image
  const imageName = image ? decodeURIComponent(image.src.split(/[?#]/)[0]!.split('/').pop() ?? '') : ''
  if (image && image.naturalWidth > 0 && image.naturalHeight > 0 && !/\.svg(?:[?#]|$)/i.test(image.src) && !['none', 'scale-down'].includes(image.objectFit) && !options.designScaled?.has(imageName)) {
    // 量图片自己的渲染尺寸：节点是容器时（背景加子图），拿容器的尺寸去比会把正常的页面判成拉伸。
    const shown = { width: image.width ?? rect.width, height: image.height ?? rect.height }
    const scale = Math.max(shown.width / image.naturalWidth, shown.height / image.naturalHeight)
    // 页面是照稿面尺寸画的、图片也没有变形：素材本身分辨率低于稿面尺寸（导出的位图就这么大），不是页面写错了，只作提示。
    const wanted = { width: designRect?.width ?? spec.width, height: designRect?.height ?? spec.height }
    const asDesigned = image.width === undefined || image.width === rect.width ? wanted.width !== undefined && wanted.height !== undefined && Math.abs(shown.width - wanted.width) <= 2 && Math.abs(shown.height - wanted.height) <= 2 : false
    const undistorted = Math.abs(shown.width / shown.height - image.naturalWidth / image.naturalHeight) <= 0.03 * (image.naturalWidth / image.naturalHeight)
    // 没有变形的放大，改页面尺寸解决不了（缩回去反而和稿面对不上）：只有换更大的切图才行，所以不拦页面。变形了的才是页面写错。
    const lowRes = undistorted || asDesigned && Math.abs(shown.width / shown.height - image.naturalWidth / image.naturalHeight) <= 0.08 * (image.naturalWidth / image.naturalHeight)
    if (scale > 1.25) result.push({ ...base, field: lowRes ? 'low-res' : 'stretch', expected: '原图 ' + image.naturalWidth + '×' + image.naturalHeight, actual: '渲染 ' + px(shown.width) + '×' + px(shown.height) + '（放大 ' + round1(scale) + ' 倍，object-fit: ' + image.objectFit + '）' + (lowRes ? '：图片没有变形，是导出的位图分辨率不够，会发虚，改页面上的尺寸解决不了；要清晰需要更大的切图（需求里写「整图 <节点>」或请设计师导出 2 倍图）' : ''), delta: round1(scale), level: lowRes ? 'hint' : 'fail', weight: lowRes ? 0 : weights.stretch + scale * 10 })
  }
  // 稿面位图（图片节点或带子元素的图片填充）必须用 reborn-image：原生 img、CSS 背景图都不算。
  if (options.library !== 'none' && spec.bitmap && !actual.rebornImage) result.push({ ...base, field: 'reborn-image', expected: spec.bitmap === 'background' ? '图片填充用 RebornImage，子元素放进它的默认插槽' : '位图用 RebornImage（传稿面 width / height，mode 对应 object-fit）', actual: actual.image ? '原生 img' : '不是 RebornImage（可能是 CSS 背景图）', level: 'fail', weight: weights.bitmap })
  // 由内容撑开（hug）的节点：宽度随字体变化，真正决定外观的是内边距。按钮、胶囊、标签写死 w-[…] 时内边距通常被改掉，这里逐边核对。
  if (spec.padding && styles.padding && (spec.sizing?.width === 'hug' || spec.sizing?.height === 'hug')) {
    const sides = ['上', '右', '下', '左']
    const actualPadding = styles.padding.map(value => pxValue(value) ?? 0)
    const index = spec.padding.findIndex((value, side) => Math.abs(value - actualPadding[side]!) >= 1)
    if (index >= 0) result.push({ ...base, field: 'padding', expected: spec.padding.join(' ') + 'px', actual: actualPadding.map(round1).join(' ') + 'px（' + sides[index] + '边不同）', delta: round1(Math.abs(spec.padding[index]! - actualPadding[index]!)), level: 'fail', weight: weights.padding + Math.abs(spec.padding[index]! - actualPadding[index]!) })
  }
  // flex 容器的子项间距：页面也用 gap 且取值不同才报——这是子节点一起偏移的直接原因；用 margin / space-x 实现间距的不在这里判，由位置比对兜底。
  if (spec.gap !== undefined && /flex|grid/.test(styles.display ?? '')) {
    const value = pxValue(/column/.test(styles.flexDirection ?? '') ? styles.rowGap : styles.columnGap)
    if (value !== undefined && Math.abs(value - spec.gap) >= 1) result.push({ ...base, field: 'gap', expected: px(spec.gap), actual: px(value), delta: round1(Math.abs(value - spec.gap)), level: 'fail', weight: weights.gap + Math.abs(value - spec.gap) })
  }
  if (spec.opacity !== undefined && styles.opacity !== undefined) {
    const value = Number(styles.opacity)
    if (Number.isFinite(value) && Math.abs(value - spec.opacity) > 0.02) result.push({ ...base, field: 'opacity', expected: String(spec.opacity), actual: String(Math.round(value * 100) / 100), level: 'fail', weight: weights.opacity })
  }
  if (spec.shadow && styles.boxShadow !== undefined) {
    const value = parseShadows(styles.boxShadow)
    if (!sameShadows(spec.shadow, value)) result.push({ ...base, field: 'shadow', expected: spec.shadow.join('，'), actual: value ? value.join('，') : '没有阴影', level: 'fail', weight: weights.shadow })
  }
  if (spec.gradient && styles.backgroundImage !== undefined) {
    const value = parseGradient(styles.backgroundImage)
    const describe = (gradient: NonNullable<NodeSpec['gradient']>) => gradient.kind + '(' + [gradient.direction, ...gradient.stops].filter(Boolean).join(', ') + ')'
    if (!value) result.push({ ...base, field: 'gradient', expected: describe(spec.gradient), actual: '不是渐变（' + (normalizeColor(styles.backgroundColor) ?? styles.backgroundColor ?? '无底色') + '）', level: 'fail', weight: weights.gradient })
    else if (value.kind === 'linear' && spec.gradient.kind === 'linear' && value.stops.length === spec.gradient.stops.length && value.stops.every((stop, index) => sameColor(spec.gradient!.stops[spec.gradient!.stops.length - 1 - index]!, stop)) && Math.abs(Math.abs(parseFloat(gradientAngle(value)) - parseFloat(gradientAngle(spec.gradient))) - 180) < 1) { /* 同一个渐变反着写：方向差 180°、色标倒序，画出来一样 */ }
    else if (value.kind !== spec.gradient.kind || value.stops.length !== spec.gradient.stops.length || !value.stops.every((stop, index) => sameColor(spec.gradient!.stops[index]!, stop))) result.push({ ...base, field: 'gradient', expected: describe(spec.gradient), actual: describe(value), level: 'fail', weight: weights.gradient })
    // 方向写法各家不同（90deg / to right），归一后仍不同只提示，由像素对照确认。
    else if (gradientAngle(value) !== gradientAngle(spec.gradient)) result.push({ ...base, field: 'gradient', expected: describe(spec.gradient), actual: describe(value) + '（颜色一致，方向写法不同，请对照差异图确认）', level: 'hint', weight: 0 })
  }
  if (spec.truncate !== undefined && spec.text !== undefined && (styles.lineClamp !== undefined || styles.textOverflow !== undefined)) {
    const clamp = Number(styles.lineClamp)
    const value = Number.isInteger(clamp) && clamp > 0 ? clamp : styles.textOverflow === 'ellipsis' && styles.whiteSpace === 'nowrap' ? 1 : 0
    if (value !== spec.truncate) result.push({ ...base, field: 'truncate', expected: spec.truncate === 1 ? '单行，超出显示省略号' : '最多 ' + spec.truncate + ' 行，超出截断', actual: value === 0 ? '没有截断（文案变长会撑开或换行）' : value === 1 ? '单行省略' : '最多 ' + value + ' 行', level: 'fail', weight: weights.truncate })
  }
  if (spec.border) {
    const width = styles.borderStyle === 'none' || styles.borderStyle === undefined && styles.borderWidth === undefined ? 0 : pxValue(styles.borderWidth)
    // 浏览器把描边宽度吸附到整数设备像素（4.8px 读出 4px），容差放到 1px。
    if (width !== undefined && Math.abs(width - spec.border.width) >= 1) result.push({ ...base, field: 'borderWidth', expected: px(spec.border.width), actual: px(width), delta: round1(Math.abs(width - spec.border.width)), level: 'fail', weight: weights.border })
    else if (spec.border.color && styles.borderColor) exact('border', spec.border.color, normalizeColor(styles.borderColor) ?? styles.borderColor)
  }
  // 绝对定位的节点：按「相对稿面父节点的偏移」核对，并直接说出错位的原因。
  // 相对区块根的 x / y 只能说「偏了多少」，模型往往靠加 margin、改数值反复试；真正的原因通常是没用绝对定位，或定位基准（relative 的祖先）不是稿面里的那个父节点。
  const parent = options.parent
  if (spec.absolute && parent && (spec.left !== undefined || spec.top !== undefined)) {
    const moved = result.filter(item => item.field === 'x' || item.field === 'y')
    if (parent.measured) {
      const left = round1(actual.rect.x - parent.measured.rect.x), top = round1(actual.rect.y - parent.measured.rect.y)
      const offLeft = spec.left !== undefined && Math.abs(left - spec.left) > tolerance, offTop = spec.top !== undefined && Math.abs(top - spec.top) > tolerance
      const where = '「' + (parent.name ?? parent.id) + '」（' + parent.id + '）'
      if (offLeft || offTop) {
        const cause = styles.position !== undefined && !['absolute', 'fixed'].includes(styles.position)
          ? '页面上它不是绝对定位（position: ' + styles.position + '），位置由文档流决定。改法：它是排在内容里的一项时，核对所在容器的 padding / gap 与它前面各项的高度、margin（稿面上它在' + where + '里的 left / top 就是上面的期望值）；它是压在别的内容上的图层或舞台内容时才加 absolute 并写 left / top，' + where + '对应的元素加 relative'
          : actual.offsetParent !== undefined && actual.offsetParent !== parent.id
            ? '定位基准不对：页面上它相对的是' + (actual.offsetParent ? ' ' + actual.offsetParent + ' ' : '一个没有标记的祖先') + '而不是稿面里的父节点。改法：给' + where + '对应的元素加 relative，并去掉夹在两者之间的其它 relative / transform 祖先'
            : '定位基准是对的，数值不对。改法：把 left / top 直接改成稿面的值' + (spec.anchor ? '（稿面写法 ' + spec.anchor + '，贴右、贴底、居中的约束照它写）' : '') + '，不要用 margin 或 translate 去凑'
        const delta = Math.max(offLeft ? Math.abs(left - spec.left!) : 0, offTop ? Math.abs(top - spec.top!) : 0)
        // 本机缺稿面字体时，居中或贴右的文字节点左缘会随字宽变化：只有横向不对时降为提示。
        const fontOnly = fontMismatch && !offTop && !!spec.anchor
        for (const item of moved) result.splice(result.indexOf(item), 1)
        result.push({ ...base, field: 'position', expected: '相对' + where + ' left ' + (spec.left === undefined ? '—' : px(spec.left)) + '、top ' + (spec.top === undefined ? '—' : px(spec.top)), actual: 'left ' + px(left) + '、top ' + px(top) + '。' + cause, delta: round1(delta), level: fontOnly ? 'hint' : 'fail', ...(fontOnly ? { reason: 'font' as const } : {}), weight: fontOnly ? 0 : POSITION_WEIGHT + delta })
      } else if (parent.compared) {
        // 相对父节点的位置是对的：它相对区块根的偏移是父节点带来的，父节点自己会被报出来，这里不重复。
        for (const item of moved) result.splice(result.indexOf(item), 1)
      }
    } else if (moved.some(item => item.level === 'fail')) {
      result.push({ ...base, field: 'position', expected: '相对父节点 ' + parent.id + ' 绝对定位', actual: '页面上找不到 data-design="' + parent.id + '" 的元素，无法判断定位基准；给承载这组定位内容的容器加上这个标记后重查', level: 'hint', weight: 0 })
    }
  }
  return result
}

export interface Image { width: number; height: number; data: Uint8Array }

const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** 解码非隔行 PNG 为 RGBA；支持 1–16 位的灰度、RGB、调色板、带 alpha 各类型。 */
export function decodePng(buffer: Buffer): Image {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(signature)) throw new Error('不是 PNG 文件')
  let offset = 8, width = 0, height = 0, depth = 0, colorType = 0, interlace = 0
  const idat: Buffer[] = []
  let palette: Buffer | undefined, transparency: Buffer | undefined
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset), type = buffer.toString('latin1', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]!; colorType = data[9]!; interlace = data[12]! }
    else if (type === 'PLTE') palette = data
    else if (type === 'tRNS') transparency = data
    else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    offset += 12 + length
  }
  if (!width || !height) throw new Error('PNG 缺少 IHDR')
  if (interlace) throw new Error('暂不支持隔行 PNG')
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
  if (!channels) throw new Error('未知 PNG 颜色类型 ' + colorType)
  const bitsPerPixel = channels * depth, bytesPerPixel = Math.max(1, bitsPerPixel >> 3), stride = Math.ceil(width * bitsPerPixel / 8)
  const raw = inflateSync(Buffer.concat(idat))
  if (raw.length < (stride + 1) * height) throw new Error('PNG 数据不完整')
  const lines = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!, source = y * (stride + 1) + 1, target = y * stride, previous = (y - 1) * stride
    for (let x = 0; x < stride; x += 1) {
      const value = raw[source + x]!
      const left = x >= bytesPerPixel ? lines[target + x - bytesPerPixel]! : 0
      const up = y > 0 ? lines[previous + x]! : 0
      const upLeft = y > 0 && x >= bytesPerPixel ? lines[previous + x - bytesPerPixel]! : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = (left + up) >> 1
      else if (filter === 4) { const p = left + up - upLeft, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft); predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft }
      else if (filter !== 0) throw new Error('未知 PNG 滤波 ' + filter)
      lines[target + x] = (value + predictor) & 0xff
    }
  }
  const out = new Uint8Array(width * height * 4)
  const sample = (line: number, index: number): number => {
    // 按位深取样并归一到 0–255；16 位只取高字节。
    if (depth === 8) return lines[line * stride + index]!
    if (depth === 16) return lines[line * stride + index * 2]!
    const bit = index * depth, byte = lines[line * stride + (bit >> 3)]!, shift = 8 - depth - (bit & 7)
    const value = (byte >> shift) & ((1 << depth) - 1)
    return colorType === 3 ? value : Math.round(value * 255 / ((1 << depth) - 1))
  }
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const o = (y * width + x) * 4
    if (colorType === 0) { const v = sample(y, x); out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = transparency && depth === 8 && transparency.readUInt16BE(0) === v ? 0 : 255 }
    else if (colorType === 2) { out[o] = sample(y, x * 3); out[o + 1] = sample(y, x * 3 + 1); out[o + 2] = sample(y, x * 3 + 2); out[o + 3] = 255 }
    else if (colorType === 3) { const index = sample(y, x); out[o] = palette?.[index * 3] ?? 0; out[o + 1] = palette?.[index * 3 + 1] ?? 0; out[o + 2] = palette?.[index * 3 + 2] ?? 0; out[o + 3] = transparency && index < transparency.length ? transparency[index]! : 255 }
    else if (colorType === 4) { const v = sample(y, x * 2); out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = sample(y, x * 2 + 1) }
    else { out[o] = sample(y, x * 4); out[o + 1] = sample(y, x * 4 + 1); out[o + 2] = sample(y, x * 4 + 2); out[o + 3] = sample(y, x * 4 + 3) }
  }
  return { width, height, data: out }
}

/** 把 RGBA 编码为 8 位 RGBA PNG（无滤波），用于写差异图。 */
export function encodePng(image: Image): Buffer {
  const stride = image.width * 4, raw = Buffer.alloc((stride + 1) * image.height)
  for (let y = 0; y < image.height; y += 1) { raw[y * (stride + 1)] = 0; raw.set(image.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1) }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(body) >>> 0)
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(image.width, 0); ihdr.writeUInt32BE(image.height, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/** 双线性缩放到指定尺寸。 */
export function scaleImage(image: Image, width: number, height: number): Image {
  if (image.width === width && image.height === height) return image
  const out = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(image.height - 1, (y + 0.5) * image.height / height - 0.5), y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(image.height - 1, y0 + 1), fy = Math.max(0, sy - y0)
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(image.width - 1, (x + 0.5) * image.width / width - 0.5), x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(image.width - 1, x0 + 1), fx = Math.max(0, sx - x0)
      for (let c = 0; c < 4; c += 1) {
        const top = image.data[(y0 * image.width + x0) * 4 + c]! * (1 - fx) + image.data[(y0 * image.width + x1) * 4 + c]! * fx
        const bottom = image.data[(y1 * image.width + x0) * 4 + c]! * (1 - fx) + image.data[(y1 * image.width + x1) * 4 + c]! * fx
        out[(y * width + x) * 4 + c] = Math.round(top * (1 - fy) + bottom * fy)
      }
    }
  }
  return { width, height, data: out }
}

/**
 * 把看图验收的结论并进比对结果：每一块的结论接在这一块的整页像素差异（page-pixel）说明后面，
 * 写代码的模型本来就要处理那一条，现在它知道「这一块 43% 的像素不同」具体是哪里不同。
 * 视觉模型的判断不改变任何一条差异的级别，也不计入失败数——放行、轮次与回退仍然只看实测。
 */
export function applyVisualAudit(result: CompareResult, audit: VisualAudit): void {
  if (!result.page) return
  result.page.visual = audit
  for (const tile of audit.tiles) {
    if (tile.error) continue
    const text = tile.findings.length
      ? '看图验收（视觉模型对照 ' + tile.image + ' 左右两半的判断，用来定位，不是实测）：' + describeVisualFindings(tile.findings)
      : '看图验收：视觉模型对照 ' + tile.image + ' 的左右两半没有看出明显不同，这一块的像素差多半来自字体渲染或细小偏移，排在其他差异后面处理'
    // 整页横段不是某个区块：结论单列成一条，不接在那个区块的像素差异后面（那一条说的是另一张图）。
    const target = tile.band ? undefined : result.differences.find(item => item.field === 'page-pixel' && item.node === tile.nodeId)
    if (target) target.actual += '。' + text
    else if (tile.findings.length) result.differences.push({ block: tile.nodeId, node: tile.nodeId, name: tile.name, field: 'visual', expected: '与设计稿看起来一致', actual: text, level: 'hint', weight: 0 })
  }
}

/** 裁出子图。 */
export function cropImage(image: Image, x: number, y: number, width: number, height: number): Image {
  const out = new Uint8Array(width * height * 4)
  for (let row = 0; row < height; row += 1) out.set(image.data.subarray(((y + row) * image.width + x) * 4, ((y + row) * image.width + x + width) * 4), row * width * 4)
  return { width, height, data: out }
}

/** 预览图比截图在四周各多出同一圈（1–64px，宽高外扩相差不超过 2px）时视为阴影外扩，返回居中裁剪后的预览图；否则 undefined。 */
export function cropMargin(design: Image, actual: Image): Image | undefined {
  const mx = (design.width - actual.width) / 2, my = (design.height - actual.height) / 2
  if (mx < 1 || my < 1 || mx > 64 || my > 64 || Math.abs(mx - my) > 2) return undefined
  return cropImage(design, Math.floor(mx), Math.floor(my), actual.width, actual.height)
}

/** pixelmatch 的 YIQ 色差：alpha 先与白底混合。 */
function colorDelta(a: Uint8Array, b: Uint8Array, i: number, j: number): number {
  let r1 = a[i]!, g1 = a[i + 1]!, b1 = a[i + 2]!, a1 = a[i + 3]!
  let r2 = b[j]!, g2 = b[j + 1]!, b2 = b[j + 2]!, a2 = b[j + 3]!
  if (a1 === a2 && r1 === r2 && g1 === g2 && b1 === b2) return 0
  if (a1 < 255) { a1 /= 255; r1 = 255 + (r1 - 255) * a1; g1 = 255 + (g1 - 255) * a1; b1 = 255 + (b1 - 255) * a1 }
  if (a2 < 255) { a2 /= 255; r2 = 255 + (r2 - 255) * a2; g2 = 255 + (g2 - 255) * a2; b2 = 255 + (b2 - 255) * a2 }
  const y = (r1 - r2) * 0.29889531 + (g1 - g2) * 0.58662247 + (b1 - b2) * 0.11448223
  const i2 = (r1 - r2) * 0.59597799 - (g1 - g2) * 0.27417610 - (b1 - b2) * 0.32180189
  const q = (r1 - r2) * 0.21147017 - (g1 - g2) * 0.52261711 + (b1 - b2) * 0.31114694
  return 0.5053 * y * y + 0.299 * i2 * i2 + 0.1957 * q * q
}

/**
 * 像素比对：预览图按截图宽度缩放后比较重叠区域，返回相似度与差异图（灰底，不同像素标红）。
 * 不做抗锯齿检测，文字边缘的渲染差异会计入，相似度只作为趋势指标。
 */
export function diffImages(actual: Image, design: Image, threshold = PIXEL_THRESHOLD): { similarity: number; mismatched: number; total: number; scaled: boolean; diff: Image; width: number; height: number; /** 每像素一字节，1 表示不一致；用来把差异聚成区域。 */ mask: Uint8Array } {
  const scaled = design.width !== actual.width
  const reference = scaled ? scaleImage(design, actual.width, Math.max(1, Math.round(design.height * actual.width / design.width))) : design
  const width = actual.width, height = Math.min(actual.height, reference.height)
  const maxDelta = 35215 * threshold * threshold
  const diff = new Uint8Array(width * height * 4), mask = new Uint8Array(width * height)
  let mismatched = 0
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const i = (y * actual.width + x) * 4, j = (y * reference.width + x) * 4, o = (y * width + x) * 4
    if (colorDelta(actual.data, reference.data, i, j) > maxDelta) { mismatched += 1; mask[y * width + x] = 1; diff[o] = 255; diff[o + 1] = 0; diff[o + 2] = 0; diff[o + 3] = 255; continue }
    const alpha = actual.data[i + 3]! / 255
    const gray = 255 + ((actual.data[i]! * 0.29889531 + actual.data[i + 1]! * 0.58662247 + actual.data[i + 2]! * 0.11448223) * alpha + 255 * (1 - alpha) - 255) * 0.25
    diff[o] = diff[o + 1] = diff[o + 2] = Math.round(gray); diff[o + 3] = 255
  }
  const total = width * height
  return { similarity: total ? Math.round((1 - mismatched / total) * 1000) / 1000 : 0, mismatched, total, scaled, diff: { width, height, data: diff }, width, height, mask }
}

export interface CompareInput {
  root: string
  manifest: Manifest
  url: string
  measurer: Measurer
  round: number
  thresholdPx?: number
  /** 只比对这些区块（节点 ID）；缺省比对全部 status 为 ok 且有规格的区块。 */
  only?: string[]
  /** 本次任务的组件库模式；none 时位图不要求用 RebornImage。 */
  library?: ComponentLibrary
  /** 本次任务的基础单位；rpx 时在设计稿宽度之外再用小屏宽度测一轮。 */
  unit?: UnitPlan
  /**
   * 按用户批注调整过的节点（节点 ID → 批注的序号与原话）：这些节点和设计稿不一样是用户要的，
   * 差异只作提示；页面因此比之前的轮次「变差」时也不把文件恢复回去。
   */
  userEdits?: ReadonlyMap<string, string>
}

/** 小屏复测里最多列出的差异条数；其余只计数。 */
const MAX_NARROW_DIFFERENCES = 40

/**
 * 小屏复测：页面在基准宽度与小屏宽度各量一遍，每个节点相对页面根的位置与尺寸应当按宽度比例缩小。
 * 没缩的节点多半写了固定像素（图片只有 width / height 属性、px 写死的宽高），小屏下就会比周围内容大并错位。
 * 先报尺寸：尺寸没缩的节点，位置跟着错是结果不是原因；尺寸对了位置不对才单独报。
 * @param specs 节点 ID → 所在区块与规格（文字节点的尺寸随字体变化，只提示）。
 */
export function compareNarrow(base: ReadonlyMap<string, MeasuredNode>, narrow: Readonly<Record<string, MeasuredNode>>, options: { baseWidth: number; narrowWidth: number; rootId: string; specs: ReadonlyMap<string, { block: string; spec: NodeSpec }> }): { differences: Difference[]; compared: number; failures: number } {
  const ratio = options.narrowWidth / options.baseWidth
  const baseRoot = base.get(options.rootId)?.rect, narrowRoot = narrow[options.rootId]?.rect
  const all: Difference[] = []
  let compared = 0
  const allowed = (expected: number) => Math.max(POSITION_TOLERANCE, Math.abs(expected) * 0.03)
  for (const [id, entry] of options.specs) {
    const before = base.get(id), after = narrow[id]
    if (!before || !after || before.hidden || !before.rect.width || !before.rect.height) continue
    compared += 1
    const textual = entry.spec.text !== undefined || !!entry.spec.textual
    const expected = { width: before.rect.width * ratio, height: before.rect.height * ratio, x: (before.rect.x - (baseRoot?.x ?? 0)) * ratio, y: (before.rect.y - (baseRoot?.y ?? 0)) * ratio }
    const actual = { width: after.rect.width, height: after.rect.height, x: after.rect.x - (narrowRoot?.x ?? 0), y: after.rect.y - (narrowRoot?.y ?? 0) }
    const sizeDelta = Math.max(Math.abs(actual.width - expected.width) - allowed(expected.width), Math.abs(actual.height - expected.height) - allowed(expected.height))
    const common = { block: entry.block, node: id, name: entry.spec.name, level: textual ? 'hint' as const : 'fail' as const }
    if (sizeDelta > 0) {
      const unscaled = Math.abs(actual.width - before.rect.width) <= 1 && Math.abs(actual.height - before.rect.height) <= 1
      all.push({ ...common, field: 'narrow-size', expected: options.narrowWidth + ' 宽下应为 ' + px(expected.width) + '×' + px(expected.height) + '（' + options.baseWidth + ' 宽时 ' + px(before.rect.width) + '×' + px(before.rect.height) + '）', actual: px(actual.width) + '×' + px(actual.height) + (unscaled ? '，完全没有缩小：尺寸是固定像素（图片只写了 width / height 属性，或宽高写成了 px），改用本次的基础单位' : '，没有等比缩小：检查宽高是否混用了固定像素、rem 或百分比'), delta: round1(sizeDelta), weight: textual ? 0 : weights.narrow + sizeDelta })
      continue
    }
    const positionDelta = Math.max(Math.abs(actual.x - expected.x) - allowed(expected.x), Math.abs(actual.y - expected.y) - allowed(expected.y))
    if (positionDelta > 0) all.push({ ...common, field: 'narrow-position', expected: options.narrowWidth + ' 宽下距页面根 left ' + px(expected.x) + '、top ' + px(expected.y), actual: 'left ' + px(actual.x) + '、top ' + px(actual.y) + '：尺寸缩了但位置没跟着缩，定位值或它上方内容的高度没有用基础单位', delta: round1(positionDelta), weight: textual ? 0 : weights.narrow - 20 + Math.min(19, positionDelta / 10) })
  }
  const failures = all.filter(item => item.level === 'fail').length
  all.sort((a, b) => b.weight - a.weight)
  return { differences: all.slice(0, MAX_NARROW_DIFFERENCES), compared, failures }
}

/** 完整审计：测量 → 逐节点比对 → 像素比对 → 写报告与差异图。 */
export async function runCompare(input: CompareInput): Promise<CompareResult> {
  const { root, manifest, url, round } = input
  const tolerance = input.thresholdPx ?? POSITION_TOLERANCE
  const width = manifest.root.width ?? 1920, height = Math.min(Math.max(manifest.root.height ?? 1080, 720), 4000)
  const warnings: string[] = [], issues: string[] = []
  if (!manifest.root.width) warnings.push('预读清单没有记录画布宽度，按 1920 测量')
  // 被上层不透明图完全盖住的区块稿面上看不到，不要求实现，也不参与比对。
  const occluded = new Set((manifest.anomalies ?? []).filter(anomaly => anomaly.kind === 'occluded').map(anomaly => anomaly.nodeId))
  const candidates = manifest.blocks.filter(block => block.status === 'ok' && !occluded.has(block.nodeId) && (!input.only || input.only.includes(block.nodeId)))
  const jobs: MeasureBlock[] = []
  for (const block of candidates) {
    if (!block.spec?.length) continue
    // 导出 HTML 的根常是 flex: 1 或 align-self: stretch 而没有宽度，单独渲染会撑满视口；设计宽度按 区块宽度 → 规格根宽度 → 预览图宽度 取。
    const designWidth = block.width ?? block.spec[0]?.width ?? await previewWidth(root, block)
    jobs.push({ nodeId: block.nodeId, ids: [...new Set([block.nodeId, ...block.spec.map(node => node.id), ...block.spec.filter(node => node.absolute && node.parent).map(node => node.parent!)])], exportHtml: block.html ? await inside(root, block.html).catch(() => undefined) : undefined, width: designWidth === undefined ? undefined : Math.round(designWidth) })
  }
  if (!jobs.length) throw new Error('预读清单里没有带规格表的区块，请重新读取设计稿（需求里写「重新读取」）后再比对')
  // 整页位置：把设计稿页面结构按各区块的实际尺寸重排成骨架页，量出区块在稿面整页里的位置。只比部分区块时不做。
  let layoutSkipped = '', widthsReliable = true, absolutePage = false
  let page: MeasureJob['page']
  if (input.only) layoutSkipped = '本次只比对部分区块'
  else {
    let tree: ReturnType<typeof designRoot>
    try { const html = await readOptional(root, manifest.root.html, 8_000_000); tree = html ? designRoot(parseNodeTree(html)) : undefined }
    catch (error) { tree = undefined }
    if (!tree) layoutSkipped = '读不到设计稿根结构 ' + manifest.root.html
    else {
      // 导出里缺失或写偏的位置（没有坐标的实例、翻转件）先按另一条通道的坐标改回来，骨架页才是稿面的样子。
      if (manifest.anomalies?.length) applyPlacementsToTree(tree, manifest.anomalies)
      // 页面根下的节点大多是绝对定位（活动页、运营页）：整页位置直接比绝对坐标。
      const direct = tree.children.filter(child => child.id)
      absolutePage = direct.length >= 2 && direct.filter(child => /(?:^|;)\s*position\s*:\s*absolute/.test(child.style ?? '')).length >= direct.length * 0.6
      const known = new Map<string, { explicit: { width?: number; height?: number }; preview?: { width: number; height: number } }>()
      for (const block of manifest.blocks) if (block.status === 'ok') known.set(block.nodeId, { explicit: { width: block.width, height: block.height }, preview: await previewSize(root, block) })
      const skeletonRoot = tree
      page = {
        rootId: manifest.root.nodeId, ids: [...new Set([manifest.root.nodeId, ...jobs.map(job => job.nodeId)])],
        build: rendered => {
          const sizes = new Map<string, { width?: number; height?: number }>()
          for (const [id, entry] of known) {
            const size = designSize(entry.explicit, entry.preview, rendered[id])
            if (!size.widthReliable) widthsReliable = false
            sizes.set(id, { width: size.width, height: size.height })
          }
          return pageSkeleton(skeletonRoot, sizes)
        },
      }
    }
  }
  // 小屏复测：rpx 任务的页面要随屏幕等比缩放，基准宽度量完再用小屏宽度量一遍；只比部分区块时不做。
  const narrowWidth = input.unit?.unit === 'rpx' && !input.only && width > NARROW_WIDTH + 1 ? NARROW_WIDTH : undefined
  // 整页图片对比：预读截到了整页参考图、又是整页比对时，让测量函数在基准宽度下截一张整页图。
  const reference = !input.only && manifest.root.screenshot?.status === 'ok' && manifest.root.screenshot.path && /\.png$/i.test(manifest.root.screenshot.path) ? manifest.root.screenshot.path : undefined
  // 每次整页比对都要出一张对比效果图。画布的整页参考图没拿到时，用预读生成的页面骨架预览（按设计数据排出来的整页）兜底：
  // 它引用素材用的是以项目根为站点根的路径，换成相对路径另存一份，浏览器才能直接打开。
  let referenceHtml: string | undefined
  if (!reference && !input.only && manifest.layoutPlan?.skeletonPreview) {
    try {
      const preview = await readOptional(root, manifest.layoutPlan.skeletonPreview, 8_000_000)
      if (preview) {
        const up = COMPARE_DIR.split('/').map(() => '..').join('/') + '/'
        await mkdir(join(root, COMPARE_DIR), { recursive: true })
        referenceHtml = join(root, COMPARE_DIR, 'design-reference.html')
        await writeFile(referenceHtml, preview.replace(/(src=")\/(?!\/)/g, '$1' + up).replace(/(url\()\/(?!\/)/g, '$1' + up), 'utf8')
      }
    } catch (error) { referenceHtml = undefined; warnings.push('兜底参考页没有生成：' + (error instanceof Error ? error.message : String(error)).slice(0, 160)) }
  }
  const measured = await input.measurer({ url, width, height, blocks: jobs, ...(page ? { page } : {}), ...(reference || referenceHtml ? { pageShot: { rootId: manifest.root.nodeId, ...(referenceHtml ? { referenceHtml } : {}) } } : {}), ...(narrowWidth ? { narrow: { width: narrowWidth, ids: [...new Set([manifest.root.nodeId, ...jobs.flatMap(job => job.ids)])] } } : {}) })
  warnings.push(...measured.warnings)
  // 设计稿本身放大的位图（补导出证实原图就这么大）：页面按同样倍数放大不算拉伸。
  const designScaled = new Set(manifest.blocks.flatMap(block => block.assets.filter(asset => asset.scaledByDesign).map(asset => asset.path.split('/').pop()!)))
  await mkdir(join(root, COMPARE_DIR), { recursive: true })
  const differences: Difference[] = [], blocks: BlockReport[] = []
  // 页面上实际用到了哪些节点整图（按文件名认）：这些节点整体是一张图，里面的子节点在页面上没有对应元素。
  const shown = new Set(measured.blocks.flatMap(block => Object.values(block.nodes).map(node => node.image?.src.split(/[?#]/)[0]!.split('/').pop()).filter((name): name is string => !!name)))
  const expectedNodes = new Map<string, { block: string; name?: string }>(), measuredIds = new Set<string>()
  const wholeUsed = new Set((manifest.wholeImages ?? []).filter(whole => whole.image && shown.has(whole.image.split('/').pop()!)).map(whole => whole.nodeId))
  // 页面骨架里有哪些节点：骨架把铺满容器的色块、蒙版形状写成了父容器的背景与裁切，这些区块根在页面上没有元素是对的，
  // 不该每一轮都报「没有区块根元素」——那是一条实现者改不掉的提示。
  let skeletonIds: Set<string> | undefined
  // 骨架里哪些节点是一张节点整图（节点 → 图片文件名）：文字、图标都画在图里，页面上不该再往里叠。
  const skeletonWhole = new Map<string, string>(), stackedSeen = new Set<string>()
  let skeletonText = ''
  try {
    const skeleton = manifest.layoutPlan?.skeleton ? await readOptional(root, manifest.layoutPlan.skeleton, 4_000_000) : null
    if (skeleton) {
      skeletonText = skeleton
      skeletonIds = new Set([...skeleton.matchAll(/data-design="([^"]+)"/g)].map(match => match[1]!))
      const fileOf = new Map((manifest.wholeImages ?? []).filter(whole => whole.image).map(whole => [whole.nodeId, whole.image!.split('/').pop()!] as const))
      for (const tag of skeleton.match(/<(?:img|image)\b[^>]*>/g) ?? []) {
        const id = /data-design="([^"]+)"/.exec(tag)?.[1], file = id ? fileOf.get(id) : undefined
        if (id && file && tag.includes(file)) skeletonWhole.set(id, file)
      }
    }
  } catch (error) { /* 读不到骨架就照旧判定 */ }
  // 预读把几层垫底的装饰合成了一张图（写进容器背景，或一张定位的 img）：这些图层在页面上没有各自的元素是对的。
  // 用户指定的外部切图当了容器的背景：被它代替的垫底图层同样不该有各自的元素。
  const mergedIds = new Set([...(manifest.layoutPlan?.backdrops ?? []).flatMap(item => item.nodes), ...(manifest.externalSlices ?? []).filter(slice => slice.status === 'ok').flatMap(slice => slice.dropped ?? [])])
  for (const block of candidates) {
    const report: BlockReport = { nodeId: block.nodeId, name: block.name, status: 'ok', specNodes: block.spec?.length ?? 0, measured: 0, unmeasured: [], failures: 0, hints: 0 }
    blocks.push(report)
    if (!block.spec?.length) { report.status = 'no-spec'; continue }
    const result = measured.blocks.find(item => item.nodeId === block.nodeId)
    if (!result) { report.status = 'error'; report.error = '测量函数没有返回该区块'; continue }
    if (result.error) { report.status = 'error'; report.error = result.error; issues.push(block.name + '（' + block.nodeId + '）：' + result.error); continue }
    const actualRoot = result.nodes[block.nodeId]
    if (!actualRoot && skeletonIds?.size && !skeletonIds.has(block.nodeId)) { report.status = 'folded'; continue }
    if (!actualRoot) { report.status = 'missing-root'; issues.push(block.name + '（' + block.nodeId + '）：页面上没有 data-design="' + block.nodeId + '" 的区块根元素，无法测量'); continue }
    const designRoot = result.design?.[block.nodeId]
    // 导出 HTML 在回落字体下 nowrap 文字撑宽、内容溢出根盒时，渲染出的位置不代表稿面：只作提示，尺寸退回规格表。
    const overflow = designRoot && ((designRoot.scrollWidth ?? 0) > designRoot.rect.width + tolerance || (designRoot.scrollHeight ?? 0) > designRoot.rect.height + tolerance)
    if (overflow) { report.designOverflow = true; warnings.push(block.name + '（' + block.nodeId + '）：导出 HTML 渲染时内容溢出（' + Math.round(designRoot.scrollWidth ?? 0) + '×' + Math.round(designRoot.scrollHeight ?? 0) + ' > ' + Math.round(designRoot.rect.width) + '×' + Math.round(designRoot.rect.height) + '，常见于回落字体撑宽 nowrap 文字），该块位置差异只作提示，尺寸按规格表比对') }
    const unmeasured: string[] = [], own: Difference[] = []
    const names = new Map(block.spec.map(item => [item.id, item.name] as const))
    // 回落字体的文字会连带改变别的节点：包着它的容器跟着变宽变窄，同一个父容器里排在一起的同级被挤开。
    // 这些节点的横向差异（24px 以内）和文字自己的一样，不是页面写错，只作提示。
    const fontParentOf = new Map(block.spec.map(item => [item.id, item.parent] as const))
    const fontZone = new Set<string>()
    for (const item of block.spec) {
      if (!result.nodes[item.id]?.fontMissing) continue
      for (let id: string | undefined = item.id, depth = 0; id && depth < 4; id = fontParentOf.get(id), depth += 1) fontZone.add(id)
    }
    const fontShiftedOf = (spec: NodeSpec) => spec.text === undefined && (fontZone.has(spec.id) || (!!spec.parent && fontZone.has(spec.parent)))
    for (const spec of block.spec) {
      const actual = result.nodes[spec.id]
      if (!actual) { unmeasured.push(spec.id); continue }
      report.measured += 1
      const found = compareNode(block.nodeId, spec, actual, actualRoot, result.design?.[spec.id], designRoot, { tolerance, designUnreliable: !!overflow, fontShifted: fontShiftedOf(spec), designScaled, library: input.library, ...(spec.absolute && spec.parent ? { parent: { id: spec.parent, name: names.get(spec.parent), measured: result.nodes[spec.parent], compared: names.has(spec.parent) } } : {}) })
      // 带旋转 / 翻转的节点（或在这样的祖先里面）：页面上量到的是变换后的外接矩形，不和稿面的 left / top / 宽高逐项比；样式照常核对。
      const turned = spec.turned || spec.rotate !== undefined
      own.push(...(turned ? found.filter(item => !['x', 'y', 'width', 'height', 'position'].includes(item.field)) : found))
      // 文字描边（来自设计数据）：稿面有描边而页面上没有，标题字看上去就是另一种字。用整图实现的节点量不到文字样式，不核对。
      if (spec.textStroke && !actual.image && actual.styles?.textStrokeWidth !== undefined) {
        const width = parseFloat(actual.styles.textStrokeWidth) || 0, wanted = spec.textStroke.width
        // 外描边在 CSS 里写两倍线宽再用填充盖住内侧，两种线宽都算对。
        // 渐变字的填充是透明的（渐变靠背景裁切显示），-webkit-text-stroke 会吃掉字形的内侧；这类字用几个方向的 drop-shadow 在外面长出一圈，同样算有描边。
        const shadowList = [...(actual.styles.filter ?? '').matchAll(/drop-shadow\(((?:[^()]|\([^()]*\))*)\)/g)].filter(match => {
          const lengths = [...match[1]!.replace(/rgba?\([^()]*\)|#[0-9a-f]+/gi, ' ').matchAll(/(-?[\d.]+)px/g)].map(item => Math.abs(Number(item[1])))
          const reach = Math.max(lengths[0] ?? 0, lengths[1] ?? 0)
          return reach > 0 && Math.abs(reach - wanted) <= Math.max(0.6, wanted * 0.5) && (lengths[2] ?? 0) <= wanted
        })
        const shadows = shadowList.length
        const matches = shadows >= 2 || [wanted, wanted * 2].some(value => Math.abs(width - value) <= Math.max(0.6, value * 0.15))
        // 用 drop-shadow 做的描边，颜色看阴影的颜色。
        const shadowColor = shadows >= 2 ? /rgba?\([^()]*\)|#[0-9a-f]{3,8}\b/i.exec(shadowList[0]![1]!)?.[0] : undefined
        const color = shadowColor ? normalizeColor(shadowColor) ?? shadowColor : normalizeColor(actual.styles.textStrokeColor) ?? actual.styles.textStrokeColor
        const expected = wanted + 'px ' + (spec.textStroke.align === 'outside' ? '外' : spec.textStroke.align === 'inside' ? '内' : '居中') + '描边' + (spec.textStroke.color ? ' ' + spec.textStroke.color : '')
        if (!matches) own.push({ block: block.nodeId, node: spec.id, name: spec.name, field: 'textStroke', expected, actual: width ? '描边 ' + px(width) : '没有描边。改法：' + (spec.gradient
            ? '这是渐变字（填充透明，-webkit-text-stroke 会吃掉字形），用四个方向的 drop-shadow：filter: ' + [[wanted, 0], [-wanted, 0], [0, wanted], [0, -wanted]].map(([dx, dy]) => 'drop-shadow(' + dx + 'px ' + dy + 'px 0 ' + (spec.textStroke!.color ?? '描边色') + ')').join(' ') + '，或在下面垫一层带描边的同文字'
            : '-webkit-text-stroke: ' + (spec.textStroke.align === 'outside' ? wanted * 2 : wanted) + 'px ' + (spec.textStroke.color ?? '描边色') + (spec.textStroke.align === 'outside' ? ' 加 paint-order: stroke fill' : '')), level: 'fail', weight: weights.textStroke })
        else if (spec.textStroke.color && color && !sameColor(spec.textStroke.color, color)) own.push({ block: block.nodeId, node: spec.id, name: spec.name, field: 'textStroke', expected, actual: '描边颜色 ' + color, level: 'fail', weight: weights.textStroke })
      }
      // 文字必须完整可见：元素在、字号也对，但被隐藏或被容器裁掉一截，用户看到的就是缺字。
      if (spec.text !== undefined) {
        const label = '文字「' + spec.text.slice(0, 20) + '」'
        if (actual.hidden) own.push({ block: block.nodeId, node: spec.id, name: spec.name, field: 'text-hidden', expected: label + '可见', actual: '元素或它的祖先被隐藏（hidden 属性、display: none 或 visibility: hidden）；稿面里这段文字是显示的', level: 'fail', weight: weights.textVisible })
        else if (actual.visibleRatio !== undefined && actual.visibleRatio < 0.97) own.push({ block: block.nodeId, node: spec.id, name: spec.name, field: 'text-clipped', expected: label + '完整可见', actual: '只露出 ' + Math.round(actual.visibleRatio * 100) + '%，其余被带 overflow 的祖先裁掉：多半是容器内宽不够文字换了行（描边写成 border 会占掉内宽），或定位偏出了容器', level: 'fail', weight: weights.textVisible - 10 })
      }
    }
    // 三个以上节点朝同一方向偏了同样的距离：归并成一条，指向共同的父容器（它的 padding / gap / 对齐才是原因）。
    const found = collapseOffsets(own, block.nodeId, block.spec)
    for (const item of found) { if (item.level === 'fail') report.failures += 1; else report.hints += 1 }
    differences.push(...found)
    // 文字、图标、位图和带内边距的节点必须能测到：字号、图标与文字的间距、图片尺寸都只能在这些节点上核对。
    // 只标区块根会让这些差异全部漏掉，因此缺 data-design 本身算失败（列表项按节点 ID 逐项绑定）。
    // 用节点整图实现的节点（页面上是一张 img）：它里面的文字、图标都画在图里，页面上本来就没有对应元素，不要求标记。
    const parentOf = new Map(block.spec.map(item => [item.id, item.parent] as const))
    const insideWhole = (id: string) => { let current: string | undefined = id, guard = 0; while (current && guard++ < 64) { if ((current !== id && result.nodes[current]?.wholeImage) || wholeUsed.has(current)) return true; current = parentOf.get(current) } return false }
    for (const spec of block.spec) if (!expectedNodes.has(spec.id) && !insideWhole(spec.id) && !mergedIds.has(spec.id)) expectedNodes.set(spec.id, { block: block.nodeId, name: spec.text !== undefined ? '文字「' + spec.text.slice(0, 12) + '」' : spec.name })
    for (const id of Object.keys(result.nodes)) measuredIds.add(id)
    for (const id of unmeasured) {
      const spec = block.spec.find(item => item.id === id)!
      if (insideWhole(id) || mergedIds.has(id)) continue
      if (!(spec.text !== undefined || spec.tag === 'img' || spec.bitmap || spec.padding)) {
        // 不使用组件库时页面是从骨架来的：骨架里有的节点页面上都该有。少了就是改写时丢了一段，
        // 位置碰巧不影响别的节点时逐项比对看不出来，这里直接点名。
        if (input.library === 'none' && skeletonIds?.has(id)) {
          differences.push({ block: block.nodeId, node: id, name: spec.name, field: 'data-design', expected: '页面骨架里的节点「' + (spec.name ?? id) + '」带 data-design="' + id + '"', actual: '页面上找不到：多半是改写或拆组件时丢了这一段，从页面骨架 ' + manifest.layoutPlan!.skeleton + ' 里把它原样搬回来', level: 'fail', weight: weights.coverage })
          report.failures += 1
        }
        continue
      }
      const what = spec.text !== undefined ? '文字「' + spec.text.slice(0, 20) + '」' : spec.bitmap ? '图片' : spec.tag === 'img' ? '图标' : '带内边距的容器'
      differences.push({ block: block.nodeId, node: id, name: spec.name, field: 'data-design', expected: what + '带 data-design="' + id + '"', actual: '页面上找不到', level: 'fail', weight: weights.coverage })
      report.failures += 1
    }
    // 整图上又叠了一遍：骨架里这个节点只是一张图，页面上那张图还在，里面却多出文字或带标记的图层。
    // 多半是把新骨架并进旧页面时两套写法各留了一半——切图上已经有的字再写一遍，位置稍有出入就是重影。
    for (const [id, file] of skeletonWhole) {
      const node = result.nodes[id], around = node?.around
      if (!node || node.wholeImage || !around?.images.includes(file) || stackedSeen.has(id)) continue
      stackedSeen.add(id)
      const extra = [around.text ? '文字「' + around.text.slice(0, 24) + '」' : '', around.marked ? around.marked + ' 个带 data-design 的子元素' : ''].filter(Boolean).join('和 ')
      differences.push({ block: block.nodeId, node: id, name: block.spec.find(item => item.id === id)?.name, field: 'whole-image', expected: '页面骨架里这个节点是一张节点整图（' + file + '）：文字、图标、底图都已经画在图里，元素里只有这张图', actual: '页面上这张图还在，里面又叠着' + extra + '——同样的内容出现两遍。改法：把叠上去的这些全部删掉，只留那张图（照页面骨架 ' + manifest.layoutPlan!.skeleton + ' 里这个节点的写法）；要能点击就把图包进 button / a，读屏文字写在 alt 或 aria-label 里', level: 'fail', weight: weights.color })
      report.failures += 1
    }
    report.unmeasured = unmeasured.slice(0, 50)
    if (unmeasured.length > 50) report.unmeasured.push('…另 ' + (unmeasured.length - 50) + ' 个')
    await pixelCompare(root, block, result, report)
  }
  // 布局方式：设计树里应当进文档流的内容（稿面的自动布局子项，或工作室推断出的流式内容），页面上却是绝对定位。
  // 位置碰巧对得上也算失败：这样写的页面内容一变就错位，也不是能维护的代码。只比部分区块时照样核对量到的节点。
  if (manifest.designTree?.path) {
    try {
      const tree = JSON.parse(await readFile(await inside(root, manifest.designTree.path), 'utf8')) as { root?: PlannedNode }
      const positions = new Map<string, string | undefined>(), owner = new Map<string, string>()
      for (const block of measured.blocks) for (const [id, node] of Object.entries(block.nodes)) { if (!positions.has(id)) { positions.set(id, node.styles?.position); owner.set(id, block.nodeId) } }
      for (const group of tree.root ? flowGroups(tree.root) : []) {
        const pinned = group.ids.filter(id => ['absolute', 'fixed'].includes(positions.get(id) ?? ''))
        if (!pinned.length) continue
        const blockId = owner.get(group.parent) ?? owner.get(pinned[0]!) ?? pinned[0]!
        differences.push({
          block: blockId, node: group.parent, name: group.name, field: group.certain ? 'layout-mode' : 'layout-flow',
          expected: '「' + group.name + '」里的 ' + group.ids.length + ' 项' + (group.certain ? '在稿面是自动布局（flex）的子项' : '在稿面自上而下排开、互不重叠（工作室按几何关系推断）') + '，页面上进文档流',
          actual: '其中 ' + pinned.length + ' 项是绝对定位（' + pinned.slice(0, 6).join('、') + (pinned.length > 6 ? ' 等' : '') + '）。改法：去掉这些元素的 absolute 与 left / top，' + (group.certain ? '容器按设计树这个节点的 flex 写方向、gap、padding 与对齐' : '容器按设计树这个节点的 layout 写：gap 是各项上方的间距，left / align 是横向位置，背景与边框图层（layout.layers）才绝对定位') + '；容器高度由内容撑开',
          level: 'fail', weight: LAYOUT_MODE_WEIGHT + pinned.length, count: pinned.length, nodes: pinned.slice(0, 12),
        })
        const report = blocks.find(block => block.nodeId === blockId)
        if (report) report.failures += 1
      }
    } catch (error) { warnings.push('布局方式没有核对：读不了设计树 ' + manifest.designTree.path + '（' + (error instanceof Error ? error.message : String(error)).slice(0, 120) + '）') }
  }
  // 整页位置：区块在设计稿整页（骨架页）与实现页面里的位置，纵向按与上方区块的间距比，横向按到页面左缘的距离比。
  let layout: CompareResult['layout']
  const designPage = measured.page?.design, designPageRoot = designPage?.[manifest.root.nodeId]?.rect
  if (layoutSkipped || !designPage || !designPageRoot) layout = { compared: 0, rootMeasured: false, offset: { x: 0, y: 0 }, skipped: layoutSkipped || '测量函数没有返回整页布局（Playwright 渲染骨架页失败时见 warnings）' }
  else {
    const actualPageRoot = measured.page?.root?.rect
    const placed: PlacedBlock[] = []
    for (const block of candidates) {
      const design = designPage[block.nodeId]?.rect, actual = measured.blocks.find(item => item.nodeId === block.nodeId)?.nodes[block.nodeId]?.rect
      if (!design || !actual) continue
      placed.push({ nodeId: block.nodeId, name: block.name, design: { x: design.x - designPageRoot.x, y: design.y - designPageRoot.y, width: design.width, height: design.height }, actual: { x: actual.x - (actualPageRoot?.x ?? 0), y: actual.y - (actualPageRoot?.y ?? 0), width: actual.width, height: actual.height } })
    }
    const outcome = compareLayout(placed, { tolerance, rootMeasured: !!actualPageRoot, rootId: manifest.root.nodeId, absolute: absolutePage })
    for (const item of outcome.differences) {
      // 有区块的设计宽度只能取自浏览器渲染（没有稿面显式宽度，也没有预览图）时，它右边区块的横向位置受字体影响，只提示。
      if (item.field === 'page-x' && item.level === 'fail' && !widthsReliable) { item.level = 'hint'; item.weight = 0; item.actual += '（部分区块的设计宽度取自浏览器渲染，受字体影响，只作提示）' }
      const report = blocks.find(block => block.nodeId === item.block)
      if (report) { if (item.level === 'fail') report.failures += 1; else report.hints += 1 }
      differences.push(item)
    }
    layout = { compared: outcome.compared, rootMeasured: !!actualPageRoot, offset: outcome.offset }
  }
  // 整页图片对比：页面整页截图裁到页面根，对设计稿整页参考图逐像素比；差异按各区块在稿面整页里的盒子归到区块。
  let pageCompare: PageCompare | undefined
  const fallbackShot = reference ? undefined : measured.pageShot?.reference
  if ((reference || fallbackShot) && measured.pageShot) {
    try {
      const bytes = reference ? await readBinary(await inside(root, reference)) : fallbackShot!
      if (reference && manifest.visualPlan && createHash('sha256').update(bytes).digest('hex') !== manifest.visualPlan.referenceHash) throw new Error('整页原图在预读后发生变化，请重新读取设计稿')
      const design = decodePng(bytes)
      let actual = decodePng(measured.pageShot.image)
      const rect = measured.pageShot.root ?? measured.page?.root?.rect
      if (rect) {
        const x = Math.max(0, Math.round(rect.x)), y = Math.max(0, Math.round(rect.y))
        actual = cropImage(actual, x, y, Math.max(1, Math.min(Math.round(rect.width), actual.width - x)), Math.max(1, Math.min(Math.round(rect.height), actual.height - y)))
      } else warnings.push('页面上没有 data-design="' + manifest.root.nodeId + '" 的根元素，整页图片对比按整张页面截图比，页面顶部多出的内容会被算成差异')
      const diff = diffImages(actual, design)
      const designHeight = Math.round(design.height * actual.width / design.width)
      // 区块在稿面整页里的盒子：优先取骨架页量出的位置，其次规格表里的整页盒子，最后才用页面上实测的位置。
      const factor = actual.width / width
      const boxes: { nodeId: string; name: string; box: Rect }[] = []
      for (const block of candidates) {
        const skeleton = designPage?.[block.nodeId]?.rect, own = block.spec?.[0]?.pageBox, live = measured.blocks.find(item => item.nodeId === block.nodeId)?.nodes[block.nodeId]?.rect
        const box = skeleton && designPageRoot ? { x: skeleton.x - designPageRoot.x, y: skeleton.y - designPageRoot.y, width: skeleton.width, height: skeleton.height }
          : own ? { x: own[0], y: own[1], width: own[2], height: own[3] } : live ? { x: live.x - (rect?.x ?? 0), y: live.y - (rect?.y ?? 0), width: live.width, height: live.height } : undefined
        if (box && box.width > 0 && box.height > 0) boxes.push({ nodeId: block.nodeId, name: block.alias ?? block.name, box })
      }
      const attributed = attributeDiff(diff.mask, diff.width, diff.height, boxes, factor)
      for (const item of attributed) { const report = blocks.find(block => block.nodeId === item.nodeId); if (report && item.total) report.page = { similarity: Math.round((1 - item.ratio) * 1000) / 1000, mismatched: item.mismatched, total: item.total } }
      // 按不一致的比例排：盒子里大半都不对的区块（缺元素、用错图）排前面；通栏背景这类大盒子只是被别的内容连带，比例低，排后面。
      // 两边图片缩到同一尺寸后，取每个区域里不一致像素的平均色：相差很大说明是大面积底色不同，比「有多少像素不同」更能指出该改什么。
      const sameSize = diff.scaled ? scaleImage(design, actual.width, designHeight) : design
      const regions = attributed.filter(item => item.total >= 400 && item.ratio >= 0.15).sort((a, b) => b.ratio - a.ratio || b.total - a.total).slice(0, 12).map(item => ({ nodeId: item.nodeId, name: item.name, ratio: item.ratio, x: round1(item.box.x), y: round1(item.box.y), width: round1(item.box.width), height: round1(item.box.height), ...(item.ratio >= 0.25 ? regionColors(diff.mask, diff.width, diff.height, item.box, factor, sameSize, actual) : {}) }))
      pageCompare = { similarity: diff.similarity, width: diff.width, designHeight, actualHeight: actual.height, scaled: diff.scaled, reference: reference ? 'canvas' : 'skeleton', regions }
      // 并排对照图：三栏都缩到不超过 400 宽，整页长图也只有几兆。
      const panel = Math.min(400, diff.width), shrink = (image: Image) => scaleImage(image, panel, Math.max(1, Math.round(image.height * panel / image.width)))
      const marked = new Uint8Array(diff.diff.data)
      if (reference && rect && manifest.root.screenshot?.scale === 1 && Math.round(width) === design.width && Math.round(manifest.root.height ?? design.height) === design.height
        && Math.round(rect.width) === design.width && Math.round(rect.height) === design.height && rect.x >= 0 && rect.y >= 0) {
        pageCompare.exact = exactPixels(actual, design, marked)
      }
      if (!pageCompare.exact) for (let i = 0; i < diff.mask.length; i += 1) if (diff.mask[i]) { marked[i * 4] = 230; marked[i * 4 + 1] = 40; marked[i * 4 + 2] = 40; marked[i * 4 + 3] = 255 }
      const reference2 = diff.scaled ? scaleImage(design, actual.width, designHeight) : design
      const sidePath = COMPARE_DIR + '/page-side.png', diffPath = COMPARE_DIR + '/page-diff.png'
      await writeFile(join(root, sidePath), encodePng(sideBySide(shrink(cropImage(reference2, 0, 0, diff.width, diff.height)), shrink(cropImage(actual, 0, 0, diff.width, diff.height)), shrink({ width: diff.width, height: diff.height, data: marked }))))
      await writeFile(join(root, diffPath), encodePng({ width: diff.width, height: diff.height, data: marked }))
      pageCompare.sideImage = sidePath; pageCompare.diffImage = diffPath
      // 看图验收用的对照图：差异最集中的几个区域，各裁成「左设计稿、右页面」一张图，原尺寸不缩。
      // 只在有画布原图时做——兜底参考页的字体与特效本来就和画布不一样，拿去给视觉模型看只会得到一堆不存在的问题。
      if (reference && !input.only) {
        const tiles: VisualTile[] = [], pad = 8, taken: Rect[] = []
        const rects = pickVisualRegions(regions).map(region => ({ region, left: Math.max(0, Math.floor(region.x * factor) - pad), top: Math.max(0, Math.floor(region.y * factor) - pad), right: Math.min(diff.width, Math.ceil((region.x + region.width) * factor) + pad), bottom: Math.min(diff.height, Math.ceil((region.y + region.height) * factor) + pad) })).filter(item => item.right - item.left >= 24 && item.bottom - item.top >= 24)
        // 整页横段：先粗算一遍，有够格的就给它留一个名额，区块最多占其余的。
        const bandRows = Math.min(diff.height, VISUAL_BAND_ROWS, VISUAL_TILE_MAX_HEIGHT)
        const reserve = hotBands(diff.mask, diff.width, diff.height, bandRows, 1, rects.map(item => ({ x: item.left, y: item.top, width: item.right - item.left, height: item.bottom - item.top }))).length
        for (const { region, left, top, right, bottom } of rects.slice(0, VISUAL_MAX_TILES - reserve)) {
          const rows = Math.min(bottom - top, VISUAL_TILE_MAX_HEIGHT), from = top + densestRows(diff.mask, diff.width, left, top, right - left, bottom - top, rows)
          const image = COMPARE_DIR + '/visual-' + region.nodeId.replace(/[^A-Za-z0-9]+/g, '-') + '.png'
          await writeFile(join(root, image), encodePng(pairImage(cropImage(reference2, left, from, right - left, rows), cropImage(actual, left, from, right - left, rows))))
          tiles.push({ nodeId: region.nodeId, name: region.name, image, ratio: region.ratio })
          taken.push({ x: left, y: top, width: right - left, height: bottom - top })
        }
        // 整页里不一致像素最密的横段（已选区块之外）：大区块里只错一处的地方靠它被看到。名字带上这一段里占地最大的区块，便于回到代码。
        for (const [order, band] of hotBands(diff.mask, diff.width, diff.height, bandRows, VISUAL_MAX_TILES - tiles.length, taken).entries()) {
          const share = (box: Rect) => Math.max(0, Math.min(diff.width, (box.x + box.width) * factor) - Math.max(0, box.x * factor)) * Math.max(0, Math.min(band.y + band.rows, (box.y + box.height) * factor) - Math.max(band.y, box.y * factor))
          const owner = boxes.map(item => ({ item, area: share(item.box) })).filter(entry => entry.area > 0).sort((a, b) => b.area - a.area)[0]?.item
          const image = COMPARE_DIR + '/visual-band-' + (order + 1) + '.png'
          await writeFile(join(root, image), encodePng(pairImage(cropImage(reference2, 0, band.y, diff.width, band.rows), cropImage(actual, 0, band.y, diff.width, band.rows))))
          tiles.push({ nodeId: owner?.nodeId ?? 'page', name: '页面第 ' + Math.round(band.y / factor) + '–' + Math.round((band.y + band.rows) / factor) + 'px 这一段' + (owner ? '（' + owner.name + ' 一带）' : ''), image, ratio: band.ratio, band: true })
        }
        if (tiles.length) pageCompare.visualTiles = tiles
      }
      if (Math.abs(designHeight - actual.height) > Math.max(tolerance, designHeight * 0.005)) warnings.push('页面根高 ' + actual.height + 'px，设计稿高 ' + designHeight + 'px：整页图片对比只比了重叠的 ' + diff.height + 'px')
      // 兜底参考页不是画布的原图：只出对比图和提示，不把像素差异算成失败。
      if (!reference) warnings.push('画布的设计稿整页截图没有拿到（' + (manifest.root.screenshot?.note ?? '原因未记录') + '）：这次的并排对比图 ' + sidePath + ' 左侧是工作室按设计数据渲染的参考页，字体与特效和画布不完全一样，相似度 ' + diff.similarity + ' 只供参考。需求里写「重新读取」可以重新截一次设计稿')
      for (const region of regions.filter(item => reference && item.ratio >= 0.25)) { const report = blocks.find(block => block.nodeId === region.nodeId); if (report && region.width * region.height >= 4000 &&(region.designColor || region.ratio >= 0.5)) report.failures += 1 }
      for (const region of regions.filter(item => reference && item.ratio >= 0.25)) differences.push({ block: region.nodeId, node: region.nodeId, name: region.name, field: 'page-pixel', expected: '与设计稿整页参考图一致', actual: '这个区块所在的区域有 ' + Math.round(region.ratio * 100) + '% 的像素与设计稿不同（看 ' + sidePath + '）：' + (region.designColor ? '稿面这片主要是 ' + region.designColor + '，页面上是 ' + region.actualColor + '——大面积底色不同：缺了底色或底图，或有别的图层盖在它上面（设计树里 children 靠后的画在上面，页面里元素的先后顺序与嵌套要与它一致）' : '多半是缺元素、用错图、位置或尺寸不对'), level: region.width * region.height >= 4000 &&(region.designColor || region.ratio >= 0.5) ? 'fail' : 'hint', weight: region.width * region.height < 4000 ? 0 : region.designColor ? 505 : region.ratio >= 0.5 ? 495 : 0 })
      // 骨架基线：预读自检时截下的骨架画面，对着同一张参考图、按同样的区块盒子再算一遍。
      // 页面是从骨架改出来的——骨架对得上而页面对不上的区块，问题不在设计数据也不在骨架，是改写（或并进旧页面）时改坏的，
      // 这时逐条修差异不如把骨架里那一段整段搬回来。
      const baselinePath = reference ? manifest.layoutPlan?.selfCheck?.image : undefined
      if (baselinePath) {
        try {
          const drawn = decodePng(await readBinary(await inside(root, baselinePath)))
          const base = diffImages(drawn, design), before = new Map(attributeDiff(base.mask, base.width, base.height, boxes, drawn.width / width).map(item => [item.nodeId, item] as const))
          const sized = drawn.width === actual.width ? drawn : scaleImage(drawn, actual.width, Math.max(1, Math.round(drawn.height * actual.width / drawn.width)))
          const lineOf = (id: string) => { const at = skeletonText.indexOf('data-design="' + id + '"'); return at < 0 ? '' : ':' + skeletonText.slice(0, at).split('\n').length }
          const worse = attributed.map(item => ({ item, was: before.get(item.nodeId) }))
            .filter(({ item, was }) => !!was && was.total >= 400 && item.total >= 400 && item.box.width * item.box.height >= 4000 && item.ratio >= BASELINE_MIN && item.ratio - was.ratio >= BASELINE_DROP)
            .sort((a, b) => (b.item.ratio - b.was!.ratio) * b.item.total - (a.item.ratio - a.was!.ratio) * a.item.total).slice(0, 8)
          const regressed: NonNullable<PageCompare['baseline']>['regressed'] = []
          for (const { item, was } of worse) {
            const left = Math.max(0, Math.floor(item.box.x * factor)), top = Math.max(0, Math.floor(item.box.y * factor))
            const wide = Math.min(Math.ceil(item.box.width * factor), diff.width - left), tall = Math.min(Math.ceil(item.box.height * factor), diff.height - top, sized.height - top, 1600)
            let image: string | undefined
            if (wide >= 24 && tall >= 24) {
              image = COMPARE_DIR + '/baseline-' + item.nodeId.replace(/[^A-Za-z0-9]+/g, '-') + '.png'
              await writeFile(join(root, image), encodePng(sideBySide(cropImage(reference2, left, top, wide, tall), cropImage(sized, left, top, wide, tall), cropImage(actual, left, top, wide, tall))))
            }
            regressed.push({ nodeId: item.nodeId, name: item.name, skeleton: was!.ratio, page: item.ratio, ...(image ? { image } : {}) })
            differences.push({ block: item.nodeId, node: item.nodeId, name: item.name, field: 'skeleton-regress', expected: '不比页面骨架差：工作室写的骨架在这个区块上和设计稿只有 ' + Math.round(was!.ratio * 100) + '% 的像素不同', actual: '页面上这个区块有 ' + Math.round(item.ratio * 100) + '% 不同——是改写时改坏的，不是设计数据的问题' + (image ? '（对照图 ' + image + '：左设计稿、中骨架、右页面）' : '') + '。改法：不要在现在的写法上一点点调，把页面骨架 ' + manifest.layoutPlan!.skeleton + lineOf(item.nodeId) + ' 里 data-design="' + item.nodeId + '" 这一整段原样搬回来替换页面上现在的这一段（结构、类名、图片地址都照骨架），旧的那段整段删掉，需要的业务绑定再在它上面加', level: 'fail', weight: 506 })
            const report = blocks.find(block => block.nodeId === item.nodeId)
            if (report) report.failures += 1
          }
          pageCompare.baseline = { similarity: base.similarity, regressed }
        } catch (error) { /* 骨架截图读不了就不做这一项，其余照常 */ }
      }
    } catch (error) { warnings.push('整页图片对比没有完成：' + (error instanceof Error ? error.message : String(error)).slice(0, 200)) }
  } else if (reference || referenceHtml) warnings.push('整页图片对比没有做：测量函数没有返回整页截图' + (referenceHtml && !reference ? '或兜底参考页的截图' : ''))
  else if (!input.only) warnings.push('这次出不了并排对比图：画布的设计稿整页截图没有拿到（' + (manifest.root.screenshot?.note ?? '原因未记录') + '），也没有页面骨架可以兜底。请在需求里写「重新读取」重新读一次设计稿')
  // 只有对着画布原图算出来的相似度才参与轮次记录、回退与放行。
  const pageScore = pageCompare?.reference === 'canvas' ? pageCompare : undefined
  if (manifest.visualPlan && !input.only) {
    const exact = pageScore?.exact
    if (!exact) issues.push('像素验收缺少等尺寸原图或完整页面根截图，请核对截图倍率、画板和页面根宽高。')
    else if (exact.mismatched) {
      const message = '原尺寸逐像素核对仍有 ' + exact.mismatched + ' / ' + exact.total + ' 像素不同，差异范围 ' + JSON.stringify(exact.bounds)
      if (input.userEdits?.size) warnings.push(message)
      else issues.push(message)
    }
  }
  // 小屏复测：各节点相对页面根的位置与尺寸应按宽度比例缩小；页面根没缩或出现横向滚动直接算问题。
  let narrowSummary: CompareResult['summary']['narrow']
  if (narrowWidth && measured.narrow) {
    const baseNodes = new Map<string, MeasuredNode>(), specs = new Map<string, { block: string; spec: NodeSpec }>()
    for (const block of candidates) {
      const result = measured.blocks.find(item => item.nodeId === block.nodeId)
      for (const [id, node] of Object.entries(result?.nodes ?? {})) if (!baseNodes.has(id)) baseNodes.set(id, node)
      for (const spec of block.spec ?? []) if (!specs.has(spec.id)) specs.set(spec.id, { block: block.nodeId, spec })
    }
    if (measured.page?.root) baseNodes.set(manifest.root.nodeId, measured.page.root)
    const baseRoot = baseNodes.get(manifest.root.nodeId)?.rect, narrowRoot = measured.narrow.nodes[manifest.root.nodeId]?.rect
    if (baseRoot && narrowRoot && Math.abs(narrowRoot.width - baseRoot.width) <= 1 && baseRoot.width > narrowWidth + 1) issues.push(narrowWidth + ' 宽的视口下页面根元素仍是 ' + px(narrowRoot.width) + '：页面没有随屏幕缩放。本次基础单位是 rpx——检查 rpx 的转换配置是否生效（样式里的 rpx 到了浏览器还是 rpx 就会被整条丢弃），以及根元素是否写了固定像素宽度')
    if ((measured.narrow.documentWidth ?? 0) > narrowWidth + tolerance) issues.push(narrowWidth + ' 宽的视口下页面内容宽 ' + px(measured.narrow.documentWidth!) + '，出现横向滚动：有元素没有随屏幕缩小或偏出了页面根，给页面根加 overflow-hidden 之前先找到它')
    const outcome = compareNarrow(baseNodes, measured.narrow.nodes, { baseWidth: width, narrowWidth, rootId: manifest.root.nodeId, specs })
    for (const item of outcome.differences) {
      const report = blocks.find(block => block.nodeId === item.block)
      if (report) { if (item.level === 'fail') report.failures += 1; else report.hints += 1 }
      differences.push(item)
    }
    narrowSummary = { width: narrowWidth, compared: outcome.compared, failures: outcome.failures }
  } else if (narrowWidth) warnings.push('小屏复测没有结果（测量函数不支持或复测失败），页面是否随屏幕等比缩放没有核对')
  // 每条需要修复的差异带上它在实现文件里的位置：修复是照着清单逐条定点修改，不用再满项目找这个节点写在哪。
  try {
    const located = new Map<string, string>()
    for (const file of await implementationFiles(root, [manifest.root.nodeId, ...candidates.map(block => block.nodeId)])) {
      const lines = (await readFile(join(root, file), 'utf8')).split('\n')
      for (const [number, line] of lines.entries()) for (const match of line.matchAll(/data-design=["']([^"']+)["']/g)) if (!located.has(match[1]!)) located.set(match[1]!, file + ':' + (number + 1))
    }
    for (const item of differences) { const where = located.get(item.node); if (where && item.level === 'fail') item.where = where }
  } catch (error) { /* 定位不到不影响比对 */ }
  // 按用户批注调整过的节点：它和设计稿不一样是用户要的，差异只作提示，并写明是哪条批注——免得修复者把它改回稿面的样子。
  let annotated = 0
  if (input.userEdits?.size) {
    for (const item of differences) {
      const edit = input.userEdits.get(item.node)
      if (!edit || item.level !== 'fail' || (BLOCKING_FIELDS as readonly string[]).includes(item.field)) continue
      item.level = 'hint'; item.weight = 0; item.reason = 'annotation'
      item.actual += '（这个节点按用户批注 ' + edit + ' 调整过：与设计稿不同是用户要求的，不要改回去）'
      const report = blocks.find(block => block.nodeId === item.block)
      if (report) { report.failures = Math.max(0, report.failures - 1); report.hints += 1 }
      annotated += 1
    }
  }
  // 轮次记录：只有整页比对才记。与之前各轮比，找出被删掉的内容与被改坏的区块，并存下这一轮的实现文件。
  let history: CompareResult['history'], regressionNote = ''
  if (!input.only) {
    try {
      const tracked = await trackRound(root, {
        design: manifest.generatedAt ?? manifest.root.nodeId, pageSimilarity: pageScore?.similarity, failures: differences.filter(item => item.level === 'fail').length,
        blocks: Object.fromEntries(blocks.filter(block => block.page).map(block => [block.nodeId, block.page!.similarity])), blockNames: Object.fromEntries(candidates.map(block => [block.nodeId, block.alias ?? block.name])),
        measured: [...measuredIds], expected: expectedNodes, ids: [manifest.root.nodeId, ...candidates.map(block => block.nodeId)],
      })
      history = { round: tracked.round, ...(tracked.best ? { best: tracked.best } : {}), snapshots: ROUNDS_DIR }
      // 区块里有按用户批注调整过的节点：相似度下降可能正是那些调整带来的，只作提示，不要求恢复成旧写法。
      const editedBlocks = new Set([...(input.userEdits?.keys() ?? [])].map(id => expectedNodes.get(id)?.block ?? id))
      let failedRegressions = 0
      for (const item of tracked.regressions) {
        const edited = item.kind === 'regressed' && editedBlocks.has(item.block)
        differences.push({ block: item.block, node: item.node, ...(item.name ? { name: item.name } : {}), field: item.kind, expected: item.expected, actual: item.actual + (edited ? '（这个区块里有按用户批注调整过的节点，相似度下降可能来自那些调整：先确认是不是，不要直接恢复成旧写法）' : ''), level: edited ? 'hint' : 'fail', ...(edited ? { reason: 'annotation' as const } : {}), weight: edited ? 0 : REGRESSION_WEIGHT + (item.kind === 'removed' ? 10 : 0), ...(item.nodes ? { count: item.nodes.length, nodes: item.nodes } : {}) })
        const report = blocks.find(block => block.nodeId === item.block)
        if (report) { if (edited) report.hints += 1; else report.failures += 1 }
        if (!edited) failedRegressions += 1
      }
      // 按批注调整过的页面，整页相似度略降不算退步。
      const worse = !input.userEdits?.size && tracked.best && pageScore && pageScore.similarity < tracked.best.pageSimilarity - 0.01
      // 明显退步：不指望修复者自己改回去——工作室直接把实现文件恢复到最好的那一轮（这一轮的文件已经存成快照，随时可以对照）。
      // 页面按用户批注调整过时不恢复：相似度下降可能正是用户要的改动，恢复成旧版本等于把用户的要求撤掉。
      if (tracked.best && pageScore && pageScore.similarity < tracked.best.pageSimilarity - RESTORE_DROP && !input.userEdits?.size) {
        const files = await restoreRound(root, manifest.generatedAt ?? manifest.root.nodeId, tracked.best.round)
        if (files.length) history.restored = { round: tracked.best.round, files }
      }
      if (history.restored) regressionNote = '这一轮的修改让页面明显变差：整页相似度 ' + pageCompare!.similarity + '，第 ' + history.restored.round + ' 轮是 ' + tracked.best!.pageSimilarity + '。工作室已经把实现文件（' + history.restored.files.slice(0, 6).join('、') + (history.restored.files.length > 6 ? ' 等' : '') + '）恢复成第 ' + history.restored.round + ' 轮的版本，这一轮的版本存在 ' + ROUNDS_DIR + '/' + tracked.round + '/ 供对照。下面的差异清单是恢复之前那一版的，不要照它改：先重新调用 design_review(stage=compare) 拿到恢复后的差异清单，再做定点修改——一次只改几处，改完就比，不要整段重写。'
      else if (failedRegressions || worse) regressionNote = '这一轮的修改有退步：' + (worse ? '整页相似度 ' + pageCompare!.similarity + '，低于第 ' + tracked.best!.round + ' 轮的 ' + tracked.best!.pageSimilarity + '；' : '') + (tracked.regressions.length ? tracked.regressions.filter(item => item.kind === 'removed').length + ' 处以前还原出来的内容被删掉、' + tracked.regressions.filter(item => item.kind === 'regressed').length + ' 个区块被改坏（差异清单最前面的 removed / regressed）。' : '') + '先把它们恢复：各轮的实现文件快照在 ' + ROUNDS_DIR + '/<轮次>/，对照快照改回去；之后的修复只动差异清单点名的元素，不要整段重写组件文件。'
    } catch (error) { warnings.push('轮次记录没有写成：' + (error instanceof Error ? error.message : String(error)).slice(0, 160)) }
  }
  differences.sort((a, b) => (a.level === b.level ? b.weight - a.weight : a.level === 'fail' ? -1 : 1))
  const measuredBlocks = blocks.filter(block => block.status === 'ok')
  const similarities = measuredBlocks.map(block => block.pixel?.similarity).filter((value): value is number => value !== undefined)
  const summary: CompareResult['summary'] = {
    blocks: blocks.length, measuredBlocks: measuredBlocks.length, specNodes: blocks.reduce((sum, block) => sum + block.specNodes, 0), measured: blocks.reduce((sum, block) => sum + block.measured, 0),
    failures: differences.filter(item => item.level === 'fail').length, hints: differences.filter(item => item.level === 'hint').length,
    fontHints: differences.filter(item => item.reason === 'font').length, overflowHints: differences.filter(item => item.reason === 'overflow').length,
    similarity: similarities.length ? Math.round(similarities.reduce((sum, value) => sum + value, 0) / similarities.length * 1000) / 1000 : undefined,
    layoutFailures: differences.filter(item => item.level === 'fail' && (item.field === 'page-x' || item.field === 'page-y')).length,
    ...(narrowSummary ? { narrow: narrowSummary } : {}),
    ...(pageScore ? { pageSimilarity: pageScore.similarity } : {}),
    blocking: BLOCKING_FIELDS.map(field => ({ field, count: differences.filter(item => item.level === 'fail' && item.field === field).length })).filter(item => item.count > 0),
  }
  const lowSimilarity = pageScore && pageScore.similarity < FIDELITY_THRESHOLD && !input.userEdits?.size
  const ready = !lowSimilarity && issues.length === 0 && summary.failures === 0 && measuredBlocks.length === blocks.length
  const agentAction = ready ? 'verify' as const : 'repair' as const
  const next = ready && pageScore?.exact?.mismatched === 0 ? '原尺寸逐像素比对通过，请继续检查交互。' : ready ? '几何与样式比对全部在容差内。像素相似度只反映趋势（字体渲染差异会计入），请对照 ' + COMPARE_DIR + '/ 下的差异图确认；再调用 design_review(stage=verify) 登记证据。'
    : '第 ' + round + ' 轮比对还有差异。由你自行修复，不要把差异清单退给用户，也不要先写「剩余差异」。结合 page.regions 和对比图定位问题。现在就按差异清单从上往下逐条定点修改（每条的 where 是它在实现文件里的位置），改完立即再次调用 design_review(stage=compare)，不要停下来等用户确认。'
    + '处理顺序，先因后果：page-x / page-y（区块在整页里的位置）与带 count 的合并项（一批子节点一致偏移，改 node 指向的父容器）排在最前，改完它们后面许多单节点差异会一起消失；缺少 data-design 的区块根先补属性。相似度偏低的区块看 blocks[].pixel.hotspots 定位。'
  // 用户一眼能看到的缺陷排在最前面说：它们不能靠写进「剩余差异」放行，没清完时三轮之后还可以继续查。
  const blockingNote = !ready && (summary.blocking?.length || issues.length) ? '有不能靠说明放行的问题（' + [...(summary.blocking ?? []).map(item => item.field + ' ' + item.count + ' 条'), ...(issues.length ? ['issues ' + issues.length + ' 条'] : [])].join('、') + '）：文字被隐藏或裁掉、图片被拉伸、整图上又叠了一遍文字、小屏下没有缩放、元素找不到都是用户一眼能看到的缺陷，必须修复后重新 compare。' : ''
  const fallen = pageCompare?.baseline && pageScore && (pageCompare.baseline.regressed.length || pageScore.similarity < pageCompare.baseline.similarity - 0.03) ? pageCompare.baseline : undefined
  const baselineNote = fallen ? '工作室写的页面骨架对着同一张设计稿的相似度是 ' + fallen.similarity + '，页面现在是 ' + pageScore!.similarity + '：页面比它的起点还差，差异是改写时带进来的。' + (fallen.regressed.length ? '差得最多的是 ' + fallen.regressed.slice(0, 5).map(item => item.name + '（' + item.nodeId + '，骨架 ' + Math.round(item.skeleton * 100) + '% → 页面 ' + Math.round(item.page * 100) + '%）').join('、') + '：先按差异清单里 skeleton-regress 的条目，把这些区块从页面骨架里整段搬回来，再看其余差异。' : '先对照页面骨架找出改动过的结构，照骨架改回去，再看其余差异。') : ''
  const pageNote = pageCompare ? (pageCompare.reference === 'skeleton' ? '并排对比图（左侧是工作室按设计数据渲染的参考页，画布截图没拿到）' : '整页图片对比相似度 ' + pageCompare.similarity + (pageCompare.regions.length ? '，不一致最集中的区块：' + pageCompare.regions.slice(0, 5).map(region => region.name + '（' + region.nodeId + '，' + Math.round(region.ratio * 100) + '%）').join('、') : '') + '；并排对比图') + ' ' + pageCompare.sideImage + '——交付时把这张图给用户。' : ''
  const editNote = input.userEdits?.size ? '这张页面有 ' + input.userEdits.size + ' 个节点按用户批注调整过（' + [...input.userEdits.values()].slice(0, 4).join('、') + (input.userEdits.size > 4 ? ' 等' : '') + '）：' + (annotated ? '这些节点上的 ' + annotated + ' 条差异已降为提示；' : '') + '它们以及被它们带着移动的相邻内容与设计稿不同是用户要求的，不要改回去，工作室也不会因此把文件恢复成之前的版本。' : ''
  const full = { stage: 'compare' as const, agentAction, ready, generatedAt: new Date().toISOString(), round, url, width, thresholdPx: tolerance, issues, warnings, blocks, differences, summary, layout, ...(pageCompare ? { page: pageCompare } : {}), ...(history ? { history } : {}) }
  await writeJsonAtomic(root, COMPARE_REPORT_PATH, full)
  return { stage: 'compare', agentAction, ready, round, url, width, thresholdPx: tolerance, issues, warnings, blocks, differences: differences.slice(0, MAX_DIFFERENCES), summary, layout, ...(pageCompare ? { page: pageCompare } : {}), ...(history ? { history } : {}), report: COMPARE_REPORT_PATH, next: regressionNote + editNote + baselineNote + blockingNote + pageNote + next }
}

/** 预览图的像素宽度（MasterGo 按节点实际尺寸渲染，1 倍导出时即设计宽度）；读不到返回 undefined。 */
async function previewWidth(root: string, block: BlockRecord): Promise<number | undefined> {
  return (await previewSize(root, block))?.width
}

/** 预览图的像素尺寸；读不到返回 undefined。 */
async function previewSize(root: string, block: BlockRecord): Promise<{ width: number; height: number } | undefined> {
  if (!block.screenshot?.path) return undefined
  try { return imageSize(await readFile(await inside(root, block.screenshot.path)), block.screenshot.path) }
  catch (error) { return undefined }
}

/**
 * 区块在设计稿里的尺寸，按可信度取：稿面显式写的宽高 → MasterGo 预览图的像素尺寸 → 导出 HTML 在浏览器里渲染出的尺寸。
 * 预览图四周比渲染结果各多出同样的一圈（阴影外扩）时用渲染结果。
 * @returns widthReliable 为 false 表示宽度只能取自浏览器渲染（受本机字体影响）。
 */
export function designSize(explicit: { width?: number; height?: number }, preview: { width: number; height: number } | undefined, rendered: { width: number; height: number } | undefined): { width?: number; height?: number; widthReliable: boolean } {
  const outset = preview && rendered ? { x: preview.width - rendered.width, y: preview.height - rendered.height } : undefined
  // 两边各外扩同样的量（2–128px）：预览图带了阴影或外发光，节点盒以渲染结果为准。
  const shadowed = !!outset && outset.x >= 2 && outset.y >= 2 && outset.x <= 128 && outset.y <= 128 && Math.abs(outset.x - outset.y) <= 4
  const measured = shadowed ? rendered : preview ?? rendered
  return { width: explicit.width ?? measured?.width, height: explicit.height ?? measured?.height, widthReliable: explicit.width !== undefined || !!preview || !rendered }
}

/** 区块截图与预览图的像素比对；预览图缺失或格式不支持时只记录原因。 */
async function pixelCompare(root: string, block: BlockRecord, result: BlockMeasurement, report: BlockReport): Promise<void> {
  if (!result.screenshot) { report.pixelIssue = '没有区块截图'; return }
  const slug = basename(block.dir)
  const actualImage = COMPARE_DIR + '/' + slug + '-actual.png'
  await writeFile(join(root, actualImage), result.screenshot)
  if (!block.screenshot?.path) { report.pixelIssue = '预读没有拿到该区块的预览图（' + (block.screenshot?.status ?? 'missing') + '）'; return }
  let preview: Buffer
  try { preview = await readFile(await inside(root, block.screenshot.path)) }
  catch (error) { report.pixelIssue = '预览图不可读取：' + (error instanceof Error ? error.message : String(error)); return }
  try {
    const actual = decodePng(result.screenshot), design = decodePng(preview)
      // 预览图四周比截图各多出同样的一圈（阴影 / 外发光的外扩）时，按节点盒居中裁掉再比，避免缩放失真。
    const cropped = cropMargin(design, actual)
    const diff = diffImages(actual, cropped ?? design)
    const diffImage = COMPARE_DIR + '/' + slug + '-diff.png'
    await writeFile(join(root, diffImage), encodePng(diff.diff))
    report.pixel = { similarity: diff.similarity, mismatched: diff.mismatched, total: diff.total, width: diff.width, height: diff.height, designWidth: design.width, designHeight: design.height, scaled: diff.scaled, ...(cropped ? { cropped: true } : {}), diffImage, actualImage }
    // 差异成片的区域 → 落在其中的节点：不能看图的模型也知道该去改哪里；稿面有而页面上没找到的节点单独列出。
    const rootRect = result.nodes[block.nodeId]?.rect
    if (diff.mismatched > 0 && rootRect) {
      const names = new Map((block.spec ?? []).map(spec => [spec.id, spec.name ?? spec.text ?? ''] as const))
      const label = (id: string) => id + (names.get(id) ? ' ' + names.get(id)!.slice(0, 24) : '')
      const actualRects = new Map(Object.entries(result.nodes).filter(([id]) => id !== block.nodeId).map(([id, node]) => [id, { x: node.rect.x - rootRect.x, y: node.rect.y - rootRect.y, width: node.rect.width, height: node.rect.height }] as const))
      const designRootRect = result.design?.[block.nodeId]?.rect
      const designRects = new Map(designRootRect ? Object.entries(result.design ?? {}).filter(([id]) => id !== block.nodeId && !result.nodes[id]).map(([id, node]) => [id, { x: node.rect.x - designRootRect.x, y: node.rect.y - designRootRect.y, width: node.rect.width, height: node.rect.height }] as const) : [])
      const hotspots = diffRegions(diff.mask, diff.width, diff.height).map((region): Hotspot => {
        const designOnly = nodesIn(region, designRects).map(label)
        return { x: region.x, y: region.y, width: region.width, height: region.height, share: Math.round(region.mismatched / diff.mismatched * 100) / 100, nodes: nodesIn(region, actualRects).map(label), ...(designOnly.length ? { designOnly } : {}) }
      })
      if (hotspots.length) report.pixel.hotspots = hotspots
    }
    // 相似度偏低的区块另存并排对照图，给人或支持图片的模型逐块复核。
    if (diff.similarity < 0.9) {
      const sideImage = COMPARE_DIR + '/' + slug + '-side.png'
      await writeFile(join(root, sideImage), encodePng(sideBySide(cropped ?? design, actual, diff.diff)))
      report.pixel.sideImage = sideImage
    }
  } catch (error) { report.pixelIssue = '像素比对失败：' + (error instanceof Error ? error.message : String(error)) }
}

/** 读取预读清单并要求规格表存在。 */
export async function readManifestForCompare(root: string): Promise<Manifest> {
  const content = await readOptional(root, MANIFEST_PATH, 8_000_000)
  if (content === null) throw new Error('没有预读清单 ' + MANIFEST_PATH + '，请先通过 design_workspace 读取设计稿')
  const manifest = JSON.parse(content) as Manifest
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.blocks)) throw new Error('预读清单无效')
  return manifest
}
