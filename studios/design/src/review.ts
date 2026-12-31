/** 固定还原流程的只读检查；任务计划先登记，代码与素材随后逐项核对。 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { inside, object, readOptional, text } from './project.ts'
import { imageSize, MANIFEST_PATH, type Manifest } from './reader.ts'
import { INTERACTION_SPEC_PATH, interactionTemplateIssues, isPending, loadInteractions, type InteractionSpec } from './interactions.ts'
import { boundDesignIds, mappingIssues, propIssues, templateUsages, unregisteredHits } from './installed.ts'
import { FIDELITY_THRESHOLD, applyVisualAudit, readManifestForCompare, resolvePreviewUrl, runCompare, type CompareResult, type Measurer } from './compare.ts'
import type { VisualAudit, VisualTile } from './visualAudit.ts'
import { INTERACTION_REPORT_PATH, runInteractions, type DriverFactory, type InteractResult } from './interact.ts'
import { type ComponentRule, type MappingResult } from './componentMap.ts'
import { loadComponentMap } from './componentMapStore.ts'
import { resolveMapping } from './knowledgeMapping.ts'
import type { Knowledge } from './knowledge.ts'
import { UNSEALED_MANIFEST } from './manifestSeal.ts'
import type { ComponentLibrary } from './library.ts'
import { unitIssues, type UnitPlan } from './unit.ts'
import { userEdits } from './annotations.ts'

/** 需求里「允许自定义 <节点名>」声明的节点：只有这些节点可以把映射命中的实例登记为 custom。 */
export function customAllowances(request: string): string[] {
  return [...request.matchAll(/允许自定义\s*[:：]?\s*([^\s，,。；;、]+)/g)].map(match => match[1]!.trim()).filter(Boolean)
}

/** 节点的交互语义；用于检查通用按钮不能代替完整业务组件。 */
export const reviewPatterns = ['button', 'search', 'menu', 'select', 'carousel', 'tabs', 'dialog', 'drawer', 'popover', 'pagination', 'table', 'tree', 'date-picker', 'form', 'coupon', 'fab', 'badge', 'image', 'layout', 'custom'] as const
type Pattern = typeof reviewPatterns[number]
interface Requirement { node: string; component: string; file: string; /** native 只在不使用组件库的任务里出现：原生标签或本次新写的组件。 */ source: 'project' | 'reborn' | 'custom' | 'native'; pattern?: Pattern; evidence?: string; /** 用户明确允许自定义的节点。 */ allowed?: boolean }
interface Interaction { node: string; action: string; expected: string }
interface Asset { node: string; exported: string; used: string; digest: string }
interface Plan { root: string; requirements: Requirement[]; assets: Asset[]; interactions: Interaction[] }

/** 连续两轮无进展需要三次测量。 */
export const MAX_COMPARE_ROUNDS = 3
/** 整页比对的总上限：只要还在进步可以一直比到这一轮。 */
export const MAX_COMPARE_TOTAL = 12
interface Progress { failures: number; similarity?: number; pixels?: number }
/** 整页图片相似度低于它，自动比对的结论就是「未还原」。 */
export { FIDELITY_THRESHOLD }

/** check 之后自动比对的摘要：页面与设计稿实测比出来的结论，随 check 的结果一起返回。 */
export type Fidelity =
  | { status: 'skipped'; agentAction: 'retry'; reason: string; next: string }
  | {
    status: 'compared'
    /** restored = 没有需要修复的差异且整页相似度达标；not-restored = 还有差异，不能当作已还原交付。 */
    verdict: 'restored' | 'not-restored'
    exact?: import('./compare.ts').PageCompare['exact']
    agentAction: 'repair' | 'verify'
    url: string
    /** 整页图片相似度；没有整页参考图（如 Magic 方式下账号没有图层渲染）时没有此字段，结论只来自逐节点实测。 */
    pageSimilarity?: number
    failures: number
    /** 不能靠说明放行的失败（缺字、文字被裁、图片被拉伸、节点找不到），按字段计数。 */
    blocking: { field: string; count: number }[]
    /** 差异最集中的区块（整页图片对比里不一致的比例）。 */
    regions: { nodeId: string; name: string; ratio: number; /** 大面积底色不同时：设计稿与页面在这片区域的平均色。 */ designColor?: string; actualColor?: string }[]
    /** 权重最高的几条差异，足够判断先改哪里；完整清单在 report。 */
    top: { node: string; name?: string; field: string; expected: string; actual: string }[]
    sideImage?: string
    report: string
    next: string
  }

/** 把一次整页比对压成 check 结果里带得动的摘要。 */
export function summarizeFidelity(result: CompareResult): Fidelity {
  const failures = result.summary.failures + (result.summary.layoutFailures ?? 0), blocking = result.summary.blocking ?? []
  // 对比图左侧是兜底参考页时，相似度不是对着画布原图算的，不当作结论。
  const pageSimilarity = result.page?.reference === 'skeleton' ? undefined : result.page?.similarity
  const exact = result.page?.reference === 'canvas' ? result.page.exact : undefined
  const restored = result.ready && exact?.mismatched === 0 && failures === 0 && blocking.length === 0 && result.issues.length === 0 && (pageSimilarity === undefined || pageSimilarity >= FIDELITY_THRESHOLD)
  const clip = (value: string) => value.length > 160 ? value.slice(0, 160) + '…' : value
  return {
    status: 'compared', exact, agentAction: restored ? 'verify' : 'repair', verdict: restored ? 'restored' : 'not-restored', url: result.url,
    ...(pageSimilarity === undefined ? {} : { pageSimilarity }), failures, blocking,
    regions: (result.page?.reference === 'skeleton' ? [] : result.page?.regions ?? []).slice(0, 6).map(region => ({ nodeId: region.nodeId, name: region.name, ratio: region.ratio, ...(region.designColor ? { designColor: region.designColor, actualColor: region.actualColor } : {}) })),
    top: result.differences.filter(item => item.level === 'fail').slice(0, 12).map(item => ({ node: item.node, ...(item.name ? { name: item.name } : {}), field: item.field, expected: clip(item.expected), actual: clip(item.actual) })),
    ...(result.page?.sideImage ? { sideImage: result.page.sideImage } : {}), report: result.report,
    next: restored
      ? '工作室已自动把页面与设计稿比过一次，没有需要修复的差异。' + (result.page?.sideImage ? '交付时把并排对比图 ' + result.page.sideImage + ' 给用户。' : '')
      : '工作室已自动把页面与设计稿比过一次：还有 ' + failures + ' 处差异' + (pageSimilarity === undefined ? '' : '，整页相似度 ' + pageSimilarity.toFixed(3)) + '，本次还原不能按「已完成」交付。按 top 与 regions 从上往下改（完整清单在 ' + result.report + '），改完一个区块就调用 design_review(stage=compare, blocks=[区块节点ID]) 复核；自行修复并重跑整页比对，不要把修复交给用户'
        + (pageSimilarity === undefined ? '。这次没有画布的设计稿整页截图，结论只来自逐节点实测，报告里要写明' + (result.page?.sideImage ? '；并排对比图 ' + result.page.sideImage + ' 的左侧是工作室按设计数据渲染的参考页' : '') : '')
        + (result.page?.sideImage ? '。交付时把并排对比图 ' + result.page.sideImage + ' 给用户' : ''),
  }
}
const screenshotName = /(?:^|[/\\])(?:screenshots?|截图|screen-capture)(?:[/\\.]|$)/i
const ignoredDirectories = /(?:^|[/\\])(?:node_modules|\.git|dist|\.nuxt|\.output)(?:[/\\]|$)/
const interactive = new Set<Pattern>(['button', 'search', 'menu', 'select', 'carousel', 'tabs', 'dialog', 'drawer', 'popover', 'pagination', 'tree', 'date-picker', 'form', 'fab'])
const patternComponents: Partial<Record<Pattern, readonly string[]>> = {
  button: ['reborn-button'], search: ['reborn-search-box', 'halo-search'], menu: ['reborn-dropdown'], select: ['reborn-select', 'reborn-dropdown-select', 'reborn-tree-select'],
  carousel: ['reborn-carousel', 'apple-card-carousel'], tabs: ['reborn-tabs', 'reborn-tabbar', 'morphing-tabs'], dialog: ['reborn-dialog'], drawer: ['reborn-drawer'],
  popover: ['reborn-popover'], pagination: ['reborn-pagination'], table: ['reborn-table'], tree: ['reborn-tree', 'reborn-tree-select'],
  'date-picker': ['reborn-date-picker', 'reborn-date-picker-panel'], form: ['reborn-form'], coupon: ['reborn-coupon'], fab: ['reborn-fab'],
  badge: ['reborn-badge', 'reborn-chip'], image: ['reborn-image', 'reborn-avatar'],
}

function inferredPattern(name: string): Pattern | undefined {
  if (/按钮|button/i.test(name) && !/按钮组|浮动操作|悬浮操作/i.test(name)) return 'button'
  if (/日期选择|date.?picker/i.test(name)) return 'date-picker'
  const rules: [RegExp, Pattern][] = [[/搜索框|搜索区|search.?box/i, 'search'], [/下拉菜单|dropdown.?menu/i, 'menu'], [/下拉选择|选择器|select/i, 'select'], [/轮播|carousel/i, 'carousel'], [/标签页|选项卡|tabs/i, 'tabs'], [/对话框|弹窗|dialog/i, 'dialog'], [/抽屉|drawer/i, 'drawer'], [/气泡|popover/i, 'popover'], [/分页|pagination/i, 'pagination'], [/数据表格|data.?table/i, 'table'], [/树形|tree/i, 'tree'], [/日期选择|date.?picker/i, 'date-picker'], [/表单|form/i, 'form'], [/优惠券|卡券|coupon/i, 'coupon'], [/浮动操作|悬浮操作|悬浮按钮|fab/i, 'fab']]
  return rules.find(([expression]) => expression.test(name))?.[1]
}

function inferredComponent(component: string): Pattern | undefined {
  return (Object.entries(patternComponents) as [Pattern, readonly string[]][]).find(([, components]) => components.includes(component))?.[0]
}

function nodeNames(manifest: Manifest | null, node: string): string {
  const refersTo = (id: string) => new RegExp('(?:^|[^A-Za-z0-9:_-])' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^A-Za-z0-9:_-])').test(node)
  return [node, ...(manifest?.blocks.flatMap(block => [block, ...(block.spec ?? [])]).filter(item => refersTo('nodeId' in item ? item.nodeId : item.id)).map(item => item.name ?? '') ?? [])].join(' ')
}

/**
 * 必须登记使用的导出素材。两类可以不登记：被完全遮住的图层的素材（稿面上看不到，不用实现），
 * 以及已经用节点整图整体实现的节点里的碎片素材（登记了那张整图即可）。
 * 以前这两类也被要求逐个登记，结果是为了过登记把遮住的旧图做成隐藏层、有整图不敢用。
 * @param registered 本次计划登记的导出素材路径。
 */
export function manifestAssets(manifest: Manifest | null, registered: readonly string[] = []): string[] {
  const exempt = new Set<string>()
  for (const anomaly of manifest?.anomalies ?? []) if (anomaly.kind === 'occluded') for (const path of anomaly.covers ?? []) exempt.add(path)
  for (const whole of manifest?.wholeImages ?? []) if (whole.image && registered.includes(whole.image)) for (const path of whole.covers ?? []) exempt.add(path)
  return [...new Set(manifest?.blocks.filter(block => block.status === 'ok').flatMap(block => block.assets.filter(asset => ['icon', 'image', 'shape'].includes(asset.kind)).map(asset => asset.path)) ?? [])].filter(path => !exempt.has(path))
}

/**
 * 登记里的组件标识常被写成一句说明（「開啟10次按钮（原生 button）」「ChristmasHero 标题与日期」）：
 * 开头是合法的组件名、或说明里点了某个原生标签时取它，认不出返回 undefined。
 */
export function salvageComponent(value: string, identifier: RegExp): string | undefined {
  const lead = value.match(/^[A-Za-z][A-Za-z0-9-]*/)?.[0]
  if (lead && identifier.test(lead)) return lead
  const tag = value.match(/\b(button|img|input|select|textarea|form|section|header|footer|nav|main|article|aside|span|div|ul|ol|li|dialog|table)\b/i)?.[1]?.toLowerCase()
  return tag && identifier.test(tag) ? tag : undefined
}

/**
 * 页面根（带设计稿根节点标记的元素）写死了高度：整页就成了一块定高画布，区块只能靠 top 值钉在上面。
 * min-height 不算；数值写在 class（h-[…]）或行内样式里都认。
 */
export function rootHeightIssues(file: string, source: string, rootId: string): string[] {
  const escaped = rootId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tag = source.match(new RegExp('<[A-Za-z][^<>]*\\bdata-design="' + escaped + '"[^<>]*>'))?.[0]
  if (!tag) return []
  const fixed = /(?:^|[\s"'])h-\[[^\]]+\]/.test(tag.replace(/\bmin-h-\[[^\]]+\]|\bmax-h-\[[^\]]+\]/g, '')) || /style="[^"]*(?:^|[;\s"])height\s*:/.test(tag)
  return fixed ? [file + '：页面根（data-design="' + rootId + '"）写死了高度。页面根是文档流：去掉固定高度，让各区块自上而下依次排列、由内容撑开，区块之间的距离写成间距，不要用「距页面顶部多少」的 top 值把区块钉在一块定高画布上（见【布局方式】）'] : []
}

/** 字节是不是合法的 UTF-8。 */
export function validUtf8(bytes: Uint8Array): boolean {
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return true } catch (error) { return false }
}

/**
 * 项目里已经存在的「整树转写」页面：模板里带着大量导出结构的 data-node-id，而且其中有这次设计稿的节点。
 * 在这种文件上打补丁过不了静态检查；任务开始时就告诉模型，按区块重写。只看常见源码目录，文件数与大小都有上限。
 * @param nodeIds 这次设计稿的节点 ID（根与各区块）。
 */
export async function transpiledPages(root: string, nodeIds: readonly string[]): Promise<{ file: string; nodes: number }[]> {
  const found: { file: string; nodes: number }[] = []
  let budget = 800
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || budget <= 0) return
    let entries
    try { entries = await readdir(join(root, dir), { withFileTypes: true }) } catch (error) { return }
    for (const entry of entries) {
      if (budget <= 0) return
      const path = dir + '/' + entry.name
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      if (entry.isDirectory()) { await visit(path, depth + 1); continue }
      if (!entry.isFile() || !entry.name.endsWith('.vue')) continue
      budget -= 1
      try {
        if ((await stat(join(root, path))).size > 2_000_000) continue
        const text = await readFile(join(root, path), 'utf8')
        const nodes = (text.match(/\sdata-node-id=["']/g) ?? []).length
        if (nodes > TRANSPILED_RULES && nodeIds.some(id => text.includes('data-node-id="' + id + '"'))) found.push({ file: path, nodes })
      } catch (error) { /* 读不了的文件不管 */ }
    }
  }
  for (const dir of ['app', 'src', 'pages', 'components', 'layouts']) await visit(dir, 0)
  return found
}

/** 按节点 ID 批量写出的样式规则数：超过这个数就是把导出 HTML 整树转写成了页面。 */
const TRANSPILED_RULES = 20

/** 不算容器的标签：图片、图形与表单控件写定高是正常的。 */
const MEDIA_TAGS = new Set(['img', 'svg', 'path', 'g', 'use', 'image', 'video', 'source', 'picture', 'canvas', 'iframe', 'input', 'textarea', 'select', 'br', 'hr', 'i', 'circle', 'rect', 'line', 'polygon', 'ellipse', 'defs', 'stop', 'lineargradient', 'radialgradient', 'clippath', 'mask', 'nuxtimg', 'nuxt-img', 'image'])

/** 没有结束标签的元素。 */
const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'source', 'meta', 'link', 'area', 'base', 'col', 'embed', 'track', 'wbr', 'use', 'path', 'circle', 'rect', 'line', 'polygon', 'ellipse', 'stop'])

/**
 * 统计模板里的定位写法：绝对定位并写了 left / top 数值的元素；写死高度、里面又有文档流子元素的容器
 *（高度本可以由这些子元素撑开）。只装背景的叶子盒子、子元素全是绝对定位的叠层、图片图形写定高都不算。
 * 类名（Tailwind 任意值）与行内样式两种写法都认；样式块与脚本不算。
 */
export function positioningCensus(source: string): { elements: number; pinned: number; containers: number; fixedHeight: number; minHeight: number } {
  const template = source.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/g, '')
  let elements = 0, pinned = 0, containers = 0, fixedHeight = 0, minHeight = 0
  const stack: { tag: string; fixed: boolean; min: boolean; flow: boolean }[] = []
  const settle = (frame: { fixed: boolean; min: boolean; flow: boolean }) => {
    if (!frame.flow) return
    containers += 1
    if (frame.fixed) fixedHeight += 1
    if (frame.min) minHeight += 1
  }
  for (const match of template.matchAll(/<(\/?)([A-Za-z][\w.-]*)((?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?)(\/?)>/g)) {
    const tag = match[2]!.toLowerCase(), attrs = match[3] ?? ''
    if (tag === 'template' || tag === 'slot') continue
    if (match[1]) {
      // 结束标签：弹到同名的那一层，中间没闭合的一并结算
      const at = stack.map(frame => frame.tag).lastIndexOf(tag)
      if (at >= 0) while (stack.length > at) settle(stack.pop()!)
      continue
    }
    elements += 1
    const absolute = /(?:^|[\s"'`])!?(?:absolute|fixed)(?=[\s"'`])/.test(attrs) || /position\s*:\s*(?:absolute|fixed)/.test(attrs)
    if (absolute && (/(?:^|[\s"'`])-?(?:left|top)-\[-?\d/.test(attrs) || /(?:^|[;\s"'])(?:left|top)\s*:\s*-?\d/.test(attrs))) pinned += 1
    // 父容器里有一个不脱离文档流的子元素，它的高度就本可以由内容撑开
    if (!absolute && stack.length) stack[stack.length - 1]!.flow = true
    if (match[4] === '/' || VOID_TAGS.has(tag)) continue
    const cleaned = attrs.replace(/\b(?:min|max)-h-\[[^\]]+\]/g, '')
    const fixed = !MEDIA_TAGS.has(tag) && (/(?:^|[\s"'`])h-\[\d+(?:\.\d+)?(?:px|rpx)?\]/.test(cleaned) || /(?:^|[;\s"'])height\s*:\s*\d+(?:\.\d+)?(?:px|rpx)/.test(cleaned))
    stack.push({ tag, fixed, min: /\bmin-h-\[/.test(attrs) || /min-height\s*:/.test(attrs), flow: false })
  }
  while (stack.length) settle(stack.pop()!)
  return { elements, pinned, containers, fixedHeight, minHeight }
}

/**
 * 布局写法检查：大部分元素按 left / top 钉在定高的盒子里，就是照导出的绝对定位抄出来的——
 * 文字一变长就重叠、换个宽度就错位，也不是能维护的代码。
 * 有页面骨架时和骨架比：骨架是按设计数据排的，稿面本来就定高的盒子它也写定高，超出骨架很多才算问题。
 * 没有骨架时只按定位占比判断（六份真实稿的骨架最多 34%，照导出抄的页面 43%）；定高占比在真实稿之间差得太多（27%–69%），
 * 不单独作判断，只在定位超标时一起点出来。
 * 按这次还原写的所有文件合计：拆成十几个小组件也逃不过去；点名时列出最多的几个文件。
 * @param files 文件路径 → 源码。
 * @param skeleton 工作室生成的页面骨架（路径与源码）：有就和它比、并指向它；没有就说明该怎么按文档流写。
 */
export function positioningIssues(files: ReadonlyMap<string, string>, skeleton?: { path: string; source?: string }): string[] {
  const rows = [...files].map(([file, source]) => ({ file, ...positioningCensus(source) }))
  const sum = (key: 'elements' | 'pinned' | 'containers' | 'fixedHeight' | 'minHeight') => rows.reduce((total, row) => total + row[key], 0)
  const worst = (key: 'pinned' | 'fixedHeight') => rows.filter(row => row[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 4).map(row => row.file + '（' + row[key] + ' 处）').join('、')
  const issues: string[] = []
  const start = skeleton ? '改用工作室生成的页面骨架 ' + skeleton.path + ' 作起点（排布、间距、尺寸策略已经写好），' : '这次没有页面骨架：'
  const elements = sum('elements'), pinned = sum('pinned'), containers = sum('containers'), fixed = sum('fixedHeight'), min = sum('minHeight')
  const base = skeleton?.source ? positioningCensus(skeleton.source) : undefined
  const ratio = (part: number, whole: number) => whole ? part / whole : 0
  // 定位：没有骨架按 35%；有骨架时超出骨架 10 个百分点、且多出 20 处以上
  const tooPinned = base ? ratio(pinned, elements) > ratio(base.pinned, base.elements) + 0.1 && pinned - base.pinned >= 20 : pinned >= 40 && ratio(pinned, elements) > 0.35
  const heights = '（' + containers + ' 个装着文档流内容的容器里 ' + fixed + ' 个写死了高度，只有 ' + min + ' 个写最小高度，最多的是 ' + worst('fixedHeight') + '）'
  if (tooPinned) issues.push('布局写法：' + elements + ' 个元素里有 ' + pinned + ' 个写了绝对定位加 left / top 数值' + (base ? '（骨架里是 ' + base.elements + ' 个里 ' + base.pinned + ' 个）' : '') + '，整页是照导出的坐标钉出来的（最多的是 ' + worst('pinned') + '）。' + start + '页面与各区块按文档流写——纵向 flex 依次排开，区块之间写间距，一排同款项用 flex / grid 加 gap，高度由内容、内边距和间距撑开' + (fixed ? heights : '') + '；只有压在别的内容上面的装饰件、角标、贴边的悬浮件才用绝对定位')
  // 定高：只在有骨架时和骨架比——超出骨架 15 个百分点、且多出 15 处以上
  if (base && ratio(fixed, containers) > ratio(base.fixedHeight, base.containers) + 0.15 && fixed - base.fixedHeight >= 15) issues.push('布局写法：' + containers + ' 个装着文档流内容的容器里有 ' + fixed + ' 个写死了高度（骨架里是 ' + base.containers + ' 个里 ' + base.fixedHeight + ' 个），只有 ' + min + ' 个写最小高度（最多的是 ' + worst('fixedHeight') + '）。骨架只在稿面本来就定高的盒子上写高度：照骨架去掉多出来的固定高度，让内容、内边距和间距撑开，确实需要保底的写最小高度')
  return issues
}

/**
 * 找出写了这次设计稿节点（data-design）的源码文件：没有登记计划时，静态检查照它们查。
 * 只看常见源码目录，文件数与大小都有上限。
 * @param nodeIds 这次设计稿的节点 ID（根与各区块）。
 */
export async function designedFiles(root: string, nodeIds: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  let budget = 800
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6 || budget <= 0 || found.size >= 40) return
    let entries
    try { entries = await readdir(join(root, dir), { withFileTypes: true }) } catch (error) { return }
    for (const entry of entries) {
      if (budget <= 0) return
      const path = dir ? dir + '/' + entry.name : entry.name
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      if (entry.isDirectory()) { await visit(path, depth + 1); continue }
      if (!entry.isFile() || !/\.(?:vue|tsx|jsx|html)$/.test(entry.name)) continue
      budget -= 1
      try {
        if ((await stat(join(root, path))).size > 2_000_000) continue
        const text = await readFile(join(root, path), 'utf8')
        if (nodeIds.some(id => text.includes('data-design="' + id + '"'))) found.set(path, text)
      } catch (error) { /* 读不了的文件不管 */ }
    }
  }
  for (const dir of ['app', 'src', 'pages', 'components', 'layouts']) await visit(dir, 0)
  return found
}

/**
 * 实现文件对照数据异常的检查：整树转写、把没有坐标的节点藏起来、对已裁切位图再旋转或拉伸。
 * @param flattened 已裁切位图在页面里的引用路径。
 * @param unpositioned 导出里没有坐标的节点 ID。
 */
export function anomalyIssues(file: string, source: string, flattened: readonly string[], unpositioned: readonly string[]): string[] {
  const issues: string[] = []
  const code = source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '')
  const styled = [...code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].flatMap(match => [...match[1]!.matchAll(/\[data-(?:node-id|design)(?:[~|^$*]?=)[^\]]*\]\s*(?:,|\{)/g)]).length
  // 导出结构特有的 data-node-id 属性出现在模板里：结构是从导出 HTML 原样搬过来的（工作室要的节点标记是 data-design）。
  const copied = (code.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').match(/\sdata-node-id=["']/g) ?? []).length
  // 另一种转写：把导出 HTML（root.html）的元素连同行内样式搬过来——导出结构特有的 data-name / data-type 还在，几乎每个元素一条 style，写死宽高与 left / top。
  const template = code.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '')
  const exported = (template.match(/\sdata-(?:name|type)=["']/g) ?? []).length, inline = (template.match(/\sstyle="[^"]*(?:position:\s*absolute|(?:^|;|\s)(?:left|top):)[^"]*"/g) ?? []).length
  if (exported > TRANSPILED_RULES || inline > TRANSPILED_RULES * 2) issues.push(file + '：模板里有 ' + exported + ' 个 data-name / data-type 属性、' + inline + ' 处写着定位的行内样式：这是把导出的 HTML（root.html 或区块导出）转写成了页面——每个元素写死宽高与 left / top，文字一变长就错位，也不是能维护的代码。删掉这种写法，改用工作室生成的页面骨架 docs/design/layout-skeleton.vue 作起点（排布、间距、尺寸策略已经写好），不要再写脚本去转写导出的 HTML')
  const rewrite = '。这个文件如果是以前转写出来的旧页面，不要在它上面打补丁，也不要用脚本批量改：按区块重新写组件（数值取规格表、设计树与数据异常清单），写完再替换它'
  if (styled > TRANSPILED_RULES) issues.push(file + '：样式里有 ' + styled + ' 条按节点 ID 写的规则（[data-node-id="…"] / [data-design="…"]）：这是把导出 HTML 整树转写成页面。导出结构没有蒙版、描边与实例位置，转写会把它的缺口原样带进页面；按区块写组件，数值取规格表与数据异常清单' + rewrite)
  else if (copied > TRANSPILED_RULES) issues.push(file + '：模板里有 ' + copied + ' 个 data-node-id 属性：这是把导出 HTML 的结构原样搬进了页面（工作室要的节点标记是 data-design，不是 data-node-id）。导出结构没有蒙版、描边与实例位置，照搬会把它的缺口原样带进页面' + rewrite)
  for (const [tag] of code.matchAll(/<[A-Za-z][^>]*\sdata-design="([^"]+)"[^>]*>/g)) {
    const id = /data-design="([^"]+)"/.exec(tag)![1]!
    if (/\shidden(?=[\s/>=])|v-show="false"|display:\s*none|class="[^"]*\bhidden\b/.test(tag) && unpositioned.includes(id)) issues.push(file + '：节点 ' + id + ' 被隐藏。它在稿面上是显示的，只是导出里没有坐标：按数据异常清单给出的位置摆放；清单没有给位置时保留可见并在实现清单登记待补，不得隐藏或删除')
  }
  for (const [, attrs] of code.matchAll(/<img\b([^>]*)>/g)) {
    const src = /\bsrc="([^"]*)"/.exec(attrs!)?.[1] ?? ''
    if (!flattened.includes(src)) continue
    if (/(?:^|[\s"'])-?rotate-|\brotate\(/.test(attrs!)) issues.push(file + '：' + src + ' 的导出文件已经是旋转并裁切后的结果，不能再加 rotate；按数据异常清单给出的盒子摆放')
    if (/\bobject-cover\b|object-fit:\s*cover/.test(attrs!)) issues.push(file + '：' + src + ' 的导出文件已经是裁切后的可见区，不要用 object-cover 铺到原始盒子上；宽高取文件自身的像素（规格表已改成这组值）')
  }
  return issues
}

function rows(value: unknown, name: string, max: number): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(name + '数量无效')
  return value.map(object)
}
function localPath(value: unknown): string {
  const path = text(value, 2048)
  if (!path || path.startsWith('/') || /^[A-Za-z]:|^\\|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path) || ignoredDirectories.test(path)) throw new Error('需要项目内的相对文件路径')
  return path
}
function requiredText(value: unknown, max = 256): string {
  const result = text(value, max).trim()
  if (!result) throw new Error('节点、动作与验收说明不能为空')
  return result
}
async function digest(root: string, path: string): Promise<string> {
  const file = await inside(root, path)
  const info = await stat(file)
  if (!info.isFile() || info.size === 0 || info.size > 32_000_000) throw new Error('素材文件为空或过大：' + path)
  return createHash('sha256').update(await readFile(file)).digest('hex')
}
function markup(source: string): string {
  // 注释和脚本里的组件名称不算模板使用；这里只检查 Vue 模板，不执行项目代码。
  const template = /<template(?:\s[^>]*)?>([\s\S]*)<\/template>/.exec(source)?.[1] ?? ''
  return template.replace(/<!--[\s\S]*?-->/g, '')
}
function uses(template: string, component: string): boolean {
  const pascal = component.split('-').map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
  return new RegExp('<(?:' + component + '|' + pascal + ')(?=[\\s/>])').test(template)
}

/** 清单来源核对：由 design_workspace 注入工作室的凭据记录；单元测试不注入时不核对。 */
export interface ManifestVerifier { verify(root: string, content: string): Promise<boolean> }

/** 工作室预读产物（可能不存在：Magic 读取或关闭预读时）；存在但不是工作室写出的清单直接拒绝。 */
async function readManifest(root: string, seals?: ManifestVerifier): Promise<Manifest | null> {
  const content = await readOptional(root, MANIFEST_PATH, 8_000_000)
  if (content === null) return null
  if (seals && !(await seals.verify(root, content))) throw new Error(UNSEALED_MANIFEST)
  const value = JSON.parse(content) as Manifest
  if (value.schemaVersion !== 1 || !Array.isArray(value.blocks) || value.blocks.some(block => !Array.isArray(block.assets))) throw new Error('预读清单无效，请重新读取设计稿后登记计划')
  return value
}

/**
 * 模板级检查，针对历次还原里反复出现的错误：
 * 导出图标被旋转、被画布裁切的图用 cover 放大、轮播插槽里的箭头点不到、轮播没有指示器配置。
 * @param clipped - 已登记且在 manifest 中标为裁切的素材在页面里的引用路径。
 */
export function templateIssues(file: string, template: string, clipped: string[], partial: string[] = [], library: ComponentLibrary = 'reborn'): { issues: string[]; warnings: string[] } {
  const issues: string[] = [], warnings: string[] = []
  for (const [, attrs] of template.matchAll(/<img\b([^>]*)>/g)) {
    const src = /\bsrc="([^"]*)"/.exec(attrs!)?.[1] ?? ''
    const exported = /asset\/icons\/|\/icons\/|\.svg(?:\?|$)/i.test(src)
    if (exported && /(?:^|[\s"'])-?rotate-|\brotate\(/.test(attrs!)) issues.push(file + '：导出图标 ' + src + ' 被旋转，请核对并使用该节点的原始切图方向')
    if (clipped.some(reference => src === reference) && /\bobject-cover\b/.test(attrs!)) issues.push(file + '：' + src + ' 只有画布可见的半幅，不能用 object-cover 放大；按稿面位置用 object-fit: none 与 object-position')
    else if (partial.some(reference => src === reference) && /\bobject-(?:cover|fill)\b|object-fit:\s*(?:cover|fill)/.test(attrs!)) issues.push(file + '：' + src + ' 的导出像素只有稿面盒子的一部分，不能用 object-cover / object-fill 拉伸；用预读补导出的全图（manifest 该素材的 fullImage），没有全图时按稿面位置用 object-fit: none')
  }
  // RebornImage 默认 mode="aspectFill"（object-fit: cover）：裁切图 / 缩略图同样不能被它放大，要显式写 center、left、right 等不缩放的取值。
  for (const [, attrs] of template.matchAll(/<(?:RebornImage|reborn-image)\b([^>]*)>/g)) {
    const src = /(?:^|\s)src="([^"]*)"/.exec(attrs!)?.[1] ?? ''
    const mode = /(?:^|\s)mode="([^"]*)"/.exec(attrs!)?.[1] ?? 'aspectFill'
    if (clipped.includes(src) && mode === 'aspectFill') issues.push(file + '：' + src + ' 只有画布可见的半幅，RebornImage 默认 aspectFill（cover）会放大它；按稿面位置写 mode="left" / "right" 等不缩放的取值')
    else if (partial.includes(src) && ['aspectFill', 'scaleToFill'].includes(mode)) issues.push(file + '：' + src + ' 的导出像素只有稿面盒子的一部分，RebornImage 的 ' + mode + ' 会把它拉伸；用预读补导出的全图（manifest 该素材的 fullImage），没有全图时写 mode="center" 并在清单「素材待补」说明')
  }
  for (const [, attrs] of template.matchAll(/<Icon\b([^>]*)>/g)) if (/lucide:/.test(attrs!) && /(?:^|[\s"'])-?rotate-/.test(attrs!)) warnings.push(file + '：图标库图标被旋转，请核对稿面箭头方向')
  for (const [, slot, inner] of template.matchAll(/<template\s+#(prev|next)(?:="[^"]*")?\s*>([\s\S]*?)<\/template>/g)) {
    if (/<(?:button|RebornButton|reborn-button)\b/.test(inner!) && !/pointer-events-auto/.test(inner!)) issues.push(file + '：轮播 #' + slot + ' 插槽里的按钮缺少 pointer-events-auto，箭头组默认不接收点击')
  }
  for (const [, attrs] of template.matchAll(/<(?:RebornCarousel|reborn-carousel)\b([^>]*)>/g)) if (!/\bpagination\b/.test(attrs!)) warnings.push(file + '：轮播未配置 pagination；稿面有指示器时需 :pagination="{ type: \'dot\', indicatorBackground: false }"')
  // 位图必须走 RebornImage、文字按钮不写死宽度是组件库模式的规则；不使用组件库时换成原生写法的检查。
  const more = library === 'none' ? plainTemplateIssues(file, template) : bitmapAndButtonIssues(file, template)
  return { issues: [...issues, ...more.issues], warnings: [...warnings, ...more.warnings] }
}

/** 绑定了点击的写法：@click、@click.stop、v-on:click；不含 @click.self（遮罩层点空白关闭）与 @click-outside 之类的自定义事件。 */
const clickBinding = /(?:^|\s)(?:@|v-on:)click(?!-)(?:\.(?!self\b)\w+)*\s*=/

/**
 * 不使用组件库时的模板检查：没有组件库兜底，语义与可达性要自己保证。
 * 可点击的 div / span 算问题（键盘与读屏点不到），其余只提醒。
 */
export function plainTemplateIssues(file: string, template: string): { issues: string[]; warnings: string[] } {
  const issues: string[] = [], warnings: string[] = []
  const seen = new Set<string>()
  const once = (list: string[], message: string) => { if (!seen.has(message)) { seen.add(message); list.push(message) } }
  for (const match of template.matchAll(/<(div|span|p|li|section|article|img|a|button)(?=[\s/>])/g)) {
    const tag = match[1]!, attrs = template.slice(match.index!, tagEnd(template, match.index!))
    const clickable = clickBinding.test(attrs)
    if (tag === 'img') { if (!/(?:^|\s)(?::|v-bind:)?alt\s*=/.test(attrs)) once(warnings, file + '：<img> 没有 alt；装饰图写 alt=""，内容图写出含义'); if (!clickable) continue }
    if (tag === 'button') { if (!/(?:^|\s)(?::|v-bind:)?type\s*=/.test(attrs)) once(warnings, file + '：<button> 没有 type；不是提交表单的按钮写 type="button"'); continue }
    if (tag === 'a') { if (clickable && !/(?:^|\s)(?::|v-bind:)?(?:href|to)\s*=/.test(attrs)) once(warnings, file + '：<a> 只有点击事件没有 href；触发动作用 <button type="button">，跳转才用链接'); continue }
    if (!clickable || /aria-hidden\s*=\s*"true"/.test(attrs)) continue
    if (/(?:^|\s)(?::|v-bind:)?role\s*=/.test(attrs) && /(?:^|\s)(?::|v-bind:)?tabindex\s*=/.test(attrs)) continue
    const message = file + '：<' + tag + '> 绑定了点击却不是可操作元素；触发动作改用 <button type="button">，跳转改用 <a>，确实要保留时补 role 与 tabindex 并处理键盘（Enter / 空格）'
    once(tag === 'div' || tag === 'span' ? issues : warnings, message)
  }
  const reborn = [...new Set([...template.matchAll(/<(Reborn[A-Z]\w*|reborn-[a-z-]+)(?=[\s/>])/g)].map(match => match[1]!))]
  if (reborn.length) warnings.push(file + '：本项目设为不使用组件库，模板里却有 ' + reborn.slice(0, 4).join('、') + '；确认它是项目里原有的用法，不要新引入')
  return { issues, warnings }
}

/** 位图扩展名：SVG 图标可以用 img，位图一律走 reborn-image。 */
const rasterSource = /\.(?:png|jpe?g|webp|gif|avif)(?:[?#"'`)]|$)/i
/** 写死宽度的类：w-[…]、min-w-[…]、size-[…]、w-数字（Tailwind 刻度）。 */
const fixedWidthClass = /(?:^|[\s"'`!])(?:min-)?w-(?:\[\d[^\]]*\]|\d+(?:\.\d+)?)(?=[\s"'`!]|$)|(?:^|[\s"'`!])size-(?:\[\d[^\]]*\]|\d+(?:\.\d+)?)(?=[\s"'`!]|$)/

/**
 * 历次还原里反复出现的两类问题：
 * 1. 位图用原生 img 或 CSS 背景图，没有用 reborn-image；RebornImage 不传宽高时按默认 120×120 渲染。
 * 2. 文字按钮写死宽度（w-[140px]）：稿面按钮是「内容 + 内边距」撑开的，定宽后换字体或改文案就会截断或留白。
 *    纯图标的圆形按钮（没有文字）本身就是定宽，不在此列。
 */
export function bitmapAndButtonIssues(file: string, template: string): { issues: string[]; warnings: string[] } {
  const issues: string[] = [], warnings: string[] = []
  for (const [, attrs] of template.matchAll(/<img\b([^>]*)>/g)) {
    const src = /(?:^|\s)src="([^"]*)"/.exec(attrs!)?.[1] ?? ''
    if (rasterSource.test(src)) issues.push(file + '：位图 ' + src + ' 用了原生 img，请改用 RebornImage（:width / :height 传稿面尺寸，mode="aspectFill" 对应 object-fit: cover）')
  }
  if (/background-image\s*:\s*url\(|\bbackgroundImage\b|\bbg-\[url\(/.test(template)) issues.push(file + '：用了 CSS 背景图显示图片；稿面的图片填充用 RebornImage，叠在图上的内容放进它的默认插槽（根节点已是 relative + overflow-hidden）')
  for (const usage of templateUsages(template)) {
    if (usage.component !== 'reborn-image') continue
    const raw = tagAttributes(template, usage.tag, usage.props)
    if (!/(?:^|\s)(?::|v-bind:)?width\s*=/.test(raw) || !/(?:^|\s)(?::|v-bind:)?height\s*=/.test(raw)) issues.push(file + '：RebornImage 没有同时传 width 与 height，组件会按默认 120×120 渲染；按稿面尺寸传入（占满父容器时传 "100%"）')
  }
  for (const match of template.matchAll(/<(RebornButton|reborn-button)(?=[\s/>])/g)) {
    const start = match.index!, open = tagEnd(template, start)
    const attrs = template.slice(start, open)
    const selfClosing = /\/\s*$/.test(attrs)
    const close = selfClosing ? open : template.indexOf('</' + match[1] + '>', open)
    const inner = selfClosing || close < 0 ? '' : template.slice(open + 1, close)
    const hasText = /(?:^|\s)(?::|v-bind:)?label\s*=/.test(attrs) || /\{\{|>[^<{}]*[A-Za-z\u4e00-\u9fff][^<]*</.test('>' + inner.replace(/<template\s+#(?:leading|trailing)[\s\S]*?<\/template>/g, '') + '<')
    if (hasText && fixedWidthClass.test(attrs)) issues.push(file + '：文字按钮写死了宽度（' + (fixedWidthClass.exec(attrs)?.[0].trim() ?? 'w-[…]') + '）；稿面按钮宽度由文字与左右内边距撑开，去掉宽度，用 ui.base 的 px-[…]（取规格表 padding）与高度还原')
  }
  return { issues, warnings }
}

/** 标签开头到属性区结束的 > 位置（引号内的 > 不算）。 */
function tagEnd(template: string, start: number): number {
  let i = start, quote = ''
  while (i < template.length) {
    const char = template[i]!
    if (quote) { if (char === quote) quote = '' }
    else if (char === '"' || char === "'") quote = char
    else if (char === '>') return i
    i += 1
  }
  return template.length
}

/** 取某个 Reborn 标签实例的原始属性文本（含绑定写法），按 props 找到对应的那一次出现。 */
function tagAttributes(template: string, tag: string, props: Record<string, string>): string {
  const marker = props.src ?? props.dataDesign ?? ''
  for (const match of template.matchAll(new RegExp('<' + tag + '(?=[\\s/>])', 'g'))) {
    const raw = template.slice(match.index!, tagEnd(template, match.index!))
    if (!marker || raw.includes(marker)) return raw
  }
  return ''
}

/** 检查结果不代替视觉验收；截图只登记存在性，不虚构像素相似度。 */
export interface ReviewResult {
  stage: 'plan' | 'check' | 'verify'
  ready: boolean
  issues: string[]
  /** 不阻塞流程但需要在报告中说明的提醒。 */
  warnings: string[]
  components: number
  assets: number
  visualStatus: 'pending-comparison' | 'evidence-recorded'
  verificationStatus: 'pending' | 'evidence-recorded'
  interactions: Interaction[]
  evidence?: { path: string; sha256: string }[]
  /** docs/design/interactions.yaml 存在时的规范概况：待补条目 ID；文件解析失败时只有 issue。 */
  specs?: { path: string; total: number; pending: string[]; issue?: string }
  /** verify 采用的宿主侧交互执行结果（本会话 design_review(stage=interact) 的报告）。 */
  executed?: { id: string; name: string; status: string; passed: boolean; actual: string; evidence: { before?: string; after?: string } }[]
  next: string
}

/** 预览地址解析与可达性：工具参数 → 清单 → 工作室设置 → 框架默认；不可达时由宿主用项目脚本启动。 */
export interface PreviewOptions { workspaceUrl?: string; fallbackUrl?: string; /** 工作室用构建产物起的预览（刚按最新源码构建过）：比对用它，页面路径取要比对的地址。 */ builtUrl?: string; startPreview?: () => Promise<string | undefined | { url?: string; /** 没起来时的原因（脚本输出的末尾）。 */ failure?: string }> }
export async function reachablePreview(root: string, override: unknown, options: PreviewOptions): Promise<string> {
  let url = resolvePreviewUrl({ override, checklist: await readOptional(root, 'docs/design/implementation-checklist.md'), workspaceUrl: options.workspaceUrl, fallback: options.fallbackUrl })
  const probe = async (target: string) => { try { const response = await fetch(target, { signal: AbortSignal.timeout(5000), redirect: 'manual' }); await response.body?.cancel(); return response.status < 500 } catch (error) { return false } }
  // 工作室自己用构建产物起着预览：它刚按最新源码构建过，模型另起的服务可能还是旧页面，优先用它。
  if (options.builtUrl) { try { const wanted = new URL(url), base = new URL(options.builtUrl); const own = wanted.pathname.length > 1 ? base.origin + wanted.pathname + wanted.search : options.builtUrl; if (await probe(own)) return own } catch (error) { /* 地址解析不了就按原来的走 */ } }
  let reachable = await probe(url)
  // 预览没起来时由工作室用项目脚本启动（宿主侧，不经模型沙箱），再按它报告的地址访问。
  let failure = ''
  if (!reachable && options.startPreview) {
    const started = await options.startPreview()
    const origin = typeof started === 'string' ? started : started?.url
    if (origin) {
      // 启动脚本报出的是站点根地址：保留原来要比对的页面路径，否则比的是首页而不是这次还原的页面。
      try { const wanted = new URL(url), base = new URL(origin); url = wanted.pathname.length > 1 ? base.origin + wanted.pathname + wanted.search : origin } catch (error) { url = origin }
      reachable = await probe(url)
    } else if (started && typeof started !== 'string') failure = started.failure ?? ''
  }
  if (!reachable) throw new Error('预览地址无法访问：' + url + '。' + (failure ? '工作室用项目脚本启动预览没有成功：' + failure.slice(-600) + '。Nuxt 项目工作室会自己构建并用产物起预览，这里是连构建后预览也没有起来：把上面的原因告诉用户，排除后重试；实在不行再手动构建并起服务（build 之后 node .output/server/index.mjs），把实际地址作为 url 传进来' : '请启动项目自己的 dev 脚本后再试'))
  return url
}

/** 读取交互规范；格式错误作为问题返回而不是抛出，让模型修文件。 */
async function readSpecs(root: string): Promise<{ specs: InteractionSpec[] | null; issue?: string }> {
  try { return { specs: await loadInteractions(root) } }
  catch (error) { return { specs: null, issue: '交互规范无法解析：' + (error instanceof Error ? error.message : String(error)) } }
}
function specsSummary(specs: InteractionSpec[] | null, issue?: string): Pick<ReviewResult, 'specs'> {
  if (!specs && !issue) return {}
  return { specs: { path: 'docs/design/interactions.yaml', total: specs?.length ?? 0, pending: (specs ?? []).filter(isPending).map(spec => spec.id), ...(issue ? { issue } : {}) } }
}

/** 按真实执行会话隔离计划，释放会话后不保留引用。 */
export class Reviews {
  private readonly plans = new WeakMap<object, Plan>()
  private readonly checked = new WeakSet<object>()
  /** 上一次没通过的静态检查留下的问题，门禁报错时带上。 */
  private readonly failedChecks = new WeakMap<object, string[]>()

  /** 后续阶段的门禁：静态检查没通过时说清差哪一步、上一次卡在哪。 */
  private requireChecked(owner: object, purpose: string): void {
    if (this.checked.has(owner)) return
    const failed = this.failedChecks.get(owner)
    throw new Error('请先在本会话通过 design_review(stage=check)，' + purpose + '。'
      + (!this.plans.get(owner) ? '现在连还原计划都还没有登记：按顺序调用 stage=plan、stage=check。'
        : failed?.length ? '上一次 check 没有通过，还有 ' + failed.length + ' 个问题，例如：' + failed.slice(0, 2).map(issue => issue.slice(0, 160)).join('；') + '。按 check 返回的问题改实现，再调用 check。'
          : '计划已登记，还没有调用过 check。')
      + '这一步由工作室在宿主侧用真实浏览器来做，不要自己启动浏览器、截图或写脚本去代替')
  }
  /** 每个 Agent 已运行的几何与像素审计轮数，停滞时切换为分区修复。 */
  private readonly rounds = new WeakMap<object, number>()
  /** 每一轮整页比对的结果摘要：用来判断修复是否还在进步。 */
  private readonly trails = new WeakMap<object, Progress[]>()
  /** 用户在需求里允许自定义的节点名，按 Agent 记录；plan 据此放行 custom。 */
  private readonly allowances = new WeakMap<object, string[]>()
  /** 本会话最近一次审计结果；verify 据此要求剩余差异已写进清单。 */
  private readonly compares = new WeakMap<object, CompareResult>()
  /** 本会话最近一次宿主侧交互执行结果；verify 直接采用它的结果与截图，不接受模型自报。 */
  private readonly interacts = new WeakMap<object, InteractResult>()

  /**
   * @param seals 清单来源核对；工作室运行时总是传入，审计不接受模型手写或改过的清单。
   * @param knowledge 取当前生效的 Reborn 知识库；工作室运行时传入，plan / check 据此得到与 design_workspace 相同的判定，
   *   并在 check 里执行知识库的模板用法规则。不传时只按映射表核对（单元测试与没有知识库的环境）。
   * @param library 取本次任务的组件库模式（design_workspace 决定并记在会话上，没有时回退到项目设置）；不传按使用 Reborn 处理。
   */
  constructor(private readonly seals?: ManifestVerifier, private readonly knowledge?: () => Promise<Knowledge | undefined>, private readonly library?: (owner: object, root: string) => Promise<ComponentLibrary | undefined> | ComponentLibrary | undefined, /** 取本次任务的基础单位（design_workspace 决定并记在会话上）；没有时不做单位核对。 */ private readonly unit?: (owner: object) => UnitPlan | undefined) {}

  /** 本次任务是否不使用组件库：是的话跳过映射表、知识库与 Reborn 用法的核对，换成原生写法的检查。 */
  private async plain(owner: object, root: string): Promise<boolean> { return (await this.library?.(owner, root)) === 'none' }

  /** 映射表 + 知识库的判定结果，与 design_workspace 交给模型的是同一份算法。 */
  private async mapping(root: string, manifest: Manifest | null): Promise<MappingResult | undefined> {
    if (!manifest) return undefined
    return resolveMapping((await loadComponentMap(root)).rules, manifest, await this.knowledge?.())
  }

  /** @param owner 新任务所属 Agent；旧任务的登记不得用于新稿件。 */
  reset(owner: object): void { this.plans.delete(owner); this.checked.delete(owner); this.failedChecks.delete(owner); this.rounds.delete(owner); this.trails.delete(owner); this.compares.delete(owner); this.interacts.delete(owner) }

  /** 记录用户本次需求里允许自定义的节点名（design_workspace 解析后传入）。 */
  allow(owner: object, names: string[]): void { this.allowances.set(owner, names) }

  /**
   * 登记从设计稿确认的组件和原始素材，不写目标项目。
   * @param owner 当前执行 Agent。
   * @param root 当前会话的真实目录。
   * @param input 已在工具参数处限定大小的 JSON。
   * @returns 缺素材时拒绝进入实现，保留错误供重试。
   */
  async plan(owner: object, root: string, input: Record<string, unknown>): Promise<ReviewResult> {
    this.reset(owner)
    const plain = await this.plain(owner, root)
    const manifest = await readManifest(root, this.seals)
    // 登记里写得不规范的地方：能认出来的直接采用并提醒，认不出的集中列出，不因为一项格式不对就整批拒绝（以前模型要一项项试，试两次就放弃登记）。
    const notes: string[] = [], rejected: string[] = []
    const requirements: Requirement[] = rows(input.requirements, '组件', 100).map((row, index) => {
      let component = text(row.component, 128)
      const file = localPath(row.file)
      const where = 'requirements 第 ' + (index + 1) + ' 项' + (typeof row.node === 'string' ? '（' + row.node.slice(0, 40) + '）' : '')
      const source = row.source ?? (plain ? 'native' : 'reborn')
      if (source !== 'reborn' && source !== 'project' && source !== 'custom' && source !== 'native') throw new Error('组件来源无效')
      if (plain && source === 'reborn') throw new Error('本次任务不使用组件库：source 填 native（原生标签或本次新写的组件）或 project（项目已有组件，evidence 填它的源码路径），不要登记 Reborn 组件；确实要用 Reborn 时在需求里写「使用 Reborn 组件库」后重新调用 design_workspace')
      if (!plain && source === 'native') throw new Error('source=native 只用于不使用组件库的任务；本次任务使用 Reborn 组件库，按 reborn / project / custom 登记')
      // 原生标签可以是单个小写单词（button、nav、ul），组件名仍是大驼峰或带连字符。
      const identifier = source === 'reborn' ? /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/ : source === 'native' ? /^(?:[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/ : /^(?:[A-Z][A-Za-z0-9]*|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)$/
      if (!file.endsWith('.vue')) throw new Error('组件标识无效，实施文件需要 Vue 文件：' + where + '的 file 是「' + file.slice(0, 120) + '」，要填使用这个组件的 .vue 文件')
      if (!identifier.test(component)) {
        const salvaged = salvageComponent(component, identifier) ?? (source === 'native' ? 'div' : undefined)
        if (salvaged) { notes.push(where + '的 component「' + component.slice(0, 60) + '」不是标签名或组件名，已按 ' + salvaged + ' 登记；下次只填标签名或组件名本身，说明文字写进 node'); component = salvaged }
        else rejected.push('组件标识无效：' + where + '的 component 是「' + component.slice(0, 60) + '」。这里只填标签名或组件名本身，不带选择器、括号说明和空格（'
          + (source === 'reborn' ? '如 reborn-button' : '如 PrizeCard 或 prize-card') + '）；说明文字写进 node')
      }
      const node = requiredText(row.node)
      let pattern = row.pattern === undefined ? inferredPattern(nodeNames(manifest, node)) ?? inferredComponent(component) : text(row.pattern, 64)
      // 不在取值范围里的语义（badge、custom 之类）不影响核对：忽略它并提醒。
      if (pattern !== undefined && !reviewPatterns.some(value => value === pattern)) { notes.push(where + '的 pattern「' + pattern.slice(0, 40) + '」不在可选值里，已忽略（可选：' + reviewPatterns.join('、') + '）'); pattern = undefined }
      return { node, component, file, source, pattern: pattern as Pattern | undefined, evidence: row.evidence === undefined ? undefined : requiredText(row.evidence, 2048) }
    })
    if (requirements.length === 0) throw new Error('请先从实际设计稿登记组件映射')
    const issues: string[] = [...rejected], assets: Asset[] = []
    const interactions = rows(input.interactions ?? [], '交互', 100).map(row => ({ node: requiredText(row.node), action: requiredText(row.action, 512), expected: requiredText(row.expected, 1024) }))
    // 映射表命中的节点不接受 custom / 原生替代：只有用户需求里「允许自定义 <节点>」的例外；project 组件源码必须含映射组件标签；伴随组件也要登记。
    // 不使用组件库时没有映射表与知识库判定，登记只说明每个节点落在哪个文件、用什么标签或项目组件实现。
    const resolved = plain ? undefined : await this.mapping(root, manifest)
    const hits = resolved?.matched ?? []
    const allowed = this.allowances.get(owner) ?? []
    const registered = requirements.map(item => item.component)
    const refersTo = (node: string, id: string) => new RegExp('(?:^|[^A-Za-z0-9:_/-])' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^A-Za-z0-9:_/-])').test(node)
    const exempt: string[] = []
    for (const item of requirements) {
      item.allowed = allowed.some(name => item.node.includes(name) || nodeNames(manifest, item.node).includes(name))
      // 只按节点 ID 把登记项与命中实例对应，不按自由文本猜（「搜索按钮」不等于搜索框）。
      const hit = hits.find(candidate => candidate.nodeIds.some(id => refersTo(item.node, id)))
      if (!hit) continue
      const rule: ComponentRule = hit.rule, required = [rule.component, ...(rule.with ?? [])]
      if (item.source === 'custom' && item.allowed) { exempt.push(...hit.nodeIds); continue }
      // 结构判定的规则名已含「结构判定：」，并附上依据，说明为什么名字不像组件的节点也必须用组件。
      const label = rule.origin === 'signal' ? '命中' + rule.pattern + (hit.evidence ? '（' + hit.evidence + '）' : '') : '命中映射「' + rule.pattern + '」'
      if (item.source === 'custom') issues.push(item.node + '：' + label + '，应使用 ' + required.join(' + ') + '，不接受 custom 或原生标签；只有用户在需求里写「允许自定义 ' + item.node + '」才可例外')
      else if (item.source === 'reborn' && !required.includes(item.component)) issues.push(item.node + '：' + label + '应使用 ' + rule.component + '，登记的是 ' + item.component)
      else if (item.source === 'project' && item.evidence) {
        const source = await readOptional(root, localPath(item.evidence)).catch(() => null)
        if (source !== null && !uses(markup(source), rule.component)) issues.push(item.node + '：项目组件 ' + item.evidence + ' 没有使用映射要求的 ' + rule.component + '，不能代替')
      }
      for (const companion of rule.with ?? []) if (!registered.includes(companion)) issues.push(item.node + '：命中映射「' + rule.pattern + '」还需登记伴随组件 ' + companion)
    }
    for (const item of requirements) {
      // 结构判定覆盖的节点以结构为准：名字叫「搜索框」但结构是下划线输入时，不再按名字推断它必须是搜索组件。
      const structural = hits.some(hit => hit.rule.origin === 'signal' && hit.nodeIds.some(id => refersTo(item.node, id)) && [hit.rule.component, ...(hit.rule.with ?? [])].includes(item.component))
      const inferred = structural ? undefined : inferredPattern(nodeNames(manifest, item.node)), pattern = inferred ?? item.pattern
      if (inferred && item.pattern && inferred !== item.pattern) issues.push(item.node + '：登记的 ' + item.pattern + ' 与设计节点语义 ' + inferred + ' 不符')
      if (!plain && pattern && pattern !== 'button' && /^(?:reborn-?button|button)$/i.test(item.component)) issues.push(item.node + '：不能用通用按钮代替完整的 ' + pattern + ' 组件')
      if (item.source === 'reborn' && patternComponents[pattern!] && !patternComponents[pattern!]!.includes(item.component)) issues.push(item.node + '：' + item.component + ' 不匹配 ' + pattern + '，请通过组件 MCP 核对专用组件')
      if (item.source === 'project') {
        if (!item.evidence) issues.push(item.node + '：项目组件需要提供已有源码的相对路径')
        // 本次新写的文件不能当「项目已有组件」的依据，否则原生控件禁令被自写组件绕过。
        else if (requirements.some(other => other.file === item.evidence)) issues.push(item.node + '：项目组件的源码依据 ' + item.evidence + ' 是本次登记的实现文件，不算项目已有组件；新写的组件按 reborn 登记，确需自定义时用 custom')
        else { const source = await readOptional(root, localPath(item.evidence)); if (!source?.trim()) issues.push(item.node + '：项目组件源码不存在或为空') }
      }
      if (!plain && item.source !== 'reborn' && !item.pattern) issues.push(item.node + '：项目或自定义组件需要登记对应的节点交互语义')
      if (!plain && item.source === 'custom' && (!item.evidence || item.evidence.length < 16)) issues.push(item.node + '：自定义组件需要说明现有组件缺失或不兼容的具体依据')
      if (pattern && interactive.has(pattern) && !interactions.some(interaction => interaction.node === item.node)) issues.push(item.node + '：请登记实际交互动作及预期结果')
    }
    for (const row of rows(input.assets ?? [], '素材', 200)) {
      const node = requiredText(row.node), exported = localPath(row.exported), used = localPath(row.used)
      // 工作室按节点导出的整图不是「从截图里裁的」：它是那个节点自己的渲染，可以登记为素材。
      if (screenshotName.test(exported) && !manifest?.wholeImages?.some(whole => whole.image === exported)) { issues.push(node + '：截图不能充当原始素材'); continue }
      try { assets.push({ node, exported, used, digest: await digest(root, exported) }) }
      catch (error) { issues.push(node + '：' + (error instanceof Error ? error.message : '无法读取导出素材')) }
    }
    // 预读清单里的区块若没有任何登记提到，提醒补齐映射（页脚、推广位等纯布局区块可在清单中说明）。
    const warnings: string[] = [...notes]
    if (manifest) {
      const mentioned = requirements.map(item => item.node).join('\n')
      for (const block of manifest.blocks) if (block.status === 'ok' && !mentioned.includes(block.nodeId) && !mentioned.includes(block.name)) warnings.push('预读区块未登记映射：' + block.name + '（' + block.nodeId + '）')
      for (const path of manifestAssets(manifest, assets.map(item => item.exported))) if (!assets.some(item => item.exported === path)) issues.push('原始素材未登记使用：' + path + '；不得用相似图标或自绘图形替代')
      // 数据异常：应当整体出图的节点必须登记并使用工作室导出的整图；导出里没有坐标的节点必须有登记，不能悄悄略过。
      for (const whole of manifest.wholeImages ?? []) {
        if (whole.reason === 'recommended' && whole.status === 'ok' && whole.image && !assets.some(item => item.exported === whole.image)) issues.push('节点 ' + whole.nodeId + (whole.name ? '「' + whole.name + '」' : '') + ' 应当用节点整图 ' + whole.image + ' 整体实现（蒙版与合成效果用 CSS 还原不出来）：在 assets 里登记它（exported 填这个路径），页面按 ' + whole.width + '×' + whole.height + ' 的盒子摆放；登记后它里面的碎片素材不必再逐个登记')
      }
      for (const anomaly of manifest.anomalies ?? []) {
        if (anomaly.kind === 'unpositioned' && !requirements.some(item => refersTo(item.node, anomaly.nodeId))) issues.push('节点 ' + anomaly.nodeId + (anomaly.name ? '「' + anomaly.name + '」' : '') + ' 在导出里没有坐标，但稿面上是显示的：在 requirements 里登记它落在哪个文件、用什么实现，' + (anomaly.placement ? '位置按数据异常清单给出的 left ' + anomaly.placement.left + ' / top ' + anomaly.placement.top : '位置待补时在实现清单登记') + '；不得删除或隐藏')
      }
      // 稿面有位图（图片节点或图片填充）时，图片统一用 reborn-image：必须登记，工作室才会安装并在 check / compare 核对。
      const bitmaps = plain ? [] : manifest.blocks.flatMap(block => (block.spec ?? []).filter(node => node.bitmap).map(node => node.id))
      if (bitmaps.length && !requirements.some(item => item.component === 'reborn-image')) issues.push('稿面有 ' + bitmaps.length + ' 个位图节点（如 ' + bitmaps.slice(0, 3).join('、') + '），需登记 reborn-image（node 填其中一个节点 ID，file 填使用它的组件）；位图不用原生 img 或 CSS 背景图')
      // 映射表命中的实例必须出现在登记里（缺失的组件由工作室安装），check 阶段再按模板标签硬性核对。
      if (!plain) issues.push(...await unregisteredHits(root, manifest, requirements.map(item => item.component), exempt, resolved))
      // 知识库建议：不强制用哪个组件，但每一种都要有登记项提到它的节点（采用，或 project / custom 并写明依据），不能略过不管。
      for (const hit of resolved?.suggested ?? []) {
        if (requirements.some(item => hit.nodeIds.some(id => refersTo(item.node, id)) || item.node.includes(hit.name))) continue
        issues.push('知识库建议未表态：实例「' + hit.name + '」（' + hit.nodeIds.slice(0, 4).join('、') + '）建议用 ' + [hit.rule.component, ...(hit.rule.with ?? [])].join(' + ') + '；按它登记（node 写上节点 ID），或登记为 project / custom 并在 evidence 写明不采用的依据')
      }
    }
    // 交互规范：待补条目提醒；已填写的条目必须登记为断言（node 填规范 id 或节点），否则 verify 无法覆盖。
    const { specs, issue: specIssue } = await readSpecs(root)
    if (specIssue) issues.push(specIssue)
    for (const spec of specs ?? []) {
      if (isPending(spec)) { warnings.push('待补交互：' + spec.id + '（' + spec.name + '）尚未填写触发与响应，可在 docs/design/interactions.yaml 填写或在需求里用「交互 ' + spec.name + '：<触发> → <响应>」补充'); continue }
      if (!interactions.some(item => item.node === spec.id || item.node === spec.node || item.node === spec.name)) issues.push('交互规范 ' + spec.id + '（' + spec.name + '）未登记为 interactions 断言：node 填 ' + spec.id + '，action 填其 trigger，expected 填其 response')
    }
    if (issues.length === 0) this.plans.set(owner, { root, requirements, assets, interactions })
    return { stage: 'plan', ready: issues.length === 0, issues, warnings, components: requirements.length, assets: assets.length, visualStatus: 'pending-comparison', verificationStatus: 'pending', interactions, ...specsSummary(specs, specIssue),
      next: issues.length ? (plain ? '先补齐实现文件、原始素材和交互断言，再登记计划；不要猜测替换。' : '先补齐真实组件、原始素材和交互断言，再登记计划；不要猜测替换。') : '按已登记映射实现；完成后调用 design_review(stage=check)，再执行交互与截图对照并调用 verify 登记证据。' }
  }

  /**
   * 按已登记计划读取页面和素材；缺失、替换或未使用组件均保持未完成状态。
   * @param owner 与登记计划相同的 Agent。
   * @param root 执行会话目录，防止跨工作区复用。
   * @returns 静态问题和仍需执行的视觉、交互验收。
   */
  async check(owner: object, root: string): Promise<ReviewResult> {
    const plan = this.plans.get(owner)
    // 没登记计划：静态检查做不了，但不抛错——调用方（工作室）仍会接着做整页比对，结论照常返回。
    if (!plan || plan.root !== root) {
      // 没登记计划时组件与素材查不了，但布局写法照样要查：按 data-design 找到写了这次设计稿节点的文件。
      const plain = await this.plain(owner, root)
      const skip = '本会话没有登记还原计划，组件与素材的静态检查跳过' + (plain ? '（不使用组件库的还原不需要登记计划）' : '：用组件库还原时先 design_review(stage=plan) 再 check') + '；页面与设计稿的比对结论见 fidelity'
      const manifest = await readManifest(root, this.seals).catch(() => undefined)
      const ids = manifest?.root?.nodeId ? [manifest.root.nodeId, ...manifest.blocks.map(block => block.nodeId), ...Object.keys(manifest.aliases ?? {})] : []
      const files = ids.length ? await designedFiles(root, ids) : new Map<string, string>()
      const skeletonPath = manifest?.layoutPlan?.skeleton, skeleton = skeletonPath ? { path: skeletonPath, source: await readOptional(root, skeletonPath).catch(() => null) ?? undefined } : undefined
      const found: string[] = []
      found.push(...positioningIssues(files, skeleton))
      for (const [file, source] of files) found.push(...anomalyIssues(file, source, [], []), ...(manifest?.root?.nodeId ? rootHeightIssues(file, source, manifest.root.nodeId) : []))
      const issues = plain ? found : [skip, ...found]
      const warnings = plain ? [skip + '。布局写法按带 data-design 的 ' + files.size + ' 个文件查过' + (files.size ? '' : '（没找到这样的文件：页面元素要带 data-design="节点 ID" 才查得到，比对也靠它)')] : []
      this.checked.delete(owner); this.failedChecks.set(owner, issues)
      return { stage: 'check', ready: issues.length === 0, issues, warnings, components: 0, assets: 0, visualStatus: 'pending-comparison', verificationStatus: 'pending', interactions: [], next: found.length ? '先按 issues 改布局写法，再看 fidelity 里的比对结论；改完重新 design_review(stage=check)。' : '看 fidelity 里的比对结论并处理差异，以它为交付依据。只有用组件库还原、需要交互断言与验收登记时，才调用 design_review(stage=plan)。' }
    }
    const issues: string[] = [], warnings: string[] = [], templates = new Map<string, string>(), sources: string[] = [], originals = new Map<string, string>()
    const plain = await this.plain(owner, root)
    const manifest = await readManifest(root, this.seals)
    for (const path of manifestAssets(manifest, plan.assets.map(item => item.exported))) if (!plan.assets.some(item => item.exported === path)) issues.push('预读素材未登记：' + path + '，请重新 plan')
    const clippedExports = new Set(manifest?.blocks.flatMap(block => block.assets.filter(asset => asset.clipped).map(asset => asset.path)) ?? [])
    const clippedReferences = plan.assets.filter(asset => clippedExports.has(asset.exported)).map(asset => asset.used.replace(/^public\//, '/').replaceAll('\\', '/'))
    // 裁切 / 缩略导出：登记了它却没登记预读补导出的全图，算问题；页面引用它时不得拉伸。
    const partialAssets = manifest?.blocks.flatMap(block => block.assets.filter(asset => asset.partial !== undefined && !asset.scaledByDesign)) ?? []
    const partialReferences = plan.assets.filter(asset => partialAssets.some(item => item.path === asset.exported)).map(asset => asset.used.replace(/^public\//, '/').replaceAll('\\', '/'))
    for (const asset of partialAssets) {
      if (asset.fullImage && plan.assets.some(item => item.exported === asset.path) && !plan.assets.some(item => item.exported === asset.fullImage)) issues.push(asset.path + '：导出只有稿面的 ' + Math.round((asset.partial ?? 0) * 100) + '%，预读已补导出全图 ' + asset.fullImage + '（' + asset.fullWidth + '×' + asset.fullHeight + '），请改用全图并重新登记')
    }
    for (const item of plan.requirements) {
      if (templates.has(item.file)) continue
      const source = await readOptional(root, item.file)
      if (source === null) { issues.push('缺少实现文件：' + item.file); templates.set(item.file, ''); continue }
      // 不是合法 UTF-8 的源码构建时直接失败（stream did not contain valid UTF-8）：多半是脚本或命令行重定向写出来的。
      if (!validUtf8(await readFile(await inside(root, item.file)))) issues.push(item.file + '：文件不是合法的 UTF-8，构建会直接失败。多半是用脚本或命令行重定向（PowerShell 的 Set-Content / Out-File / > ）改写的：用编辑工具把这个文件重新写一遍，不要再用脚本或命令行改源码')
      const template = markup(source)
      sources.push(source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, ''))
      templates.set(item.file, template)
      originals.set(item.file, source)
      const native = [...new Set([...template.matchAll(/<(button|input|select)(?=[\s/>])/g)].map(match => match[1]))]
      // 原生控件只在两种情况下放行：有源码依据的项目业务组件，或用户明确允许自定义的节点。
      if (!plain && native.length && !plan.requirements.some(requirement => requirement.file === item.file && requirement.evidence && (requirement.source === 'project' || (requirement.source === 'custom' && requirement.allowed)))) issues.push(item.file + '：原生控件需替换为 Reborn 组件：' + native.join('、') + '（项目业务组件需登记 source=project 与源码依据；自定义需用户在需求里允许）')
      const found = templateIssues(item.file, template, clippedReferences, partialReferences, plain ? 'none' : 'reborn')
      issues.push(...found.issues); warnings.push(...found.warnings)
    }
    for (const item of plan.requirements) {
      if (uses(templates.get(item.file) ?? '', item.component)) continue
      // 登记的是组件自己的定义文件时提示：file 应填使用它的页面或父组件。
      const basename = item.file.split('/').pop()!.replace(/\.vue$/, '').toLowerCase().replace(/-/g, '')
      const defines = item.source !== 'reborn' && basename.length > 2 && item.component.toLowerCase().replace(/-/g, '').endsWith(basename)
      issues.push(item.node + '：' + item.file + ' 未使用 ' + item.component + (defines ? '（这是它的定义文件；file 应填使用该组件的页面或父组件，如 app/pages/*.vue）' : ''))
    }
    // 取值以项目内已安装的 *.config.ts 为准；映射表命中的实例必须有对应标签。
    if (!plain) {
      const props = await propIssues(root, templates)
      issues.push(...props.issues); warnings.push(...props.warnings)
      const mapped = await mappingIssues(root, manifest, templates, await this.mapping(root, manifest))
      issues.push(...mapped.issues); warnings.push(...mapped.warnings)
    }
    // 数据异常：整树转写导出 HTML、把没有坐标的节点藏起来、对已裁切位图再旋转或拉伸。
    const usedPath = (exported: string) => plan.assets.filter(asset => asset.exported === exported).map(asset => asset.used.replace(/^public\//, '/').replaceAll('\\', '/'))
    const flattenedReferences = manifest?.blocks.flatMap(block => block.assets.filter(asset => asset.flattened).flatMap(asset => usedPath(asset.path))) ?? []
    const unpositioned = manifest?.anomalies?.filter(anomaly => anomaly.kind === 'unpositioned').map(anomaly => anomaly.nodeId) ?? []
    for (const [file, source] of originals) issues.push(...anomalyIssues(file, source, flattenedReferences, unpositioned))
    const skeletonPath = manifest?.layoutPlan?.skeleton
    issues.push(...positioningIssues(originals, skeletonPath ? { path: skeletonPath, source: await readOptional(root, skeletonPath).catch(() => null) ?? undefined } : undefined))
    // 布局方式：页面根写死高度，说明各区块是按「距页面顶部多少」钉上去的，而不是在文档流里依次排开。
    if (manifest?.root?.nodeId) for (const [file, source] of originals) issues.push(...rootHeightIssues(file, source, manifest.root.nodeId))
    // 基础单位：rpx 任务里的固定像素、只有宽高属性的图片、根字号缩放都算问题（小屏错位的直接原因）。
    const unitPlan = this.unit?.(owner)
    if (unitPlan) for (const [file, source] of originals) issues.push(...unitIssues(file, source, unitPlan))
    // Reborn 知识库的模板用法规则（与 MCP 的 check_usage 同一实现）：不存在的 ui 键、不合法的枚举取值算问题，
    // 「组件有现成变体却用 ui 覆盖硬改」按规则级别算问题或提醒。取值是否合法已由上面的已安装配置核对过，这里不重复报。
    const knowledge = plain ? undefined : await this.knowledge?.()
    if (knowledge?.hasLint) for (const [file, source] of originals) {
      let findings: ReturnType<Knowledge['lint']>['findings'] = []
      try { findings = knowledge.lint(source).findings }
      catch (error) { warnings.push(file + '：用法规则检查失败（' + (error instanceof Error ? error.message : String(error)) + '），已跳过') }
      for (const finding of findings) {
        if (finding.rule === 'prop-value') continue
        const message = file + ':' + finding.line + '：' + finding.message + '（Reborn 用法规则 ' + finding.rule + '）'
        if (finding.level === 'error') issues.push(message)
        else warnings.push(message)
      }
    }
    for (const asset of plan.assets) {
      try {
        if (await digest(root, asset.exported) !== asset.digest) issues.push(asset.node + '：导出素材已变化，需重新核对设计稿并登记计划')
        if (await digest(root, asset.used) !== asset.digest) issues.push(asset.node + '：页面素材与登记的导出原图不同')
        const reference = asset.used.replace(/^public\//, '/').replaceAll('\\', '/')
        if (!sources.some(source => source.includes(reference))) issues.push(asset.node + '：实现文件未引用登记的素材路径 ' + reference)
      } catch (error) { issues.push(asset.node + '：' + (error instanceof Error ? error.message : '素材检查失败')) }
    }
    // 交互规范：每条已填写规范按 id 或节点找到 data-design 元素并核对事件处理 / 状态绑定；Playwright 脚本缺失只提醒。
    const { specs, issue: specIssue } = await readSpecs(root)
    if (specIssue) issues.push(specIssue)
    if (specs) {
      const found = interactionTemplateIssues(specs, templates, await readOptional(root, INTERACTION_SPEC_PATH), await boundDesignIds(root, templates.keys()))
      issues.push(...found.issues); warnings.push(...found.warnings)
    }
    if (issues.length === 0) { this.checked.add(owner); this.failedChecks.delete(owner) }
    else { this.checked.delete(owner); this.failedChecks.set(owner, [...issues]) }
    return { stage: 'check', ready: issues.length === 0, issues, warnings, components: plan.requirements.length, assets: plan.assets.length, visualStatus: 'pending-comparison', verificationStatus: 'pending', interactions: plan.interactions, ...specsSummary(specs, specIssue),
      next: issues.length ? '修正列出的问题后重新检查，不得宣称还原完成。' : '静态检查通过。接着调用 design_review(stage=compare) 做几何与像素审计，再调用 design_review(stage=interact) 由工作室在宿主侧执行交互断言并截图（含窄屏），然后调用 verify 登记结果；不要自己启动浏览器，不能把静态通过当作视觉通过。' + (specs?.some(spec => !isPending(spec)) ? ' docs/design/interactions.yaml 已填写的条目会由 interact 按 trigger / response 执行与判定。' : '') }
  }

  /**
   * 登记执行记录与图片摘要，不执行页面，也不根据文件存在性宣称视觉或交互通过。
   * @param owner 与计划相同的 Agent。
   * @param root 执行会话目录。
   * @param input 交互实际结果和项目内证据文件。
   * @returns 证据完整性、摘要与仍需审阅的视觉结果。
   */
  async verify(owner: object, root: string, input: Record<string, unknown>): Promise<ReviewResult> {
    if (!this.checked.has(owner)) throw new Error('请先调用 design_review(stage=check) 修复静态问题，再登记验收证据')
    const checked = await this.check(owner, root)
    const plan = this.plans.get(owner)!
    const issues = [...checked.issues], evidence: NonNullable<ReviewResult['evidence']> = []
    const results = rows(input.interactions ?? [], '交互结果', 100)
    // 宿主侧执行过交互时直接采用它的结果与截图；磁盘上有报告但本会话没跑过，说明是旧报告或模型自写，要求重跑。
    const executed = this.interacts.get(owner)
    if (!executed && await readOptional(root, INTERACTION_REPORT_PATH, 8_000_000) !== null) issues.push(INTERACTION_REPORT_PATH + ' 不是本会话 design_review(stage=interact) 生成的，请重新调用 interact 执行交互')
    const adopted: NonNullable<ReviewResult['executed']> = []
    // plan 里的交互既有按规范 id 登记的，也有按「<节点ID> <名称>」登记的：先精确匹配 id / 节点 / 名称，再按节点 ID 片段或名称包含匹配。
    const refersTo = (node: string, id: string) => new RegExp('(?:^|[^A-Za-z0-9:_/-])' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^A-Za-z0-9:_/-])').test(node)
    // 登记项在 yaml 里对应的是待补条目时，interact 不会执行它：提示填写后重跑，而不是笼统说没有条目。
    const specs = executed ? (await readSpecs(root)).specs ?? [] : []
    const pendingFor = (node: string) => specs.find(spec => isPending(spec) && (spec.id === node || spec.node === node || spec.name === node || (spec.node && refersTo(node, spec.node))))
    for (const expected of plan.interactions) {
      const outcome = executed?.results.find(item => item.id === expected.node || item.node === expected.node || item.name === expected.node)
        ?? executed?.results.find(item => (item.node && refersTo(expected.node, item.node)) || (item.name.length >= 2 && expected.node.includes(item.name)))
      if (outcome) {
        adopted.push({ id: outcome.id, name: outcome.name, status: outcome.status, passed: outcome.passed, actual: outcome.actual, evidence: outcome.evidence })
        if (!outcome.passed) issues.push(expected.node + '：交互断言未通过（' + outcome.actual + '），修复后重新调用 design_review(stage=interact)')
        for (const path of [outcome.evidence.before, outcome.evidence.after]) {
          if (!path || evidence.some(item => item.path === path)) continue
          try { evidence.push({ path, sha256: await digest(root, path) }) }
          catch (error) { issues.push(expected.node + '：交互截图不可读取：' + (error instanceof Error ? error.message : String(error))) }
        }
        continue
      }
      const result = results.find(row => row.node === expected.node && row.action === expected.action && row.expected === expected.expected)
      if (!result) {
        const pending = executed ? pendingFor(expected.node) : undefined
        issues.push(expected.node + '：缺少已登记动作的实际执行结果：' + expected.action + (!executed ? '' : pending ? '（交互规范 ' + pending.id + ' 的 trigger / response 尚未填写，interact 未执行它；填写后重跑 design_review(stage=interact)，或在 verify 里登记结果）' : '（interactions.yaml 没有对应条目，interact 未执行它；补上条目重跑 interact，或在 verify 里登记结果）'))
        continue
      }
      if (result.passed !== true) issues.push(expected.node + '：交互断言未通过，请修复后重新执行')
      requiredText(result.actual, 2048)
      try { const path = localPath(result.evidence); evidence.push({ path, sha256: await digest(root, path) }) }
      catch (error) { issues.push(expected.node + '：交互证据不可读取：' + (error instanceof Error ? error.message : String(error))) }
    }
    if (executed) {
      for (const outcome of executed.results) if (outcome.status === 'unsupported' && !adopted.some(item => item.id === outcome.id)) issues.push('交互 ' + outcome.id + '（' + outcome.name + '）：' + outcome.actual)
    }
    // 几何与像素审计门禁：有规格表的项目必须跑过 compare；仍有失败或相似度不足 0.9 的区块，必须在清单「四、剩余差异」里写明。
    const manifest = await readManifest(root, this.seals)
    if (manifest?.visualPlan || manifest?.blocks.some(block => block.spec?.length)) {
      const last = this.compares.get(owner)
      if (!last) issues.push('尚未运行 design_review(stage=compare)：有规格表的页面必须先做几何与像素审计')
      else {
        // 用户一眼能看到的缺陷不接受「写进剩余差异」：缺字、图片被拉伸、小屏没缩放、元素找不到，以及审计自己报的 issues。
        if (last.summary.pageSimilarity !== undefined && last.summary.pageSimilarity < FIDELITY_THRESHOLD && last.agentAction === 'repair') {
          issues.push('整页相似度低于 ' + FIDELITY_THRESHOLD + '。先自行修复差异集中的区块，重新比对后再验收。')
        }
        const blocking = last.summary.blocking ?? []
        if (blocking.length || last.issues.length) issues.push('几何审计里有不能靠说明放行的问题：' + [...blocking.map(item => item.field + ' ' + item.count + ' 条'), ...last.issues.slice(0, 3)].join('；') + '。修复后重新运行 design_review(stage=compare)；确实修不了时停止，向用户如实报告本次还原未完成、卡在哪些节点和原因，不要登记为已验收')
        const checklist = await readOptional(root, 'docs/design/implementation-checklist.md') ?? ''
        const remaining = /##\s*(?:[一二三四五六七八九十\d]+[、.．]\s*)?剩余差异[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(checklist)?.[1] ?? ''
        for (const block of last.blocks) {
          // 有整页图片对比时用它在这个区块盒子里的结果：逐区块的隔离预览图是单个图层的渲染，页面上叠着别的内容时天然对不上。
          const similarity = block.page?.similarity ?? block.pixel?.similarity
          const unexplained = (block.status !== 'ok' && block.status !== 'folded') || block.failures > 0 || (similarity !== undefined && similarity < 0.9)
          if (unexplained && !remaining.includes(block.nodeId) && !remaining.includes(block.name)) issues.push('审计未通过且未说明：区块「' + block.name + '」（' + block.nodeId + '）' + (block.status !== 'ok' ? '状态 ' + block.status : block.failures + ' 条失败' + (similarity !== undefined ? '，相似度 ' + similarity : '')) + '；修复后重查，或把原因写进清单「四、剩余差异」')
        }
      }
    }
    const visuals = rows(input.visuals ?? [], '视觉证据', 20)
    // 宿主侧已截窄屏整页图且 compare 已写出各区块实测图时，视口证据由工具提供，模型不必再传 visuals。
    const hostVisuals: string[] = []
    if (executed?.narrow.screenshot) {
      hostVisuals.push(executed.narrow.screenshot)
      for (const block of this.compares.get(owner)?.blocks ?? []) if (block.pixel?.actualImage) hostVisuals.push(block.pixel.actualImage)
      for (const path of hostVisuals) {
        try { evidence.push({ path, sha256: await digest(root, path) }) }
        catch (error) { issues.push('工具截图不可读取：' + path + '：' + (error instanceof Error ? error.message : String(error))) }
      }
    }
    if (hostVisuals.length < 2 && (visuals.length < 2 || new Set(visuals.map(row => requiredText(row.viewport, 128))).size < 2)) issues.push(executed ? '缺少基准视口证据：先运行 design_review(stage=compare) 得到各区块实测图，或在 visuals 里登记基准视口与窄屏截图' : '请分别登记设计基准视口与窄屏的截图及对应设计参考图，或先运行 design_review(stage=interact) 由工具截图')
    for (const row of visuals) {
      const viewport = requiredText(row.viewport, 128)
      try {
        const actual = localPath(row.evidence), reference = localPath(row.reference)
        if (actual === reference || !/\.(?:png|jpe?g|webp)$/i.test(actual) || !/\.(?:png|jpe?g|webp)$/i.test(reference)) throw new Error('实现截图与设计参考图需为不同的图片文件')
        for (const path of [actual, reference]) {
          const sha256 = await digest(root, path)
          if (!imageSize(await readFile(await inside(root, path)), path)) throw new Error('证据文件没有可读取的图片尺寸：' + path)
          evidence.push({ path, sha256 })
        }
      } catch (error) { issues.push(viewport + '：截图证据不可读取：' + (error instanceof Error ? error.message : String(error))) }
    }
    const ready = issues.length === 0
    return { ...checked, stage: 'verify', ready, issues, evidence, ...(executed ? { executed: adopted } : {}), visualStatus: ready ? 'evidence-recorded' : 'pending-comparison', verificationStatus: ready ? 'evidence-recorded' : 'pending',
      next: ready ? (executed ? '已登记执行结果与文件摘要：交互由工作室在浏览器里实际执行并判定，截图见 docs/design/screenshots/。像素一致性未判断；请对照截图报告可见差异，不凭此状态宣称 1:1。' : '已登记执行结果与文件摘要。工具没有执行这些动作，也没有判断像素一致性；请审阅记录并对照截图，报告可见差异，不凭此状态宣称 1:1。') : '补齐或修复未通过的交互与截图证据，再重新 verify；当前未完成验收。' }
  }

  /**
   * 宿主侧执行交互断言：按 docs/design/interactions.yaml 已填写条目在基准视口打开预览，执行 trigger、核对 response，写前后截图、窄屏整页图与报告。
   * 门禁：本会话 check 通过。不计轮次，可反复执行。
   * @param options.open 真实实现用 Playwright 驱动工厂；缺失时说明 Playwright 不可用。
   */
  async interact(owner: object, root: string, input: Record<string, unknown>, options: PreviewOptions & { open?: DriverFactory; signal?: AbortSignal }): Promise<InteractResult> {
    if (!options.open) throw new Error('未找到 Playwright：请设置 DSH_PLAYWRIGHT_MODULE 指向 playwright 的 index.js，或在目标项目 / dsh 仓库中安装 playwright 后重试')
    this.requireChecked(owner, '再执行交互断言')
    const { specs, issue } = await readSpecs(root)
    if (issue) throw new Error(issue)
    if (!specs?.length) throw new Error('没有交互规范 docs/design/interactions.yaml，或其中没有条目；请先填写 trigger 与 response')
    if (!specs.some(spec => !isPending(spec))) throw new Error('docs/design/interactions.yaml 全部是待补条目：先填写 trigger（点击 / 悬停 / 输入「文字」/ 按 Enter / 滚动）与 response（出现 / 消失 / 文字 / aria 属性 / 跳转），稿面没有交互的写「无」')
    const url = await reachablePreview(root, input.url, options)
    const manifest = await readManifest(root, this.seals)
    const width = manifest?.root.width ?? 1920, height = Math.min(Math.max(manifest?.root.height ?? 1080, 720), 4000)
    const result = await runInteractions({ root, specs, url, width, height, open: options.open, signal: options.signal })
    if (!manifest?.root.width) result.warnings.unshift('预读清单没有记录画布宽度，按 1920 执行')
    this.interacts.set(owner, result)
    return result
  }

  /**
   * 几何与像素审计：按预读规格表实测页面，输出按差异排序的清单与各区块像素相似度。
   * 不依赖 plan 登记（规格表来自 manifest），但按 Agent 计轮，便于限制修复轮数。
   * @param input url 可覆盖清单里的预览地址；blocks 限定只比对部分区块。
   * @param options.measurer 真实测量函数；缺失时说明 Playwright 不可用。
   */
  async compare(owner: object, root: string, input: Record<string, unknown>, options: PreviewOptions & { measurer?: Measurer; /** 工作室自己发起的比对（check 之后自动跑的那一次）：不占轮次。 */ automatic?: boolean; /** 看图验收：把差异最大的几块对照图交给会话里的看图工具，返回它的结论。 */ visual?: (tiles: readonly VisualTile[]) => Promise<VisualAudit> }): Promise<CompareResult> {
    if (!options.measurer) throw new Error('未找到 Playwright：请设置 DSH_PLAYWRIGHT_MODULE 指向 playwright 的 index.js，或在目标项目 / dsh 仓库中安装 playwright 后重试')
    // 比对不设前置门禁：它只读预读清单与预览页面，是「页面到底像不像设计稿」的唯一实测。
    // 以前要先过 plan 与 check，结果登记手续一卡住，页面就从头到尾没和设计稿比过（christmas 页两次还原都是这样交付的）。
    if (input.blocks !== undefined && (!Array.isArray(input.blocks) || input.blocks.length > 100)) throw new Error('blocks 需要区块节点 ID 数组')
    const blocks = input.blocks === undefined ? undefined : (input.blocks as unknown[]).map(value => text(value, 128))
    // 只有整页比对占轮次：写完一个区块就比这一个区块（带 blocks）是边写边核对，不该被轮次限制挡住；工作室自动跑的也不占。
    const counted = !options.automatic && !blocks?.length
    const used = this.rounds.get(owner) ?? 0, round = counted ? used + 1 : Math.max(used, 1)
    // 能不能再比一轮，看是否还在进步：只要上一轮比前一轮有改善（整页相似度提高，或失败条数减少）就可以继续，
    // 连续两轮没有改善时切换为分区修复。整页总次数另有上限。
    const previous = this.compares.get(owner), trail = this.trails.get(owner) ?? []
    const stillBlocking = !!previous && ((previous.summary.blocking?.length ?? 0) > 0 || previous.issues.length > 0)
    const improved = (now: Progress, earlier: Progress) => now.failures < earlier.failures || (now.pixels !== undefined && earlier.pixels !== undefined && now.pixels < earlier.pixels) || (now.similarity !== undefined && earlier.similarity !== undefined && now.similarity >= earlier.similarity + 0.005)
    const stalled = trail.length >= MAX_COMPARE_ROUNDS && !improved(trail.at(-1)!, trail.at(-2)!) && !improved(trail.at(-2)!, trail.at(-3)!)
    const largeGap = stillBlocking || (previous?.summary.pageSimilarity ?? 1) < FIDELITY_THRESHOLD
    if (counted && round > MAX_COMPARE_TOTAL) {
      throw new Error('整页比对已达 ' + MAX_COMPARE_TOTAL + ' 轮。' + (largeGap
        ? '不得标记完成。根据最近一次报告改用 blocks 分区定位和修复，再用 check 自动比对整页。'
        : '剩余小差异逐条记录在实现清单后再 verify。'))
    }
    // compare 必须有清单；先按来源核对，再按格式读取
    await readManifest(root, this.seals)
    const manifest = await readManifestForCompare(root)
    const url = await reachablePreview(root, input.url, options)
    if (counted) this.rounds.set(owner, round)
    const result = await runCompare({ root, manifest, url, measurer: options.measurer, round, only: blocks, library: await this.plain(owner, root) ? 'none' : 'reborn', unit: this.unit?.(owner), userEdits: await userEdits(root, manifest.root.nodeId) })
    if (counted && stalled && !result.ready) {
      result.next = '连续两轮没有进展。改用分区修复，先核对偏移节点的共同父容器、宽度单位与图片裁切，用 blocks 逐区复测后再比整页。' + result.next
    }
    // 看图验收：整页比对出了差异集中的区域时，让视觉模型说出具体是哪里不同。它的结论只补充说明，不改实测的失败数。
    if (!blocks?.length && options.visual && result.page?.visualTiles?.length) {
      try { applyVisualAudit(result, await options.visual(result.page.visualTiles)) }
      catch (error) { if (error instanceof Error && error.name === 'AbortError') throw error; result.warnings.push('看图验收没有做成：' + (error instanceof Error ? error.message : String(error)).slice(0, 160)) }
    }
    // 只比部分区块的结果不代表整页：verify 采用的「最近一次审计」只认整页比对。
    if (!blocks?.length) this.compares.set(owner, result)
    // 工作室把文件恢复到了最好的一轮：进展从那一轮重新算起，不把退步的几轮算成「没有进展」。
    if (counted && result.history?.restored) this.trails.set(owner, [])
    else if (counted) this.trails.set(owner, [...trail, { failures: result.summary.failures, pixels: result.page?.exact?.mismatched, ...(result.summary.pageSimilarity === undefined ? {} : { similarity: result.summary.pageSimilarity }) }])
    return result
  }

  /**
   * check 之后由工作室自动跑的整页比对：不管静态检查过没过，都把页面与设计稿实测比一次，
   * 让「还原度」这个结论不依赖模型愿不愿意走完流程。比不了（没有预读清单、预览起不来、没有浏览器）时说明原因，不抛错。
   * @returns 比对结果的摘要；skipped 是没能比对的原因。
   */
  async fidelity(owner: object, root: string, input: Record<string, unknown>, options: PreviewOptions & { measurer?: Measurer }): Promise<Fidelity> {
    try { return summarizeFidelity(await this.compare(owner, root, { url: input.url }, { ...options, automatic: true })) }
    catch (error) { return { status: 'skipped', agentAction: 'retry', reason: error instanceof Error ? error.message : String(error), next: '自动比对没有做成，原因见 reason。排除后调用 design_review(stage=compare)；仍然比不了时，报告里明确写「本次没有做设计稿与页面的比对」，不要写成已还原' } }
  }
}
