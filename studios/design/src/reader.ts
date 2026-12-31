/**
 * 设计稿预读：工作室宿主自己按区块读取 MasterGo，把结构、素材与预览图落到项目目录，
 * 模型随后只读本地文件。画布单请求上限 120 秒且串行处理，整页导出必超时并堵塞队列，
 * 所以这里只对根节点做一次结构读取，再按区块逐个导出，一次只发一个请求。
 */
import { analyzeImage, draftFiles, reconcileDraft, type VisualDraft, type VisualPlan } from './visualDraft.ts'
import { createHash, randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DesignAgent, ToolCallInput, ToolCallOutcome } from './host.ts'
import { inside, readOptional } from './project.ts'
import { blockSpec, styleProperty, type NodeSpec } from './spec.ts'
import { placeTree, visibleRegions } from './geometry.ts'
import { cropImage, decodePng, encodePng, scaleImage } from './compare.ts'
import { pairImage } from './visualAudit.ts'
import { CHECK_MAX_FIXES, CHECK_MAX_FLAGS, checkSkeleton, coarseMismatch, flagReason, improved, type CheckBox, type CheckFinding, type SkeletonCheck } from './skeletonCheck.ts'
import type { SkeletonSnapshot } from './skeletonSnapshot.ts'
import { detectAnomalies, type Anomaly, type GeometryMap } from './anomalies.ts'
import { compactTree, designTree, mergeTreeIntoSpec, treeBoxes, type DesignTreeNode, type RawDsl } from './designDsl.ts'
import { adoptOverlays, layoutCensus } from './layoutPlan.ts'
import { layoutOutline, layoutWireframe } from './layoutDocument.ts'
import { buildSkeleton, skeletonCensus, skeletonHtml, skeletonVue, type SkeletonElement } from './layoutSkeleton.ts'
import { applyBackdrops, backdropGroups, type BackdropCapture, type BackdropGroup, type BackdropShot } from './skeletonBackdrop.ts'
import { applyExternalBackgrounds, requestedSlices, sliceKeys, slicePlacement, type SliceRequest } from './externalSlices.ts'
import { LEGACY_STACK, renderSkeleton, stackOf, type Stack, type StackId } from './skeletonStack.ts'

/** 取图时比较两个路径是不是同一个文件。 */
const pathResolve = (path: string) => resolve(path).toLowerCase()
import { SLICES_PATH, sliceList, sliceMarkdown } from './brief.ts'
import { aliasTree, sourceFromExport, sourceFromTree, type Alias } from './naming.ts'
import { assembleTree, detectSignals, type DesignSignal } from './signals.ts'
import { collectStates, stateSection } from './states.ts'

/** 导出 HTML 中的一个元素：只保留还原需要的属性。 */
export interface DesignNode {
  tag: string
  id?: string
  name?: string
  width?: number
  height?: number
  left?: number
  top?: number
  src?: string
  /** 完整内联 style，规格抽取时再解析字号、颜色等。 */
  style?: string
  /** 直接文字内容（不含子元素），空白已折叠。 */
  text?: string
  /** 组件实例（ui-component）的 MasterGo 属性值，来自 props 属性的 JSON。 */
  props?: Record<string, string | number | boolean>
  /** 组件实例的文案覆盖，来自 text 属性的 JSON；跨帧比较文字变化时使用。 */
  instanceText?: Record<string, string>
  depth: number
  children: DesignNode[]
  /** 子树元素数（不含自身）。 */
  descendants: number
  /** 子树中的组件实例数（ui-component）。 */
  instances: number
}

/** 区块内的一个组件实例（导出 HTML 里的 ui-component）：名称用于匹配映射表，尺寸与位置供排版。 */
export interface BlockComponent {
  nodeId: string
  name: string
  width?: number
  height?: number
  left?: number
  top?: number
  /** MasterGo 组件属性值（如 尺寸、状态），原样保留供选型参考。 */
  props?: Record<string, string | number | boolean>
}

/** 预读选出的一个区块。 */
export interface Block {
  nodeId: string
  name: string
  tag: string
  depth: number
  parentId?: string
  width?: number
  height?: number
  descendants: number
  instances: number
  /** 子树内的组件实例（含区块自身是实例的情况）；旧版 manifest 没有此字段。 */
  components?: BlockComponent[]
}

export interface BlockAsset {
  path: string
  kind: 'image' | 'icon' | 'shape' | 'other'
  width?: number
  height?: number
  cssWidth?: number
  cssHeight?: number
  usedBy?: string
  /** 文件比稿面 CSS 尺寸窄：画布裁掉了一侧，只有可见半幅。 */
  clipped?: 'left' | 'right' | 'unknown'
  /** 导出像素只有稿面盒子的这个比例（宽高取较小者，小于 0.9 才记录）：被父容器裁切或只导出了缩略图，不能用 cover 拉伸。 */
  partial?: number
  /** 按图片节点自己的 ID 补导出得到的完整原图（项目相对路径）及其像素尺寸。 */
  fullImage?: string
  fullWidth?: number
  fullHeight?: number
  /** 补导出没有得到更大的图时的原因。 */
  recovery?: string
  /** 位图不到稿面盒子的 1.5 倍、也没能换成清晰的：高分屏上会发虚。 */
  lowResolution?: true
  /** 原来导出的是这个像素尺寸的小图，预读已按 2 倍截图原地换成清晰的。 */
  sharpened?: { width: number; height: number }
  /** 原图本身就这么小、是设计稿把它放大到稿面尺寸：实现按 cover 放大即可，check 与 compare 不按拉伸报错。 */
  scaledByDesign?: true
  /**
   * 导出文件已经是「可见区域」的合成结果：图片节点被画板或蒙版裁切（可能还带旋转、不透明度），MasterGo 导出的位图已经裁好、转好，
   * 但导出 HTML 的样式仍是裁切前的原始几何（原始宽高、rotate、opacity）。照样式写会被二次旋转并拉伸。
   * 实现时按这里的盒子摆放：left / top 相对 basis 节点，宽高取文件自身的像素（即可见区，不缩放）；不写 rotate，不用 cover 放大；opacityBaked 为 true 时不再写 opacity。
   */
  flattened?: { basis: string; left: number; top: number; width: number; height: number; /** 把它裁成这样的祖先节点。 */ clippedBy: string; /** 旋转已经画进文件。 */ rotated?: true; /** 不透明度已经画进文件的透明通道。 */ opacityBaked?: true }
}

export interface BlockRecord extends Block {
  index: number
  dir: string
  html?: string
  /** path 为项目内副本（复制成功时），source 为 MasterGo 返回的原始路径或资源 URI。 */
  screenshot?: { path?: string; source?: string; status: 'ok' | 'missing' | 'failed' }
  assets: BlockAsset[]
  /** 规格表：导出 HTML 中有文字、背景、描边、圆角、图片或显式定位的节点及其可测量字段。 */
  spec?: NodeSpec[]
  /** 语义别名：图层名是自动生成的时，按内容与角色起的名字。 */
  alias?: string
  status: 'ok' | 'timeout' | 'error' | 'skipped'
  error?: string
  durationMs: number
}

export interface Manifest {
  visualPlan?: VisualPlan
  schemaVersion: 1
  generatedAt: string
  source: { fileId: string; pageId: string; nodeId: string }
  root: {
    nodeId: string; name: string; width?: number; height?: number; html: string
    /**
     * 整页参考图：画布对设计稿根节点的一次截图。实现后的整页截图与它逐像素对比，差异按节点盒子归到具体节点。
     * scale 是截图倍数（像素多的页面按半尺寸截）。旧版 manifest 没有此字段。
     */
    screenshot?: { path?: string; width?: number; height?: number; scale?: number; status: 'ok' | 'failed' | 'skipped'; note?: string }
  }
  selection: { rule: string; maxBlocks: number }
  blocks: BlockRecord[]
  variables: { status: 'ok' | 'timeout' | 'error' | 'skipped'; summary?: string }
  pending: string[]
  timing: { startedAt: string; finishedAt: string; calls: number }
  /** 多链接请求里第一条之外的状态画板；旧版 manifest 没有此字段。 */
  frames?: FrameRecord[]
  /** 同名区块跨帧的差异，按状态实现时的依据。 */
  stateDeltas?: StateDelta[]
  /**
   * 结构信号：从导出结构的几何与样式认出的组件结构（下划线输入、角标、互斥选择组、展开收起列表、下拉触发器），
   * 交给 Reborn 知识库判定组件后由 plan / check 核对。旧版 manifest 没有此字段，复用时会重新预读。
   */
  signals?: DesignSignal[]
  /** 链接或选区指向的是一个放着多块画板的容器时的拆分结果：哪块作默认态、哪些作状态帧、哪些没有读取。 */
  collection?: Collection
  /**
   * 数据异常：导出结构里照着写一定会错的地方（没有坐标的实例、写偏的翻转件、已裁切的位图、蒙版、会挤掉文字的描边、专用字体、被完全遮住的图层）。
   * 每条带发生了什么与怎么处理，实现时逐条处理，plan 会核对。旧版 manifest 没有此字段。
   */
  anomalies?: Anomaly[]
  /** 节点整图：CSS 表达不了或不值得用 div 拼的节点，由工作室按节点导出的整张图。 */
  wholeImages?: WholeImage[]
  /** 设计稿之外的切图：用户在需求里指定「哪张切图对应稿面的哪个节点」，一条一项。整张替换的同时记在 wholeImages 里。 */
  externalSlices?: ExternalSlice[]
  /** 第二条数据通道（MasterGo 的节点数据接口）的使用情况：有它时位置以它为准。detail 为 dsl 表示读到了整份设计数据，sections 表示只读到区块坐标。 */
  geometry?: { source: 'magic'; status: 'ok' | 'unavailable'; nodes?: number; note?: string; detail?: 'dsl' | 'sections' }
  /** 语义别名：区块、数据异常与整图涉及的节点里，图层名是自动生成的那些。完整的别名在精简设计树文件里。 */
  aliases?: Record<string, Alias>
  /** 精简设计树文件：从整份设计数据整理出的节点树（矢量子树已折叠、同组件实例只展开一份），实现时查结构与取值用。 */
  designTree?: { path: string; nodes: number }
  /** 布局方案与线框预览；census 是各类容器的数量（flex = 稿面的自动布局，stack / row / grid = 推断出的流式排布，overlay = 整体叠放）。 */
  layoutPlan?: { path: string; preview: string; census: { flex: number; stack: number; row: number; grid: number; overlay: number }; /** 页面骨架（Vue 模板）与它的预览；skeletonCensus 是骨架里的元素数、定位的元素数、写了宽度 / 高度的非图片元素数。 */ skeleton?: string; /** 骨架是按哪个技术栈写的（旧清单没有：Vue + Tailwind）；skeletonStyles 是另放一个文件的样式表（React + CSS Modules）；skeletonTree 是骨架的元素树，换技术栈时从它重写、不用重读设计稿。 */ stack?: StackId; skeletonStyles?: string; skeletonTree?: string; skeletonPreview?: string; skeletonCensus?: { elements: number; absolute: number; fixedWidth: number; fixedHeight: number; text: number }; /** 合成的装饰背景图：每张图顶替了哪些设计节点（这些节点在页面上没有自己的元素）。 */ backdrops?: { image: string; nodes: string[] }[]; /** 布局概要：页面根与它的一级区块怎么排（不含装饰图层），给用户确认用。 */ outline?: string[]; /** 骨架里的尺寸用的单位；proposed 表示是工作室按设计稿宽度建议的，还没经用户确认。 */ unit?: { unit: string; factor: number; proposed?: true }; /** 骨架自检：骨架渲染出来和画布整页截图比的结论。 */ selfCheck?: SkeletonCheck }
  /** 切图清单：哪些节点直接用图。 */
  slices?: { path: string; total: number; pending: number }
  /**
   * 读取方式是 Magic（远程团队文件）时的概况：导出结构由工作室用设计数据合成，没有经过本机画布。
   * vectors 是合成出的图形文件数，missingVectors 是没拿到图形数据的矢量节点数，expandedMerged 是单独读回子节点的蒙版组数；
   * render 说明截图是否可用（unavailable = 账号没有开通图层渲染，预览图、节点整图与整页参考图都没有）。
   */
  magic?: MagicSummary
}

export interface MagicSummary { vectors: number; missingVectors: number; expandedMerged: number; render: 'unused' | 'ok' | 'unavailable'; vectorIssue?: string }

/** 精简设计树文件的位置。 */
export const DESIGN_TREE_PATH = 'docs/design/design-tree.json'
/** 布局方案：动手前先定下每个容器怎么排（文档流、flex、grid，哪些才绝对定位）。 */
/** 布局方案文件里节点树的部分：开头的图例说明也是列表项，树从最后一个顶格的列表项（页面根）开始。 */
const outlineTree = (text: string) => { const lines = text.split(/\r?\n/); return lines.slice(Math.max(0, lines.findLastIndex(line => /^- /.test(line)))) }
export const LAYOUT_PLAN_PATH = 'docs/design/layout-plan.md'
/** 线框预览：照布局方案用真实的文档流搭出来的页面，浏览器打开可看。 */
export const LAYOUT_PREVIEW_PATH = 'docs/design/layout-plan.html'
/** 页面骨架：照布局方案写好排布、间距、尺寸策略与文字内容的 Vue 模板，实现从它开始。 */
export const LAYOUT_SKELETON_PATH = 'docs/design/layout-skeleton.vue'
/** 骨架的元素树：与技术栈无关的那一份。换技术栈时从它重写骨架，不用重读设计稿。 */
export const LAYOUT_SKELETON_TREE_PATH = 'docs/design/layout-skeleton.json'
/** 各技术栈的骨架文件：同一个文件名，扩展名跟着技术栈走；React + CSS Modules 另有一份样式表。 */
export const skeletonPathFor = (stack: Stack) => LAYOUT_SKELETON_PATH.replace(/\.vue$/, stack.extension)
export const LAYOUT_SKELETON_STYLES_PATH = 'docs/design/layout-skeleton.module.css'
/** 骨架的浏览器预览（行内样式、px）：以项目根目录为站点根打开。 */
export const LAYOUT_SKELETON_PREVIEW_PATH = 'docs/design/layout-skeleton.html'
/** 整页参考图按原尺寸截的像素上限；超过它按半尺寸截，再大就不截。 */
export const MAX_PAGE_SHOT_PIXELS = 6_000_000

/** 一个节点的整图。recommended = 应当用它整体实现；optional = 文案固定时用它，文案会变时保留文字。 */
export interface WholeImage {
  nodeId: string
  name?: string
  /** 语义别名。 */
  alias?: string
  reason: 'recommended' | 'optional'
  /** 项目内的图片路径（2 倍图）；没拿到时为空，status 说明原因。 */
  image?: string
  /** 图片像素尺寸。 */
  pixelWidth?: number
  pixelHeight?: number
  /** 稿面盒子尺寸（px）：按它摆放。 */
  width?: number
  height?: number
  /** 用它实现后，子树里不必再单独使用的导出素材。 */
  covers?: string[]
  /**
   * 图比节点盒子大出来的部分（稿面 px，四边各多少）：节点带着盒子外的特效（光晕、投影）时截图会把它们一起截进来。
   * 摆放时图片按「盒子 + 四边外溢」的尺寸画，向外偏移这么多，盒子本身的位置不变。
   * 负数表示往里缩：节点伸到页面外面，截出来的图只有页面里面的那部分。
   */
  bleed?: { left: number; top: number; right: number; bottom: number }
  status: 'ok' | 'failed' | 'skipped'
  note?: string
  /** 这张图不是从节点截的，而是用户指定的设计稿之外的切图。 */
  external?: true
  /** 骨架自检时换上的：照设计数据画出来和稿面对不上，换成了这张图。 */
  selfCheck?: true
}

/** 用户指定的一条外部切图：稿面的哪个节点用哪张（或哪三张）图，是整张替换还是当背景。 */
export interface ExternalSlice {
  /** 需求里这一条归一后的写法：判断下次的需求点的是不是同一批。 */
  request: string
  /** 需求里写的稿面节点（图层名、节点 ID 或别名）。 */
  target: string
  /** 找到的稿面节点；没找到时就是需求里写的那个名字。 */
  nodeId: string
  name?: string
  alias?: string
  /** replace = 整个节点换成这张图；background = 当容器的背景，内容照常排。 */
  mode: 'replace' | 'background'
  /** 三段式背景的方向：y = 上中下，x = 左中右。 */
  axis?: 'x' | 'y'
  /** 稿面节点的盒子尺寸（px）。 */
  width?: number
  height?: number
  /** 各张图：来源原文、落盘路径与像素尺寸；scale 是画布截图的倍数（项目里的文件没有）。 */
  images: { source: string; path?: string; pixelWidth?: number; pixelHeight?: number; scale?: number }[]
  /** 当背景用时，骨架里不再画的垫底图层（一层一个名字），以及它们与子孙的节点 ID。 */
  layers?: string[]
  dropped?: string[]
  /** 页面骨架已经用上了这条：整张替换的是一个 img，背景的写在容器的 background 里。 */
  applied?: boolean
  status: 'ok' | 'failed'
  note?: string
}

/** 一次预读最多导出的节点整图数量，每张约 2–3 秒。 */
export const MAX_WHOLE_IMAGES = 40

/** 多画板容器里的一块画板。base = 作为默认态页面预读；state = 与它同宽的其它页面，作为状态帧；extra = 较小的画板（模块、按钮的变体），没有读取。 */
export interface Artboard { nodeId: string; name: string; width: number; height: number; role: 'base' | 'state' | 'extra' }
/** 多画板容器：MasterGo 的分区或一个只用来摆放画板的大容器。 */
export interface Collection {
  nodeId: string
  name: string
  width?: number
  height?: number
  /** 作为默认态的画板节点 ID。 */
  base: string
  /** 默认态怎么选出来的：request = 需求里写了它的名字；first = 没有指明，取第一块页面画板。 */
  chosenBy: 'request' | 'first'
  artboards: Artboard[]
}

/** 自动读取的状态帧上限：同宽的页面画板再多也只读这么多，其余记为 extra。 */
export const MAX_AUTO_FRAMES = 8

/**
 * 判断根节点是不是「多画板容器」，并把里面的画板分成默认态、状态帧与其余。
 * 特征：至少两个有显式宽高的直接子节点，它们之间没有布局关系（容器不是 flex，子节点也没有 left / top），
 * 容器是分区（section）或明显比任何一块画板都宽。这种节点不是一张页面，按它的宽度（常常近万像素）去读和比对全是错的。
 * 页面画板 = 总面积最大的那组同宽画板里足够高的几块；默认态取需求里点名的那块，没点名取第一块。
 * @param request 用户需求原文，用来找被点名的画板。
 */
export function artboardCollection(root: DesignNode, request = ''): Collection | undefined {
  const withId = root.children.filter(child => child.id)
  const boards = withId.filter(child => child.width !== undefined && child.height !== undefined)
  if (boards.length < 2 || boards.length < withId.length * 0.8) return undefined
  if (/(?:^|;)\s*display\s*:\s*(?:inline-)?(?:flex|grid)/.test(root.style ?? '')) return undefined
  if (boards.some(child => child.left !== undefined || child.top !== undefined || /(?:^|;)\s*position\s*:\s*absolute/.test(child.style ?? ''))) return undefined
  const widest = Math.max(...boards.map(child => child.width!))
  if (root.tag !== 'section' && !(root.width !== undefined && root.width >= widest * 1.5)) return undefined
  // 按宽度分组，总面积最大的一组是页面；其中高度不足的（底栏、单独的模块）不算页面。
  const area = new Map<number, number>()
  for (const child of boards) area.set(Math.round(child.width!), (area.get(Math.round(child.width!)) ?? 0) + child.width! * child.height!)
  const pageWidth = [...area].sort((a, b) => b[1] - a[1])[0]![0]
  const sameWidth = boards.filter(child => Math.round(child.width!) === pageWidth)
  const tallest = Math.max(...sameWidth.map(child => child.height!))
  const pages = sameWidth.filter(child => child.height! >= Math.max(400, tallest * 0.3))
  if (!pages.length) return undefined
  // 需求里点名的画板优先（名字最长的匹配优先）；可以点名页面，也可以点名一块较小的画板。
  const text = request.toLowerCase()
  const named = boards.filter(child => child.name && child.name.trim().length >= 2 && text.includes(child.name.trim().toLowerCase())).sort((a, b) => b.name!.length - a.name!.length)[0]
  const base = named ?? pages[0]!
  // 点名的是一块较小的画板时，只读它自己，不把页面当成它的状态。
  const states = pages.includes(base) ? pages.filter(child => child !== base).slice(0, MAX_AUTO_FRAMES) : []
  return {
    nodeId: root.id ?? '', name: root.name ?? root.tag, width: root.width, height: root.height, base: base.id!, chosenBy: named ? 'request' : 'first',
    artboards: boards.map(child => ({ nodeId: child.id!, name: child.name ?? child.tag, width: child.width!, height: child.height!, role: child === base ? 'base' as const : states.includes(child) ? 'state' as const : 'extra' as const })),
  }
}

/** 状态帧里选出的区块：只记录结构，不单独导出。 */
export interface FrameBlock { nodeId: string; name: string; tag: string; width?: number; height?: number }
/** 状态帧相对基础帧新增的节点：单独导出到帧目录，供实现该状态的新增内容。 */
export interface FrameExport {
  nodeId: string
  name: string
  dir: string
  html?: string
  screenshot?: { path?: string; source?: string; status: 'ok' | 'missing' }
  assets: BlockAsset[]
  status: 'ok' | 'timeout' | 'error' | 'skipped'
  error?: string
}
/** 一个状态画板的预读记录：第一条链接是基础帧，其余按链接顺序逐帧读取结构。 */
export interface FrameRecord {
  visualPlan?: VisualPlan
  screenshot?: Manifest['root']['screenshot']
  nodeId: string
  name: string
  /** 状态标签：画板名最后一个 / - _ 之后的非数字片段；没有分隔符时为「默认」。 */
  state: string
  pageId: string
  html?: string
  width?: number
  height?: number
  blocks: FrameBlock[]
  exports: FrameExport[]
  status: 'ok' | 'error' | 'skipped'
  error?: string
  /**
   * 这条链接与基础帧的关系：frame = 整页的另一个状态画板；node = 基础帧里某个节点的另一个状态（按名字对上了 baseNodeId，
   * 只和那棵子树比）；overlay = 基础帧里没有对应节点的新增内容（弹层、下拉面板），整体作为新增导出。旧清单没有此字段，按 frame 处理。
   */
  scope?: 'frame' | 'node' | 'overlay'
  /** scope 为 node 时，基础帧里与它对应的节点。 */
  baseNodeId?: string
}
export type StateDeltaKind = 'added' | 'removed' | 'moved' | 'resized' | 'text' | 'variant' | 'style'
/** 同名（data-name）节点在基础帧与状态帧之间的一项差异；节点先按 ID 配对，再按名称与出现次序配对。 */
export interface StateDelta {
  state: string
  /** 状态帧节点 ID。 */
  frame: string
  kind: StateDeltaKind
  /** 同名节点第二次出现起带 #序号。 */
  name: string
  /** 状态帧中的节点 ID（消失的节点没有）。 */
  nodeId?: string
  /** 基础帧中的节点 ID（新增的节点没有）。 */
  baseNodeId?: string
  from?: string
  to?: string
}

export const MANIFEST_PATH = 'docs/design/mastergo-manifest.json'
export const CHECKLIST_PATH = 'docs/design/implementation-checklist.md'
export const EXPORT_DIR = '.mastergo/export'
/** 外部切图放在导出目录的这个子目录里：确认方案后和别的切图一起复制进项目。 */
export const SLICE_DIR = EXPORT_DIR + '/slices'

const voidTags = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source'])
/** 这些元素内的文本不是设计文案。 */
const silentTags = new Set(['#root', 'html', 'head', 'style', 'script', 'title', 'body'])
const entities: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' }

function px(style: string, property: string): number | undefined {
  const match = new RegExp('(?:^|;)\\s*' + property + '\\s*:\\s*(-?[\\d.]+)px').exec(style)
  return match ? Number(match[1]) : undefined
}

/** 折叠空白并还原常见实体；空串返回 undefined。 */
function collapseText(raw: string): string | undefined {
  const text = raw.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, entity => entities[entity] ?? entity).replace(/\s+/g, ' ').trim()
  return text ? text : undefined
}

/** 小型 HTML 分词器：只认标签、属性、自闭合与元素的直接文字；属性值内的 > 不会截断标签。 */
export function parseNodeTree(html: string): DesignNode {
  const root: DesignNode = { tag: '#root', depth: -1, children: [], descendants: 0, instances: 0 }
  const stack: DesignNode[] = [root]
  let i = 0
  while (i < html.length) {
    const open = html.indexOf('<', i)
    if (open === -1) break
    if (open > i) {
      const owner = stack[stack.length - 1]!
      const text = silentTags.has(owner.tag) ? undefined : collapseText(html.slice(i, open))
      if (text) owner.text = owner.text ? owner.text + ' ' + text : text
    }
    if (html.startsWith('<!--', open)) { const end = html.indexOf('-->', open); i = end === -1 ? html.length : end + 3; continue }
    if (html.startsWith('<!', open) || html.startsWith('<?', open)) { const end = html.indexOf('>', open); i = end === -1 ? html.length : end + 1; continue }
    let j = open + 1
    const closing = html[j] === '/'
    if (closing) j += 1
    const nameStart = j
    while (j < html.length && /[A-Za-z0-9:-]/.test(html[j]!)) j += 1
    const tag = html.slice(nameStart, j).toLowerCase()
    if (!tag) { i = open + 1; continue }
    // 读取属性直到标签结束，引号内的字符原样跳过。
    let quote = '', attrs = ''
    while (j < html.length) {
      const char = html[j]!
      if (quote) { if (char === quote) quote = ''; attrs += char; j += 1; continue }
      if (char === '"' || char === "'") { quote = char; attrs += char; j += 1; continue }
      if (char === '>') break
      attrs += char; j += 1
    }
    i = j + 1
    if (closing) {
      for (let k = stack.length - 1; k > 0; k -= 1) if (stack[k]!.tag === tag) { stack.length = k; break }
      continue
    }
    const selfClosing = attrs.trimEnd().endsWith('/') || voidTags.has(tag)
    const attribute = (key: string) => new RegExp('(?:^|\\s)' + key + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')').exec(attrs)
    const style = attribute('style')?.[1] ?? attribute('style')?.[2] ?? ''
    const parent = stack[stack.length - 1]!
    const node: DesignNode = {
      tag, id: attribute('data-node-id')?.[1] ?? attribute('data-node-id')?.[2], name: attribute('data-name')?.[1] ?? attribute('data-name')?.[2],
      width: px(style, 'width'), height: px(style, 'height'), left: px(style, 'left'), top: px(style, 'top'),
      src: attribute('src')?.[1] ?? attribute('src')?.[2], style: style || undefined, depth: parent.depth + 1, children: [], descendants: 0, instances: 0,
    }
    if (tag === 'ui-component') {
      const raw = attribute('props')?.[1] ?? attribute('props')?.[2]
      if (raw) node.props = instanceProps(raw)
      const overrides = instanceProps(attribute('text')?.[1] ?? attribute('text')?.[2] ?? '')
      if (overrides) node.instanceText = Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, String(value)]))
    }
    parent.children.push(node)
    for (const ancestor of stack) { ancestor.descendants += 1; if (tag === 'ui-component') ancestor.instances += 1 }
    if (!selfClosing) stack.push(node)
  }
  return root
}

/** ui-component 的 props 属性：MasterGo 组件属性值 JSON，只保留标量；解析失败返回 undefined。 */
function instanceProps(raw: string): Record<string, string | number | boolean> | undefined {
  try {
    const value = JSON.parse(raw.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'"))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const entries = Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string | number | boolean] => ['string', 'number', 'boolean'].includes(typeof entry[1]))
    return entries.length ? Object.fromEntries(entries) : undefined
  } catch (error) { return undefined }
}

/** 收集子树（含自身）里带节点 ID 的组件实例，按文档顺序。 */
export function collectComponents(node: DesignNode): BlockComponent[] {
  const result: BlockComponent[] = []
  const visit = (current: DesignNode) => {
    if (current.tag === 'ui-component' && current.id) result.push({ nodeId: current.id, name: current.name ?? current.tag, width: current.width, height: current.height, left: current.left, top: current.top, props: current.props })
    for (const child of current.children) visit(child)
  }
  visit(node)
  return result
}

/** get_selection_node 头部的「- 节点: 名称 (ID)」行：读取当前选区时由它得知根节点。 */
export function parseSelectionHeader(text: string): { nodeId?: string; name?: string } {
  const match = /^-\s*节点[:：]\s*(.+?)\s*\(([^()\s]+)\)\s*$/m.exec(text)
  return match ? { name: match[1]!.trim(), nodeId: match[2]! } : {}
}

/** get_selection_node 的文本结果：头部摘要之后是「代码内容：」与 HTML；多节点时是 ``` 围栏。 */
export function parseSelectionResult(text: string): string {
  const marker = text.indexOf('代码内容：')
  if (marker !== -1) return text.slice(marker + '代码内容：'.length).trim()
  const fenced = /```html\s*([\s\S]*?)```/.exec(text)
  if (fenced) return fenced[1]!.trim()
  const first = text.indexOf('<')
  return first === -1 ? '' : text.slice(first).trim()
}

/** 返回第一个带 data-node-id 的元素作为设计根。 */
export function designRoot(tree: DesignNode): DesignNode | undefined {
  const queue = [...tree.children]
  while (queue.length) { const node = queue.shift()!; if (node.id) return node; queue.push(...node.children) }
  return undefined
}

export interface SelectOptions { maxDepth?: number; maxBlocks?: number; maxDescendants?: number; maxInstances?: number }
/** 一次预读最多导出的区块数。 */
export const DEFAULT_MAX_BLOCKS = 120

/**
 * 选区块：子树够小（元素 ≤ maxDescendants 且实例 ≤ maxInstances）或已是叶子 / 实例就作为一个导出单元，
 * 否则继续下探；超过 maxBlocks 的进入 pending。阈值按首页实测（商品行 5 张卡导出最长约 110 秒）定。
 */
export function selectBlocks(root: DesignNode, options: SelectOptions = {}): { blocks: Block[]; pending: string[] } {
  // 上限按整页算：每块导出约 2–3 秒，120 块仍在 20 分钟预算内；超出的才进 pending，避免长页面的首屏、顶部等落在审计之外。
  const { maxDepth = 4, maxBlocks = DEFAULT_MAX_BLOCKS, maxDescendants = 24, maxInstances = 6 } = options
  const blocks: Block[] = [], pending: string[] = []
  const visit = (node: DesignNode, depth: number, parentId: string | undefined) => {
    if (!node.id) { for (const child of node.children) visit(child, depth, parentId); return }
    const leaf = node.tag === 'ui-component' || node.children.length === 0
    const small = node.descendants <= maxDescendants && node.instances <= maxInstances
    if (leaf || small || depth >= maxDepth) {
      if (blocks.length >= maxBlocks) pending.push(node.id)
      else blocks.push({ nodeId: node.id, name: node.name ?? node.tag, tag: node.tag, depth, parentId, width: node.width, height: node.height, descendants: node.descendants, instances: node.instances, components: collectComponents(node) })
      return
    }
    for (const child of node.children) visit(child, depth + 1, node.id)
  }
  for (const child of root.children) visit(child, 1, root.id)
  return { blocks, pending }
}

/** 目录名：序号 + 名称 + 节点 ID；节点 ID 里的冒号不能出现在 Windows 目录名中。 */
export function slugFor(index: number, name: string, nodeId: string): string {
  const safe = name.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  return String(index).padStart(2, '0') + '-' + (safe || 'node') + '-' + nodeId.replace(/[^A-Za-z0-9]+/g, '-')
}

/** get_frontend_code 的文本结果：导出文件行与随之落盘的预览图行。 */
export function parseExportResult(text: string): { files: string[]; screenshots: string[]; screenshotFailed: boolean } {
  const files: string[] = [], screenshots: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const exported = /^-\s*\[\d+\]\s+(.+?\.html?)(?:\s*（|\s*\(|\s*$)/i.exec(line)
    if (exported) { files.push(exported[1]!.trim()); continue }
    // 文件名是「图层名_节点ID.扩展名」，图层名里常有空格和括号（「已在队伍（队长视角）」「矩形 26」）：
    // 路径一直取到扩展名为止，扩展名后面必须是行尾或「，约 12 KB」这类说明，不能在名字中间的空格或括号处截断。
    const shot = SHOT_PATH.exec(line)
    // 画布会先写一行说明保存规则的模板（screenshots://{documentId}/{rootId}/…）：带花括号的不是文件。
    if (shot && !exported && !/[{}]/.test(shot[1]!)) screenshots.push(shot[1]!)
  }
  // 本地文件路径排在资源地址前面：调用方取第一个去复制。
  screenshots.sort((a, b) => Number(isAbsolute(b)) - Number(isAbsolute(a)))
  return { files, screenshots, screenshotFailed: /预览图保存失败|截图失败/.test(text) }
}

const SHOT_END = String.raw`\.(?:png|jpe?g|webp)(?=\s*(?:[，,；;（(]|$))`
const SHOT_PATH = new RegExp('(screenshots:\\/\\/.+?' + SHOT_END + '|[A-Za-z]:\\\\.+?' + SHOT_END + '|\\/(?!\\/).+?' + SHOT_END + '|screenshots:\\/\\/\\S+)', 'i')

/** get_screenshot 的文本结果：每个节点一行路径或资源 URI。 */
export function parseScreenshotResult(text: string): string[] {
  return parseExportResult(text).screenshots
}

/** 读取 PNG / JPEG / SVG 的像素尺寸，不引入图像依赖；其余格式返回 undefined。 */
/**
 * 节点整图比节点盒子大时，算出四边各多出多少（稿面 px）。
 * 盒子外的特效是半透明的，盒子里的内容是不透明的：不透明像素的范围和盒子一样大时，它的位置就是盒子在图里的位置；
 * 对不上（内容本身半透明、或内容也伸出了盒子）时按居中算。
 * @param image 解码后的整图。
 * @param width 节点盒子的宽（稿面 px）。
 * @param height 节点盒子的高（稿面 px）。
 * @param scale 截图倍数。
 */
/**
 * 带旋转的位图节点里，哪些导出文件已经是转好的（旋转画进了文件，常常还被父节点裁过）。骨架对这些按外接矩形摆放，其余的是没转过的原图，由 CSS 来转。
 * 画布导出的位图通常已经转好，但清单不一定都标了 flattened；直接读设计数据（Magic）拿到的是原图。所以逐个看文件的宽高比：
 * 对得上转之前的盒子、对不上转之后的外接矩形，才是原图；两头都对得上（转了 180°、正方形）时按读取方式定。
 * @param original 读取方式给的是没处理过的原图（Magic）。
 */
export function turnedBitmaps(assets: readonly Pick<BlockAsset, 'usedBy' | 'kind' | 'width' | 'height' | 'flattened'>[], nodes: ReadonlyMap<string, DesignTreeNode>, original: boolean): Set<string> {
  const turned = new Set<string>()
  for (const asset of assets) {
    if (!asset.usedBy) continue
    if (asset.flattened) { turned.add(asset.usedBy); continue }
    const node = nodes.get(asset.usedBy)
    if (asset.kind !== 'image' || !node?.rotate || !node.natural || !asset.width || !asset.height || !node.natural.height || !node.box.height) continue
    const file = asset.width / asset.height, close = (other: number) => Math.abs(file / other - 1) <= 0.03
    const likeOwn = close(node.natural.width / node.natural.height), likeTurned = close(node.box.width / node.box.height)
    if (!likeOwn || (likeTurned && !original)) turned.add(asset.usedBy)
  }
  return turned
}

export function wholeBleed(image: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }, width: number, height: number, scale = 2): { left: number; top: number; right: number; bottom: number } | undefined {
  const extraX = image.width / scale - width, extraY = image.height / scale - height
  if (extraX < 1 && extraY < 1) return undefined
  let x0 = image.width, y0 = image.height, x1 = -1, y1 = -1
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) if (image.data[(y * image.width + x) * 4 + 3]! >= 200) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  const round = (value: number) => Math.max(0, Math.round(value * 10) / 10)
  const solidWidth = (x1 - x0 + 1) / scale, solidHeight = (y1 - y0 + 1) / scale
  const matched = x1 >= x0 && Math.abs(solidWidth - width) <= Math.max(2, width * 0.03) && Math.abs(solidHeight - height) <= Math.max(2, height * 0.03)
  return matched
    ? { left: round(x0 / scale), top: round(y0 / scale), right: round((image.width - 1 - x1) / scale), bottom: round((image.height - 1 - y1) / scale) }
    : { left: round(extraX / 2), top: round(extraY / 2), right: round(extraX / 2), bottom: round(extraY / 2) }
}

/**
 * 节点伸到页面外面时，画布截出来的图只有页面里面的那部分：图比盒子小，照盒子摆会被拉大。
 * 图的尺寸和「盒子落在页面里的部分」对得上时，返回四边各缩进多少（负的外溢），图片只盖住看得见的那部分。
 * @param box 节点的盒子，clip 页面的盒子（同一坐标系）；width / height 图片折回稿面的尺寸。
 */
export function clippedBleed(box: { x: number; y: number; width: number; height: number }, clip: { x: number; y: number; width: number; height: number }, width: number, height: number): { left: number; top: number; right: number; bottom: number } | undefined {
  const left = Math.max(0, clip.x - box.x), top = Math.max(0, clip.y - box.y), right = Math.max(0, box.x + box.width - (clip.x + clip.width)), bottom = Math.max(0, box.y + box.height - (clip.y + clip.height))
  if (left + right < 1 && top + bottom < 1) return undefined
  const close = (a: number, b: number) => b > 0 && Math.abs(a - b) <= Math.max(2, b * 0.03)
  if (!close(width, box.width - left - right) || !close(height, box.height - top - bottom)) return undefined
  const round = (value: number) => value ? -Math.round(value * 10) / 10 : 0
  return { left: round(left), top: round(top), right: round(right), bottom: round(bottom) }
}

export function imageSize(buffer: Buffer, name = ''): { width: number; height: number } | undefined {
  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue }
      const marker = buffer[offset + 1]!
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) }
      offset += 2 + buffer.readUInt16BE(offset + 2)
    }
    return undefined
  }
  if (/\.svg$/i.test(name) || buffer.subarray(0, 512).toString('utf8').includes('<svg')) {
    const head = buffer.subarray(0, 4096).toString('utf8')
    const width = /\swidth="([\d.]+)/.exec(head)?.[1], height = /\sheight="([\d.]+)/.exec(head)?.[1]
    if (width && height) return { width: Number(width), height: Number(height) }
    const box = /viewBox="[\d.\s-]*?([\d.]+)\s+([\d.]+)"\s*/.exec(head)
    return box ? { width: Number(box[1]), height: Number(box[2]) } : undefined
  }
  return undefined
}

function kindOf(path: string): BlockAsset['kind'] {
  if (/[/\\]asset[/\\]icons[/\\]/.test(path)) return 'icon'
  if (/[/\\]asset[/\\]images[/\\]/.test(path)) return 'image'
  if (/[/\\]asset[/\\]shapes[/\\]/.test(path)) return 'shape'
  return 'other'
}

/** 收集导出 HTML 里的 <img>：src 对应的 CSS 尺寸与同级位置，用于裁切判定。 */
export function collectImages(tree: DesignNode): Map<string, { cssWidth?: number; cssHeight?: number; usedBy?: string; position: 'first' | 'last' | 'middle' | 'only' }> {
  const result = new Map<string, { cssWidth?: number; cssHeight?: number; usedBy?: string; position: 'first' | 'last' | 'middle' | 'only' }>()
  const visit = (node: DesignNode) => {
    const images = node.children.filter(child => child.tag === 'img' && child.src)
    images.forEach((image, index) => {
      const key = image.src!.replace(/^\.\//, '').replaceAll('\\', '/')
      if (result.has(key)) return
      result.set(key, { cssWidth: image.width, cssHeight: image.height, usedBy: image.id ?? node.id, position: images.length === 1 ? 'only' : index === 0 ? 'first' : index === images.length - 1 ? 'last' : 'middle' })
    })
    for (const child of node.children) visit(child)
  }
  visit(tree)
  return result
}

async function listFiles(dir: string): Promise<string[]> {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []; throw error }
  const files: string[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...await listFiles(path))
    else if (entry.isFile()) files.push(path)
  }
  return files
}

/** 导出文本只有在 HTML 和引用素材已真实落盘后才可作为实现依据。 */
async function validateExport(root: string, dir: string, htmlFiles: string[]): Promise<void> {
  if (!htmlFiles.length) throw new Error('导出没有返回 HTML 文件，不能按成功处理')
  const base = await inside(root, dir)
  for (const file of htmlFiles) {
    const path = await inside(root, file), within = relative(base, path)
    if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) throw new Error('导出 HTML 不在当前区块目录内')
    const html = await readOptional(root, file, 4_000_000)
    if (!html?.trim() || !parseNodeTree(html).children.length) throw new Error('导出 HTML 不存在、为空或没有可读取的节点')
    const references = new Set<string>()
    for (const [, attributes] of html.matchAll(/<(?:img|image|source|use)\b([^>]*)>/gi)) {
      for (const [, quoted, single] of attributes!.matchAll(/(?:src|href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) references.add(quoted ?? single ?? '')
    }
    for (const [, quoted, single, plain] of html.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)/gi)) references.add(quoted ?? single ?? plain ?? '')
    // 文件名里可以有括号（「圣诞终稿5)-拷贝-53-580.jpg」）：优先取到素材扩展名为止，取不到扩展名时才在右括号处停下。
    for (const match of html.matchAll(/(?:\.\/)?asset\/(?:images|icons|shapes)\/(?:[^"'<>\s]*?\.(?:png|jpe?g|webp|gif|svg|avif)(?![\w.-])|[^"'<>\s)]+)/gi)) references.add(match[0])
    for (const raw of references) {
      const reference = raw.replace(/&amp;/g, '&').trim()
      if (!reference || reference.startsWith('#') || reference.startsWith('data:')) continue
      if (/^(?:[A-Za-z]+:|\/\/)/.test(reference)) throw new Error('导出素材仍为远程或临时地址，请通过 MasterGo MCP 重新导出落盘')
      const clean = decodeURIComponent(reference.split(/[?#]/)[0]!)
      const asset = await inside(root, relative(root, resolve(dirname(path), clean)))
      const assetWithin = relative(base, asset)
      if (assetWithin === '..' || assetWithin.startsWith('..' + sep) || isAbsolute(assetWithin)) throw new Error('引用素材不在当前区块导出目录内')
      const info = await stat(asset)
      if (!info.isFile() || info.size === 0 || info.size > 32_000_000) throw new Error('导出素材为空、不是文件或超过大小上限')
    }
  }
}

/** 扫描一个区块目录：素材像素尺寸对照导出 HTML 的 CSS 尺寸，标出被画布裁掉一侧的图。 */
export async function scanAssets(root: string, dir: string, htmlFiles: string[], context?: DesignNode): Promise<BlockAsset[]> {
  await validateExport(root, dir, htmlFiles)
  const images = new Map<string, ReturnType<typeof collectImages> extends Map<string, infer V> ? V : never>()
  // 认已裁切位图要知道图片节点的祖先：先看设计稿根结构（祖先最全），再看区块自己的导出结构（实例内部节点只在这里展开）。
  const trees: DesignNode[] = context ? [context] : []
  for (const file of htmlFiles) {
    const html = await readOptional(root, file, 4_000_000)
    if (html === null) throw new Error('导出 HTML 已不可读取')
    const tree = parseNodeTree(html)
    trees.push(tree)
    for (const [key, value] of collectImages(tree)) if (!images.has(key)) images.set(key, value)
  }
  const base = await inside(root, dir)
  const assets: BlockAsset[] = []
  for (const file of await listFiles(join(base, 'asset'))) {
    const relativeToBlock = relative(base, file).split(sep).join('/')
    const info = await stat(file)
    if (info.size === 0 || info.size > 32_000_000) throw new Error('导出素材为空或超过大小上限：' + relativeToBlock)
    const size = imageSize(await readFile(file), file)
    const usage = images.get(relativeToBlock)
    const asset: BlockAsset = { path: (dir + '/' + relativeToBlock).replaceAll('\\', '/'), kind: kindOf(file), width: size?.width, height: size?.height, cssWidth: usage?.cssWidth, cssHeight: usage?.cssHeight, usedBy: usage?.usedBy }
    // 文件像素与「图片盒子被祖先裁切后的可见区」一致：导出的是已经裁好（转好）的结果，不是被裁掉半幅，也不是缩略图。
    if (asset.kind === 'image' && size && usage?.usedBy) asset.flattened = flattenedRegion(size, usage.usedBy, trees, /\.png$/i.test(file) ? await readFile(file) : undefined)
    if (asset.flattened) { assets.push(asset); continue }
    if (asset.kind === 'image' && size && usage?.cssWidth && size.width + 1 < usage.cssWidth) asset.clipped = usage.position === 'first' ? 'left' : usage.position === 'last' ? 'right' : 'unknown'
    // 位图像素明显小于稿面盒子（任一边不足 90%）：画布裁切或缩略图，记录比例供补导出与拉伸检查。
    if (asset.kind === 'image' && size && usage?.cssWidth && usage.cssHeight) {
      const ratio = Math.min(size.width / usage.cssWidth, size.height / usage.cssHeight)
      if (ratio < 0.9) asset.partial = Math.round(ratio * 100) / 100
    }
    assets.push(asset)
  }
  return assets.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * 判断一张导出位图是不是「已裁切合成」的结果：文件像素与图片节点自己的盒子不一致，却与它被某层祖先裁切后的可见区一致。
 * @param trees 依次查找的导出结构：设计稿根结构在前，区块导出结构在后。
 * @param png 文件是 PNG 时传入内容，用来判断不透明度是否已经画进透明通道。
 */
export function flattenedRegion(size: { width: number; height: number }, nodeId: string, trees: readonly DesignNode[], png?: Buffer): BlockAsset['flattened'] {
  const close = (actual: number, expected: number) => Math.abs(actual - expected) <= Math.max(4, expected * 0.04)
  for (const tree of trees) {
    const placed = placeTree(tree).get(nodeId)
    if (!placed?.box || placed.node.tag !== 'img' || placed.node.width === undefined || placed.node.height === undefined) continue
    // 文件与未变换的盒子一致：原样导出，照样式写就对。
    if (Math.abs(size.width - placed.node.width) <= 1.5 && Math.abs(size.height - placed.node.height) <= 1.5) return undefined
    const distance = (box: { width: number; height: number }) => Math.abs(size.width - box.width) + Math.abs(size.height - box.height)
    const best = visibleRegions(placed).filter(region => close(size.width, region.box.width) && close(size.height, region.box.height)).sort((a, b) => distance(a.box) - distance(b.box))[0]
    if (!best?.basis.origin) continue
    const opacity = Number(styleProperty(placed.node.style ?? '', 'opacity'))
    let opacityBaked = false
    if (png && Number.isFinite(opacity) && opacity > 0 && opacity < 1) {
      try { const image = decodePng(png); let max = 0; for (let i = 3; i < image.data.length; i += 4) if (image.data[i]! > max) max = image.data[i]!; opacityBaked = max <= Math.round(opacity * 255) + 3 }
      catch (error) { /* 解不开的 PNG 不下结论 */ }
    }
    const round1 = (value: number) => Math.round(value * 10) / 10
    return { basis: best.basis.node.id!, left: round1(best.box.x - best.basis.origin.x), top: round1(best.box.y - best.basis.origin.y), width: size.width, height: size.height, clippedBy: best.clip.node.id!, ...(placed.rotate !== undefined ? { rotated: true as const } : {}), ...(opacityBaked ? { opacityBaked: true as const } : {}) }
  }
  return undefined
}

/**
 * 已裁切合成的位图：把规格表里对应图片节点的几何改成可见区（相对 basis 节点），去掉已经画进文件的旋转与不透明度。
 * 导出样式里的原始几何留着只会让实现和审计一起按错的值走。
 */
export function applyFlattened(spec: NodeSpec[], assets: readonly BlockAsset[]): void {
  for (const asset of assets) {
    const region = asset.flattened, node = region && spec.find(item => item.id === asset.usedBy)
    if (!region || !node) continue
    node.flattened = true
    node.width = region.width; node.height = region.height
    // 位置只在规格的父节点就是摆放基准时改写；区块根没有父节点，位置由整页结构决定。
    if (node.parent === region.basis) { node.left = region.left; node.top = region.top }
    else { delete node.left; delete node.top }
    delete node.anchor
    if (region.rotated) delete node.rotate
    if (region.opacityBaked) delete node.opacity
  }
}

/** 原子写入：先写临时文件再改名，照 storage.ts 的做法。 */
export async function writeJsonAtomic(root: string, path: string, value: object): Promise<void> {
  const target = join(root, path)
  await mkdir(join(target, '..'), { recursive: true })
  const temp = join(root, path + '.' + randomUUID() + '.tmp')
  try { await writeFile(temp, JSON.stringify(value, null, 2) + '\n', 'utf8'); await rename(temp, target) }
  finally { await rm(temp, { force: true }) }
}

/** 实现清单骨架：区块表留出「Reborn 对应」列，由模型填写；已有文件不覆盖。预览地址与剩余差异由审计阶段使用。 */
export function checklistSkeleton(manifest: Manifest): string {
  const rows = manifest.blocks.map(block => '| ' + [block.nodeId, block.name, (block.width ?? '?') + '×' + (block.height ?? '?'), block.html ?? '—', block.screenshot?.path ?? '—', String(block.assets.length) + (block.assets.some(asset => asset.clipped) ? '（含裁切）' : ''), block.status, ''].join(' | ') + ' |')
  return [
    '# 首页实现清单（MasterGo ' + manifest.source.nodeId + '）', '',
    '- 设计稿：文件 `' + manifest.source.fileId + '` / 页面 `' + manifest.source.pageId + '` / 节点 `' + manifest.source.nodeId + '`「' + manifest.root.name + '」' + (manifest.root.width && manifest.root.height ? '，画布 ' + manifest.root.width + '×' + manifest.root.height : ''),
    '- 预读产物：`' + MANIFEST_PATH + '`（区块、素材、预览图路径、节点规格），导出目录 `' + EXPORT_DIR + '/`',
    ...(manifest.collection ? ['- 链接指向的「' + manifest.collection.name + '」（' + manifest.collection.nodeId + '）是放着 ' + manifest.collection.artboards.length + ' 块画板的容器，不是一张页面：取「' + (manifest.collection.artboards.find(board => board.role === 'base')?.name ?? manifest.collection.base) + '」（' + manifest.collection.base + '）作默认态' + (manifest.collection.chosenBy === 'first' ? '（需求里没有点名，取第一块页面画板）' : '') + '；同宽的 ' + manifest.collection.artboards.filter(board => board.role === 'state').length + ' 块作为状态帧，其余 ' + manifest.collection.artboards.filter(board => board.role === 'extra').length + ' 块较小的画板没有读取'] : []),
    '- 预览地址：（实现后填写页面的本机地址，如 http://localhost:3000/；用浏览器实际打开、执行交互并截图，再调用 design_review(stage=verify) 登记证据）', '',
    '## 一、区块 → 组件映射（模型填写最后一列）', '',
    '| 节点 | 名称 | 尺寸 | 导出 HTML | 预览图 | 素材 | 状态 | Reborn 对应 |', '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows, '',
    '## 二、素材待补', '',
    ...manifest.blocks.flatMap(block => block.assets.filter(asset => asset.clipped).map(asset => '- ' + asset.path + '：画布裁掉了' + (asset.clipped === 'left' ? '左' : asset.clipped === 'right' ? '右' : '一') + '侧，只有 ' + asset.width + '×' + asset.height + '（稿面 ' + asset.cssWidth + '×' + asset.cssHeight + '）')),
    ...manifest.blocks.flatMap(block => block.assets.filter(asset => asset.partial !== undefined).map(asset => '- ' + asset.path + '：导出只有 ' + asset.width + '×' + asset.height + '（稿面 ' + asset.cssWidth + '×' + asset.cssHeight + '，' + Math.round((asset.partial ?? 0) * 100) + '%）' + (asset.fullImage ? '，已按节点补导出全图 ' + asset.fullImage + '（' + asset.fullWidth + '×' + asset.fullHeight + '），实现时用全图' : asset.scaledByDesign ? '，' + asset.recovery : '，' + (asset.recovery ?? '未补导出') + '；不得用 cover 拉伸，按稿面位置用 object-fit: none'))),
    ...manifest.blocks.flatMap(block => block.assets.filter(asset => asset.flattened).map(asset => '- ' + asset.path + '：导出文件已是裁切' + (asset.flattened!.rotated ? '并旋转' : '') + '后的可见区 ' + asset.width + '×' + asset.height + '（导出样式仍写原始几何 ' + asset.cssWidth + '×' + asset.cssHeight + '）。按 left ' + asset.flattened!.left + ' / top ' + asset.flattened!.top + '、' + asset.flattened!.width + '×' + asset.flattened!.height + '（相对 ' + asset.flattened!.basis + '）摆放，不旋转、不放大' + (asset.flattened!.opacityBaked ? '，不透明度已在文件里，不再写 opacity' : ''))),
    ...(manifest.pending.length ? ['- 未导出的节点：' + manifest.pending.join('、')] : []), '',
    '## 三、与稿面 / 组件的已知差异', '', '（实现时填写）', '',
    ...(manifest.anomalies?.length ? [
      '### 数据异常（预读认出的导出缺口，逐条处理并在行尾写明处理方式）', '',
      ...manifest.anomalies.map(anomaly => '- [' + anomaly.kind + '] ' + anomaly.nodeId + '：' + anomaly.detail + '。处理：' + anomaly.fix + (anomaly.wholeImage ? '（' + (anomaly.wholeImage === 'recommended' ? '应当' : '可以') + '用节点整图' + (manifest.wholeImages?.find(item => item.nodeId === anomaly.nodeId)?.image ? ' ' + manifest.wholeImages!.find(item => item.nodeId === anomaly.nodeId)!.image : '') + '）' : '')), '',
    ] : []),
    '## 四、剩余差异', '', '（实际浏览器对照后仍未消除的差异：节点、字段、设计值、实际值与原因；verify 只登记证据，不自动判断像素一致性）', '',
    '## 五、待映射组件', '', '（预读后由工作室按 docs/design/component-map.json 填写：未命中映射表的实例名在此登记，实现时写明所选组件并补进映射表）', '',
    ...(manifest.frames?.length ? [
      '## 六、状态帧与交互', '',
      ...manifest.frames.map(frame => '- ' + frame.state + '：' + (frame.scope === 'node' ? '节点「' + frame.name + '」的另一个状态（对应默认态里的 ' + frame.baseNodeId + '）' : frame.scope === 'overlay' ? '新增内容「' + frame.name + '」（默认态里没有，如弹层、下拉面板）' : '画板「' + frame.name + '」') + '（' + frame.nodeId + '），结构 ' + (frame.html ?? '—') + '，与默认态差异 ' + (manifest.stateDeltas ?? []).filter(delta => delta.frame === frame.nodeId).length + ' 项，新增节点导出 ' + frame.exports.length + ' 个，状态 ' + frame.status + (frame.error ? '（' + frame.error + '）' : '')),
      '- 交互规范：`docs/design/interactions.yaml`（trigger / response 为空的条目待补；实现时在对应元素加 data-design="<id>"）', '',
    ] : []),
    ...(stateSection(collectStates(manifest)) ? ['## 七、状态样式表', '', stateSection(collectStates(manifest)), ''] : []),
  ].join('\n')
}

/** 预读过程调用的宿主能力：工具执行、计时与等待可替换，便于测试。 */
export interface ReaderHost {
  execute(input: ToolCallInput): Promise<ToolCallOutcome>
  agent?: DesignAgent
  rootCallId?: string
  parent?: symbol
  signal: AbortSignal
  now?: () => number
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

export interface PreReadInput {
  /** 工作室的实现流程需要先取得原图。只读调用方仍可仅请求结构。 */
  visualFirst?: boolean
  root: string
  /** 本次任务的基础单位：页面骨架里的尺寸按它写（rpx 稿的换算系数在 factor）。缺省按 px。 */
  unit?: { unit: string; factor?: number }
  /** nodeId 缺省时读取 MasterGo 当前选区，根节点 ID 从返回头部取得。 */
  target: { fileId: string; pageId: string; nodeId?: string }
  /** 总预算（毫秒），超出后剩余区块记为 skipped。 */
  budgetMs?: number
  select?: SelectOptions
  /** 变量接口只读取活动文档；跨文件定位节点时关闭，避免混入其他稿件变量。 */
  readVariables?: boolean
  /** 同一文件里的其他状态（请求里第二条起的链接）：整页的状态画板，或某个节点 / 组件的另一个状态；逐个读取结构并与基础帧比较。label 是需求里写明的状态名。 */
  frames?: { pageId: string; nodeId: string; label?: string }[]
  /** 用户需求原文：根节点是多画板容器时，用它找被点名的画板。 */
  request?: string
  /** 内部使用：已识别出多画板容器并改以其中一块画板为根重新预读时带上，写进清单。 */
  collection?: Collection
  /**
   * 第二条几何通道：返回节点 ID → 整页绝对盒子（Magic 区块清单）。导出结构里缺失或写偏的位置按它纠正。
   * 没配置、读不到或抛错都只是少了这层校正，不影响预读。
   */
  geometry?: (rootId: string) => Promise<GeometryMap | undefined>
  /**
   * 整份设计数据：返回 MasterGo 节点数据接口的原始结果。有它时每个节点的盒子、文字描边、蒙版、翻转都按它来，
   * 并写出精简设计树文件；读不到时退回 geometry（只有区块坐标），再读不到就只用导出结构。
   */
  dsl?: (rootId: string) => Promise<RawDsl | undefined>
  /**
   * 合成装饰背景图：在浏览器里打开骨架预览页（url），把各组图层截成透明底的图。
   * 宿主有浏览器时才给；不给或抛错，骨架里的装饰图层照旧逐层摆放。
   */
  backdrops?: (preview: { url: string; width: number }, groups: readonly BackdropGroup[]) => Promise<BackdropCapture[]>
  /**
   * 骨架快照：在浏览器里打开骨架预览页（url），截整页图并量出各节点的盒子。骨架自检用它和画布的整页截图比。
   * 宿主有浏览器时才给；不给、返回 undefined 或抛错，都不做自检。
   */
  snapshot?: (preview: { url: string; width: number }) => Promise<SkeletonSnapshot | undefined>
  /** 项目里已用 @font-face 声明的字体族：用这些字体的文字不算缺字体。 */
  declaredFonts?: readonly string[]
  /** 用户在需求里点名要整体出图的节点（节点 ID 或图层名）：无论工作室自己怎么判断，都按节点导出整图。 */
  wholeImageNodes?: readonly string[]
  /** 骨架按哪个技术栈写；不给时是 Vue + Tailwind。单页 HTML 不经过构建，单位固定用 px。 */
  stack?: StackId
  /** 需求里的「切图 <稿面节点>：<来源>」：设计稿之外的切图各自对应哪个节点（requestedSlices 解析）。 */
  externalSlices?: readonly SliceRequest[]
  /**
   * 读取方式是 Magic：host.execute 是虚拟画布（magicCanvas.ts），导出结构由设计数据合成。给出它时预读按合成结构对待
   * ——不做位置与蒙版的交叉校验，原图不算裁切或缩略图——并在结束时调用它取这次读取的概况写进清单。
   */
  magic?: () => Promise<MagicSummary>
}

/** 需求里的「整图 <节点名或节点 ID>」：用户点名某个元素整体出图。一行可以写多个，用顿号、逗号或空格隔开节点 ID。 */
export function requestedWholeImages(request: string): string[] {
  const names: string[] = []
  for (const [, body] of request.matchAll(/(?:整图|整張圖|整体出图|whole\s*image)\s*[:：]?\s*([^\n。；;]+)/gi)) {
    for (const part of body!.split(/[、，,]|\s+(?=\d+:\d)/)) {
      const name = part.trim().replace(/^[「“"']|[」”"']$/g, '').replace(/^https:\/\/\S+$/, '')
      if (name && name.length <= 64 && !/^(?:优先|優先|实现|實現|处理)/.test(name)) names.push(name)
    }
  }
  return [...new Set(names)]
}

/** 把 MasterGo 落盘的预览图复制进区块目录，模型与验收脚本按项目相对路径读取；资源 URI 或不存在的路径只记录来源。 */
export async function localizeScreenshot(root: string, dir: string, source: string): Promise<{ path?: string; source: string; status: 'ok' | 'missing' }> {
  if (!isAbsolute(source) || !/\.(?:png|jpe?g|webp)$/i.test(source)) return { source, status: 'missing' }
  try {
    const extension = source.slice(source.lastIndexOf('.')).toLowerCase()
    const target = join(root, dir, 'preview' + extension)
    if (!(await stat(source)).isFile()) return { source, status: 'missing' }
    if (resolve(source) !== resolve(target)) await copyFile(source, target)
    return { path: (dir + '/preview' + extension).replaceAll('\\', '/'), source, status: 'ok' }
  } catch (error) { return { source, status: 'missing' } }
}

export type PreReadResult = { ok: true; manifest: Manifest } | { ok: false; phase: 'root' | 'reference' | 'aborted' | 'design-data'; issue: string }

/** 读设计数据时的报错是不是令牌或权限问题：这类问题换个时间重试也不会好，要用户去处理。 */
export function authorizationFailure(message: string): boolean {
  return /HTTP 40[13]\b|令牌无效|没有填写 MasterGo 个人访问令牌|没有这个文件的权限/.test(message)
}

/** 单请求超时：MasterGo 服务端 120 秒即回 timeout，本地留 150 秒等它返回，客户端上限 180 秒。 */
export const CALL_TIMEOUT_MS = 150_000
/** 服务端处理超时请求仍占着画布队列，下一请求至少距上次发起 125 秒。 */
export const SERVER_COOLDOWN_MS = 125_000

class CanvasReader {
  calls = 0
  private lastStart = 0
  constructor(private readonly host: ReaderHost, private readonly root: string) {}
  private now(): number { return (this.host.now ?? Date.now)() }
  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return
    if (this.host.sleep) return this.host.sleep(ms, this.host.signal)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.host.signal.removeEventListener('abort', abort); resolve() }, ms)
      const abort = () => { clearTimeout(timer); reject(this.host.signal.reason instanceof Error ? this.host.signal.reason : new Error('预读已取消')) }
      this.host.signal.addEventListener('abort', abort, { once: true })
    })
  }
  /** 一次画布请求：上一请求超时后先等服务端空闲，失败时抛出带 timeout 标记的错误。 */
  async call(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<string> {
    this.host.signal.throwIfAborted()
    const since = this.now() - this.lastStart
    if (this.lastTimedOut && since < SERVER_COOLDOWN_MS) await this.sleep(SERVER_COOLDOWN_MS - since)
    this.lastStart = this.now(); this.calls += 1
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
    const onAbort = () => controller.abort(this.host.signal.reason)
    this.host.signal.addEventListener('abort', onAbort, { once: true })
    try {
      const outcome = await this.host.execute({ callId: 'design-' + randomUUID(), rootCallId: this.host.rootCallId, name: 'mcp__design_mastergo__' + tool, arguments: { projectDir: this.root, ...args }, agent: this.host.agent, parent: this.host.parent, signal: controller.signal })
      const text = (outcome.content ?? []).map(block => block.text ?? '').join('\n') || (typeof outcome.value === 'string' ? outcome.value : '')
      if (outcome.isError) throw new Error(outcome.error?.message || text || tool + ' 调用失败')
      this.lastTimedOut = false
      return text
    } catch (error) {
      this.host.signal.throwIfAborted()
      const message = error instanceof Error ? error.message : String(error)
      this.lastTimedOut = /timeout|timed out|超时/i.test(message) || controller.signal.aborted
      throw new Error(this.lastTimedOut ? 'timeout: ' + message : message)
    } finally { clearTimeout(timer); this.host.signal.removeEventListener('abort', onAbort) }
  }
  private lastTimedOut = false
}

const isTimeout = (error: unknown) => error instanceof Error && error.message.startsWith('timeout')
const isConflict = (error: unknown) => error instanceof Error && /冲突|conflict/i.test(error.message)

/** Vibe 1.0.32 的目标参数支持 goto 链接，由适配器解析文件、页面和节点路由。 */
function routedNode(nodeId: string, target: PreReadInput['target']): string {
  if (!target.fileId) return nodeId
  const url = new URL('https://mastergo.com/goto')
  url.searchParams.set('file', target.fileId)
  if (target.pageId) url.searchParams.set('page_id', target.pageId)
  url.searchParams.set('layer_id', nodeId)
  return url.href
}

/**
 * 预读全流程：根节点结构 → 按区块导出（失败的大区块拆成子节点再试）→ 变量 → 扫描素材 → 写 manifest 与清单骨架。
 * @returns 成功时返回 manifest；根节点读不到时返回失败原因，不写任何文件。
 */
export async function preRead(host: ReaderHost, input: PreReadInput): Promise<PreReadResult> {
  const reader = new CanvasReader(host, input.root)
  const startedAt = new Date().toISOString(), started = (host.now ?? Date.now)()
  const budget = input.budgetMs ?? 20 * 60_000
  const remainingBudget = () => budget - ((host.now ?? Date.now)() - started)
  const rootDir = EXPORT_DIR + '/' + slugFor(0, 'root', input.target.nodeId ?? 'selection')
  const visual = input.visualFirst ? await prepareVisual(reader, input, rootDir, remainingBudget) : undefined
  if (host.signal.aborted) return { ok: false, phase: 'aborted', issue: '预读已取消' }
  if (visual && !visual.plan) {
    return { ok: false, phase: 'reference', issue: visual.shot.note + '。尚未读取节点结构，请确认已打开该文件和页面或已开通图层渲染。' }
  }
  let rootHtml = '', header: { nodeId?: string; name?: string } = {}
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const text = await reader.call('get_selection_node', input.target.nodeId ? { targetNodeId: routedNode(input.target.nodeId, input.target) } : {}, CALL_TIMEOUT_MS)
      rootHtml = parseSelectionResult(text); header = parseSelectionHeader(text); break
    } catch (error) {
      if (host.signal.aborted) return { ok: false, phase: 'aborted', issue: '预读已取消' }
      if (attempt === 1 || !isTimeout(error)) return { ok: false, phase: 'root', issue: '读取设计稿根节点失败：' + (error instanceof Error ? error.message : String(error)) + (input.magic ? '。请确认设置里的个人访问令牌对这个文件有权限、链接里的 layer_id 指向一个画板或容器后重试。' : '。请在 MasterGo 桌面端打开该文件和页面并选中该图层后重试。') }
    }
  }
  const tree = parseNodeTree(rootHtml), rootNode = designRoot(tree)
  if (!rootNode?.id) return { ok: false, phase: 'root', issue: '设计稿根节点没有返回可解析的结构，请确认链接中的 layer_id 指向一个画板或容器，或在画布中选中一个画板。' }
  if (input.target.nodeId && header.nodeId && header.nodeId !== input.target.nodeId && rootNode.id !== input.target.nodeId) return { ok: false, phase: 'root', issue: '画布返回的节点 ' + header.nodeId + ' 与链接中的 ' + input.target.nodeId + ' 不一致，请在 MasterGo 中打开链接对应的文件和页面后重试。' }
  // 选中的是一个放着多块画板的容器：它不是一张页面。改以其中一块画板为根重新预读，同宽的其它画板作为状态帧，
  // 清单的来源仍记原来的节点（复用清单时按它匹配）。
  const collection = input.collection ? undefined : artboardCollection(rootNode, input.request)
  if (collection) {
    const given = input.frames ?? []
    const auto = collection.artboards.filter(board => board.role === 'state' && !given.some(frame => frame.nodeId === board.nodeId)).map(board => ({ pageId: input.target.pageId, nodeId: board.nodeId, label: board.name }))
    return preRead(host, { ...input, target: { ...input.target, nodeId: collection.base }, frames: [...given.filter(frame => frame.nodeId !== collection.base), ...auto], collection: { ...collection, nodeId: collection.nodeId || input.target.nodeId || header.nodeId || rootNode.id } })
  }
  const source = { fileId: input.target.fileId, pageId: input.target.pageId, nodeId: input.collection?.nodeId || (input.target.nodeId ?? header.nodeId ?? rootNode.id) }
  await mkdir(join(input.root, rootDir), { recursive: true })
  await writeFile(join(input.root, rootDir, 'root.html'), rootHtml, 'utf8')
  // 状态帧：先读各帧结构并与基础帧比较（每帧一次请求），新增节点等基础区块导出完再导出。
  const frames = input.frames?.length ? await readFrameRoots(reader, host, input, rootNode, remainingBudget) : undefined
  // 整份设计数据放在区块导出之前读：页面骨架、文档流布局、遮罩与压平图的校正全靠它。
  // 令牌无效或没有文件权限时直接停下——没有它只能照导出的绝对定位抄，还原出来全是定位和写死的高度，白跑十几分钟导出也没用。
  let geometry: GeometryMap | undefined, geometryState: Manifest['geometry'], design: ReturnType<typeof designTree> | undefined
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200)
  if (input.dsl) {
    try {
      const raw = await input.dsl(rootNode.id)
      if (raw) { design = designTree(raw); geometry = treeBoxes(design.nodes); geometryState = { source: 'magic', status: 'ok', nodes: design.total, detail: 'dsl' } }
      else geometryState = { source: 'magic', status: 'unavailable', note: '没有返回设计数据' }
    } catch (error) {
      if (host.signal.aborted) throw error
      const note = reason(error)
      if (authorizationFailure(note)) return { ok: false, phase: 'design-data', issue: '读取完整设计数据失败：' + note + '。设置里的 MasterGo 个人访问令牌读不了文件 ' + (input.target.fileId ?? '（当前文件）') + '：令牌过期、被撤销，或令牌所属账号没有这个团队文件的权限。没有设计数据，工作室生成不了页面骨架和文档流布局，遮罩与压平的切图也校正不了，照导出还原出来会全是绝对定位和写死的高度，所以这次先停下。请在 MasterGo 的个人设置里重新生成令牌（确认账号能打开这个文件），填进设计工作室设置后重新读取。' }
      geometryState = { source: 'magic', status: 'unavailable', note }
    }
  }
  const flexibleRows = visual?.plan ? await compareVisual(input.root, visual.plan, visual.draft, rootNode, design?.root) : undefined
  const { blocks, pending } = selectBlocks(rootNode, input.select)
  const records: BlockRecord[] = []
  const exportBlock = async (block: Block, index: number, split: number): Promise<void> => {
    const dir = EXPORT_DIR + '/' + slugFor(index, block.name, block.nodeId)
    const record: BlockRecord = { ...block, index, dir, assets: [], status: 'skipped', durationMs: 0 }
    records.push(record)
    const elapsed = (host.now ?? Date.now)() - started
    if (elapsed >= budget) { record.error = '超出预读预算'; return }
    const begin = (host.now ?? Date.now)()
    try {
      const result = parseExportResult(await reader.call('get_frontend_code', { targetNodeIds: [routedNode(block.nodeId, input.target)], frontendFramework: 'html', writeToFile: true, outDir: dir }, CALL_TIMEOUT_MS))
      const files = result.files.map(file => relative(input.root, isAbsolute(file) ? file : resolve(input.root, file)).split(sep).join('/'))
      await validateExport(input.root, dir, files)
      record.html = files[0]
      record.screenshot = result.screenshots[0] ? await localizeScreenshot(input.root, dir, result.screenshots[0]) : { status: result.screenshotFailed ? 'failed' : 'missing' }
      record.status = 'ok'
    } catch (error) {
      if (host.signal.aborted) throw error
      record.status = isTimeout(error) ? 'timeout' : 'error'
      record.error = error instanceof Error ? error.message : String(error)
      // 大区块超时或素材路径冲突：拆成有节点 ID 的子节点逐个导出，最多拆两层。
      const node = findNode(rootNode, block.nodeId)
      const children = node?.children.filter(child => child.id) ?? []
      if (split < 2 && children.length > 1 && (isTimeout(error) || isConflict(error))) {
        record.error += '；已拆成 ' + children.length + ' 个子节点导出'
        for (const child of children) await exportBlock({ nodeId: child.id!, name: child.name ?? child.tag, tag: child.tag, depth: block.depth + 1, parentId: block.nodeId, width: child.width, height: child.height, descendants: child.descendants, instances: child.instances, components: collectComponents(child) }, records.length, split + 1)
      }
    } finally { record.durationMs = (host.now ?? Date.now)() - begin }
    if (record.status === 'ok' && !record.screenshot?.path && block.nodeId === rootNode.id && visual?.shot.status === 'ok') record.screenshot = { path: visual.shot.path, status: 'ok' }
    if (record.status === 'ok' && record.screenshot?.status !== 'ok') {
      try { const shots = parseScreenshotResult(await reader.call('get_screenshot', { targetNodeId: routedNode(block.nodeId, input.target), scale: 1 }, 90_000)); if (shots[0]) record.screenshot = await localizeScreenshot(input.root, dir, shots[0]) }
      catch (error) { if (host.signal.aborted) throw error; record.screenshot = { status: 'failed' } }
    }
    if (record.status === 'ok') {
      try { record.assets = await scanAssets(input.root, dir, record.html ? [record.html] : [], rootNode) }
      catch (error) { record.status = 'error'; record.error = '素材扫描失败：' + (error instanceof Error ? error.message : String(error)) }
      // 合成结构里的位图是图片填充的原图：比稿面盒子窄不是被画布裁掉了半幅，比盒子小是设计稿自己把它放大了。
      if (input.magic) for (const asset of record.assets) {
        delete asset.clipped
        if (asset.partial !== undefined) { asset.scaledByDesign = true; asset.recovery = '这是图片填充的原图（' + asset.width + '×' + asset.height + '），设计稿把它放大到稿面尺寸，实现时同样按 cover 放大即可' }
      }
      try { record.spec = record.html ? await readSpec(input.root, record.html) : undefined; if (record.spec) applyFlattened(record.spec, record.assets) }
      catch (error) { record.status = 'error'; record.error = '规格抽取失败：' + (error instanceof Error ? error.message : String(error)) }
      if (record.status === 'ok' && !input.magic) await recoverPartialAssets(reader, host, input, record, remainingBudget, recoveries)
      if (record.status === 'ok' && !input.magic) await sharpenAssets(reader, host, input, record, remainingBudget, sharpens)
    }
  }
  const recoveries = { left: MAX_RECOVERIES }
  const sharpens = { left: MAX_SHARPEN }
  for (const [index, block] of blocks.entries()) await exportBlock(block, index + 1, 0)
  if (frames) await exportFrameAdditions(reader, host, input, frames, remainingBudget)
  let variables: Manifest['variables'] = { status: 'skipped', ...(input.magic ? { summary: '读取方式是 Magic，没有读取变量：颜色与字号按规格表与设计树取值' } : input.readVariables === false ? { summary: '当前活动画布与目标文件不同，变量接口无法指定文件，已跳过以免混入其他文档变量' } : {}) }
  if (input.readVariables !== false) {
    try { const text = await reader.call('get_variables', {}, 60_000); variables = { status: 'ok', summary: text.replace(/\s+/g, ' ').slice(0, 300) } }
    catch (error) { if (host.signal.aborted) throw error; variables = { status: isTimeout(error) ? 'timeout' : 'error', summary: error instanceof Error ? error.message.slice(0, 300) : undefined } }
  }
  const signals = await readSignals(input.root, rootNode, records)
  // 数据异常：导出结构自身能判断的先判断；有第二条几何通道时再用它纠正缺失与写偏的位置。
  if (!geometry && input.geometry) {
    const earlier = geometryState?.note
    try { geometry = await input.geometry(rootNode.id); geometryState = geometry ? { source: 'magic', status: 'ok', nodes: geometry.size, detail: 'sections', ...(earlier ? { note: '整份设计数据没有读到（' + earlier + '），只用了区块坐标' } : {}) } : { source: 'magic', status: 'unavailable', note: earlier ?? '没有返回区块坐标' } }
    catch (error) { if (host.signal.aborted) throw error; geometryState = { source: 'magic', status: 'unavailable', note: reason(error) } }
  }
  const trees = await blockTrees(input.root, records)
  const anomalies = detectAnomalies({ root: rootNode, blocks: records.map(record => ({ nodeId: record.nodeId, tree: trees.get(record.nodeId), assets: record.assets })), geometry, declaredFonts: input.declaredFonts, tree: design?.nodes, synthetic: !!input.magic })
  applyPlacements(records, anomalies)
  // 设计数据里有、导出结构里没有的字段并进规格表：整页盒子、文字描边、描边对齐、蒙版、翻转。
  if (design) mergeTreeIntoSpec(records.map(record => record.spec), design.nodes)
  // 语义别名：有设计数据时在整棵设计树上起名；没有时用导出结构（各区块展开后的结构接回根结构）。
  const aliasMap = design ? aliasTree(sourceFromTree(design.root)) : aliasTree(sourceFromExport(assembleTree(rootNode, trees), placeTree(rootNode)))
  for (const record of records) { const alias = aliasMap.get(record.nodeId); if (alias) record.alias = alias.alias }
  for (const anomaly of anomalies) { const alias = aliasMap.get(anomaly.nodeId); if (alias) anomaly.alias = alias.alias }
  const wholeImages = await captureWholeImages(reader, host, input, records, anomalies, trees, rootNode, remainingBudget, aliasMap, design)
  // 设计稿之外的切图：用户指定了对应关系的，取图落盘。整张替换的走节点整图这条通道（骨架、切图清单、比对都认它），
  // 同一个节点原来建议的整图让位；当背景用的等骨架排出来之后改写容器的背景。
  const external = input.externalSlices?.length ? await captureExternalSlices(reader, host, input, records, trees, rootNode, design, remainingBudget, aliasMap) : { slices: [], whole: [] }
  const externalSlices = external.slices
  for (const whole of external.whole) { const at = wholeImages.findIndex(item => item.nodeId === whole.nodeId); if (at >= 0) wholeImages.splice(at, 1, whole); else wholeImages.unshift(whole) }
  // 页面骨架画不出来的节点补一张整图：先按现有素材试排一遍骨架，缩放过的实例与没有导出文件的图形会被点出来，
  // 对它们各截一张节点整图（实例内部的节点画布不接受单独截图，留在清单里说明）。
  if (design) {
    try {
      const assets = new Map<string, string>()
      for (const record of records) for (const asset of record.assets) if (asset.usedBy && !assets.has(asset.usedBy)) assets.set(asset.usedBy, asset.path)
      const undrawn: { node: DesignTreeNode; reason: 'scaled' | 'no-file' }[] = []
      buildSkeleton(design.root, { assets, whole: new Map(wholeImages.filter(whole => whole.status === 'ok' && whole.image).map(whole => [whole.nodeId, whole.image!] as const)), undrawn: (node, reason) => { if (!undrawn.some(item => item.node.id === node.id)) undrawn.push({ node, reason }) } })
      const extra: Anomaly[] = undrawn.filter(item => !anomalies.some(anomaly => anomaly.nodeId === item.node.id && anomaly.wholeImage)).map(item => item.reason === 'scaled'
        ? { kind: 'scaled-instance' as const, nodeId: item.node.id, name: item.node.name, detail: '「' + item.node.name + '」是缩放过的实例：外框是 ' + item.node.box.width + '×' + item.node.box.height + '，里面的文字与图形却还是组件原始的坐标和字号，照设计数据排出来会比外框大好几倍', fix: '整体用工作室导出的节点整图实现，不要按里面的字号和坐标重排', wholeImage: 'recommended' as const }
        : { kind: 'vector-missing' as const, nodeId: item.node.id, name: item.node.name, detail: '「' + item.node.name + '」（' + item.node.box.width + '×' + item.node.box.height + '）在设计数据里是一个图形，导出里没有与它对应的图形文件', fix: '用工作室导出的节点整图实现；没有整图时对照区块预览图，不要留一个空盒子', wholeImage: 'recommended' as const })
      if (extra.length) {
        for (const anomaly of extra) { const alias = aliasMap.get(anomaly.nodeId); if (alias) anomaly.alias = alias.alias }
        anomalies.push(...extra)
        wholeImages.push(...await captureWholeImages(reader, host, { ...input, wholeImageNodes: [] }, records, extra, trees, rootNode, remainingBudget, aliasMap, design))
      }
    } catch (error) { if (host.signal.aborted) throw error }
  }
  // 压在面板上的同级文字归进面板的文档流：整图都定下来之后再做——整个用一张图实现的节点里面不排版，不往里挂。
  if (design) adoptOverlays(design.root, new Set(wholeImages.filter(whole => whole.status === 'ok' && whole.image).map(whole => whole.nodeId)))
  for (const whole of wholeImages) { const alias = aliasMap.get(whole.nodeId); if (alias) whole.alias = alias.alias }
  const listed = new Set([...records.map(record => record.nodeId), ...records.map(record => record.parentId ?? ''), ...anomalies.map(anomaly => anomaly.nodeId), ...wholeImages.map(whole => whole.nodeId)])
  const aliases = Object.fromEntries([...aliasMap].filter(([id]) => listed.has(id)))
  // 精简设计树：矢量节点指向导出的图形文件，别名一并写入。
  let designTreeFile: Manifest['designTree'], layoutPlanFile: Manifest['layoutPlan']
  let composeSkeleton: (() => Promise<SkeletonElement>) | undefined, skeletonPage: SkeletonElement | undefined
  if (design) {
    const assetOf = new Map<string, string>()
    for (const record of records) for (const asset of record.assets) if (asset.usedBy && !assetOf.has(asset.usedBy)) assetOf.set(asset.usedBy, asset.path)
    const compact = compactTree(design.root, assetOf, new Map([...aliasMap].map(([id, alias]) => [id, alias.alias])))
    const lines = treeLines(compact)
    await mkdir(join(input.root, 'docs/design'), { recursive: true })
    await writeFile(join(input.root, DESIGN_TREE_PATH), '{"schemaVersion":1,"source":' + JSON.stringify(source) + ',"note":"盒子 box 为 [相对父节点的 x, y, 宽, 高]，单位是设计稿像素；kind=vector 的节点是一张图形文件（asset），内部不展开；sameAs 表示与那个实例结构相同，只有 texts 不同；flex 是稿面的自动布局，layout 是工作室按几何关系对没开自动布局的容器做的布局推断（flow 进文档流、gap 是各项上方的间距、backgrounds 是铺满容器的底色与底图（写成容器自己的 background）、layers 是没铺满的装饰图层、pinned 是搭在主体边上的小件、stage 是主视觉：定高的 flex 纵向盒子，stage.flow 照常排、stage.push 那一项起贴底、只有 stage.items 绝对定位）","root":\n' + lines.join('\n') + '\n}\n', 'utf8')
    designTreeFile = { path: DESIGN_TREE_PATH, nodes: lines.length }
    // 布局方案与线框预览：同一棵树、同一套推断，一份给实现者照着搭结构，一份给人在浏览器里看。
    const names = new Map([...aliasMap].map(([id, alias]) => [id, alias.alias]))
    const outlineText = layoutOutline(design.root, names)
    await writeFile(join(input.root, LAYOUT_PLAN_PATH), outlineText)
    await writeFile(join(input.root, LAYOUT_PREVIEW_PATH), layoutWireframe(design.root, names))
    // 概要只留页面根与一级区块（主视觉、流式区块、钉住的小件），装饰图层与背景不列：给用户看的是「页面分几块、怎么排」。
    const outline = outlineTree(outlineText).filter(line => /^(?: {2})?- /.test(line) && !/^ {2}- 〔(?:图层|背景)/.test(line)).slice(0, 24).map(line => line.length > 150 ? line.slice(0, 150) + '…' : line)
    layoutPlanFile = { path: LAYOUT_PLAN_PATH, preview: LAYOUT_PREVIEW_PATH, census: layoutCensus(design.root), outline }
    // 页面骨架：同一份方案直接写成结构代码。图片指向导出的素材与节点整图，尺寸按本次任务的单位写。
    // 写成一个可以重做的步骤：骨架自检换了节点整图之后，要照新的整图再排一遍。
    composeSkeleton = async () => {
      const wholeOf = new Map(wholeImages.filter(whole => whole.status === 'ok' && whole.image).map(whole => [whole.nodeId, whole.image!] as const))
      const bleedOf = new Map(wholeImages.filter(whole => whole.status === 'ok' && whole.bleed).map(whole => [whole.nodeId, whole.bleed!] as const))
      // 导出时已经压平（裁切、旋转过）的位图：骨架按外接矩形摆，不再旋转。
      const flattenedOf = turnedBitmaps(records.flatMap(record => record.assets), design.nodes, !!input.magic)
      let page = buildSkeleton(design.root, { flexibleRows, assets: assetOf, whole: wholeOf, bleed: bleedOf, flattened: flattenedOf, names })
      // 外部切图当背景：容器原来的背景与垫底的装饰图层由这张图代替。排在合成装饰背景之前——被代替的图层不用再合成。
      const backgrounds = externalSlices.filter(slice => slice.status === 'ok' && slice.mode === 'background')
      if (backgrounds.length) {
        const applied = applyExternalBackgrounds(page, backgrounds.map(slice => ({ nodeId: slice.nodeId, images: slice.images.map(image => ({ path: image.path!, pixelWidth: image.pixelWidth, pixelHeight: image.pixelHeight })), axis: slice.axis, box: { width: slice.width ?? 0, height: slice.height ?? 0 } })))
        page = applied.page
        for (const slice of backgrounds) {
          const outcome = applied.results.get(slice.nodeId)
          if (outcome?.status === 'ok') { slice.layers = outcome.layers; slice.dropped = outcome.nodes; continue }
          slice.status = 'failed'
          slice.note = outcome?.status === 'leaf' ? '这个节点在页面骨架里是一张图或一段文字，没有内容可以留在背景上面：去掉「背景」二字，整张替换'
            : outcome?.status === 'size' ? '三段式背景要知道每张图的像素尺寸，这几张读不出来（SVG 等格式没有）：换成 PNG'
            : '页面骨架里没有这个节点（它在一张整图里面，或已经并进了父容器的背景）：改指它外面那层容器'
        }
      }
      // 垫底的装饰图层合成背景图：同一个容器下面叠着的几层装饰并成一张图、写成容器的背景，不再逐层定位。
      // 要浏览器来合成（宿主给）；没有浏览器、预算不够或合成失败时骨架保持原样。
      let backdrops: { image: string; nodes: string[] }[] | undefined
      if (input.backdrops && remainingBudget() > 20_000) {
        try {
          const merged = await mergeBackdrops(input.root, page, design.root.box.width, input.backdrops)
          if (merged) { page = merged.page; backdrops = merged.merged }
        } catch (error) { if (host.signal.aborted) throw error }
      }
      // 单位：任务里定了就用它；没定时按设计稿宽度给个建议（不超过 800 宽的是移动端稿，用 rpx），等用户在还原方案里确认。
      const narrow = design.root.box.width > 0 && design.root.box.width <= 800
      // 单页 HTML 没有构建这一步，rpx 没人替它换算：固定用 px（移动端稿靠视口宽度等比缩放）。
      const stack = stackOf(input.stack) ?? stackOf(LEGACY_STACK)!, standalone = stack.framework === 'html'
      const unitName = standalone ? 'px' : input.unit?.unit ?? (narrow ? 'rpx' : 'px')
      const factor = standalone ? 1 : input.unit?.factor ?? (unitName === 'rpx' && design.root.box.width > 0 ? Math.round(750 / design.root.box.width * 10000) / 10000 : 1)
      await writeFile(join(input.root, LAYOUT_SKELETON_TREE_PATH), JSON.stringify({ schemaVersion: 1, title: design.root.name, width: design.root.box.width, page }))
      const skeletonFiles = await writeSkeletonFiles(input.root, page, stack, { unit: unitName, factor }, { title: design.root.name, width: design.root.box.width })
      const previewHtml = skeletonHtml(page)
      await writeFile(join(input.root, LAYOUT_SKELETON_PREVIEW_PATH), previewHtml)
      // 骨架到底用没用上每一条外部切图：照最后写出来的页面认，不靠推断。
      for (const slice of externalSlices) if (slice.status === 'ok') {
        slice.applied = slice.images.every(image => !!image.path && previewHtml.includes('/' + image.path))
        if (!slice.applied && !slice.note) slice.note = '页面骨架没有用上这张图：这个节点在另一张整图里面，或不在骨架里'
      }
      const { backdrops: _replaced, ...kept } = layoutPlanFile!
      layoutPlanFile = { ...kept, ...skeletonFiles, stack: stack.id, skeletonTree: LAYOUT_SKELETON_TREE_PATH, skeletonPreview: LAYOUT_SKELETON_PREVIEW_PATH, skeletonCensus: skeletonCensus(page), ...(backdrops?.length ? { backdrops } : {}), unit: { unit: unitName, factor, ...(input.unit || standalone ? {} : { proposed: true as const }) } }
      return page
    }
    try { skeletonPage = await composeSkeleton() } catch (error) { if (host.signal.aborted) throw error }
  }
  const pageShot = visual?.shot ?? await capturePageReference(reader, host, input, rootNode, rootDir, remainingBudget)
  // 骨架自检：骨架渲染出来和整页参考图比一遍，画得不对的地方换成节点整图或记下来。任何一步出错都不影响预读的结果。
  if (design && skeletonPage && composeSkeleton && layoutPlanFile && input.snapshot) {
    const compose = composeSkeleton
    try {
      const outcome = await selfCheckSkeleton({
        root: input.root, design, page: skeletonPage, reference: pageShot, snapshot: input.snapshot, wholeImages, anomalies, remaining: remainingBudget, signal: host.signal,
        recompose: async () => { try { return await compose() } catch (error) { if (host.signal.aborted) throw error; return undefined } },
        capture: sources => captureWholeImages(reader, host, { ...input, wholeImageNodes: [] }, records, sources.map(source => ({ kind: 'skeleton-mismatch' as const, nodeId: source.nodeId, name: source.name, detail: '', fix: '', wholeImage: 'recommended' as const })), trees, rootNode, remainingBudget, aliasMap, design),
      })
      for (const whole of wholeImages) { const alias = aliasMap.get(whole.nodeId); if (alias && !whole.alias) whole.alias = alias.alias }
      for (const anomaly of anomalies) { const alias = aliasMap.get(anomaly.nodeId); if (alias && !anomaly.alias) anomaly.alias = alias.alias }
      for (const item of outcome.fixed ?? []) { const alias = aliasMap.get(item.nodeId); if (alias) aliases[item.nodeId] ??= alias }
      layoutPlanFile = { ...layoutPlanFile, selfCheck: outcome }
    } catch (error) {
      if (host.signal.aborted) throw error
      layoutPlanFile = { ...layoutPlanFile, selfCheck: { status: 'skipped', note: '自检没有做完：' + (error instanceof Error ? error.message : String(error)).slice(0, 160) } }
    }
  }
  let magic: MagicSummary | undefined
  if (input.magic) { try { magic = await input.magic() } catch (error) { if (host.signal.aborted) throw error } }
  const manifest: Manifest = {
    schemaVersion: 1, generatedAt: new Date().toISOString(), source, visualPlan: visual?.plan,
    root: { nodeId: rootNode.id, name: rootNode.name ?? rootNode.tag, width: rootNode.width, height: rootNode.height, html: rootDir + '/root.html', screenshot: pageShot },
    selection: { rule: 'leaf-or-small-subtree', maxBlocks: input.select?.maxBlocks ?? DEFAULT_MAX_BLOCKS }, blocks: records, variables, pending,
    timing: { startedAt, finishedAt: new Date().toISOString(), calls: reader.calls },
    ...(frames ? { frames: frames.records, stateDeltas: frames.deltas } : {}),
    signals,
    anomalies, wholeImages,
    ...(externalSlices.length ? { externalSlices } : {}),
    ...(geometryState ? { geometry: geometryState } : {}),
    ...(Object.keys(aliases).length ? { aliases } : {}),
    ...(designTreeFile ? { designTree: designTreeFile } : {}),
    ...(layoutPlanFile ? { layoutPlan: layoutPlanFile } : {}),
    ...(input.collection ? { collection: input.collection } : {}),
    ...(magic ? { magic } : {}),
  }
  // 切图清单：哪些节点直接用图，单独一份文件，还原时只看它。
  try {
    const list = sliceList(manifest)
    await mkdir(join(input.root, 'docs/design'), { recursive: true })
    await writeFile(join(input.root, SLICES_PATH), sliceMarkdown(list))
    manifest.slices = { path: SLICES_PATH, total: list.rows.length, pending: list.pending.length }
  } catch (error) { if (host.signal.aborted) throw error }
  await writeJsonAtomic(input.root, MANIFEST_PATH, manifest)
  if (await readOptional(input.root, CHECKLIST_PATH) === null) {
    await mkdir(join(input.root, 'docs/design'), { recursive: true })
    await writeFile(join(input.root, CHECKLIST_PATH), checklistSkeleton(manifest), 'utf8')
  }
  return { ok: true, manifest }
}

/** 精简设计树按「一个节点一行」写出：既是合法 JSON，又能按行检索与截取。 */
function treeLines(node: object, depth = 0): string[] {
  const { children, ...own } = node as { children?: object[] }
  const indent = ' '.repeat(depth)
  const head = JSON.stringify(own)
  if (!children?.length) return [indent + head]
  const lines = [indent + head.slice(0, -1) + ',"children":[']
  children.forEach((child, index) => { const inner = treeLines(child, depth + 1); if (index < children.length - 1) inner[inner.length - 1] += ','; lines.push(...inner) })
  lines.push(indent + ']}')
  return lines
}

/** 在请求节点树之前读图，生成可交叉验证的参考资料。 */
async function prepareVisual(reader: CanvasReader, input: PreReadInput, dir: string, remaining: () => number) {
  const target = input.target
  let failure = '预读预算不足'
  for (const scale of [1, 0.5]) {
    if (remaining() <= 0) break
    try {
      const reply = await reader.call('get_screenshot', { ...(target.nodeId ? { targetNodeId: routedNode(target.nodeId, target) } : {}), scale }, Math.min(CALL_TIMEOUT_MS, remaining()))
      const paths = parseScreenshotResult(reply).filter(path => isAbsolute(path) && /\.png$/i.test(path))
      if (paths.length !== 1) throw new Error('需要一张本地 PNG，请仅选中目标画板')
      const bytes = await readFile(paths[0]!)
      const size = imageSize(bytes)
      if (!size || size.width * size.height > MAX_PAGE_SHOT_PIXELS * 4 || Math.max(size.width, size.height) > 65535) throw new Error('原图无效或超出像素上限')
      const draft = analyzeImage(decodePng(bytes)), files = draftFiles(draft)
      const path = dir + '/page.png'
      const plan: VisualPlan = {
        referenceHash: createHash('sha256').update(bytes).digest('hex'), white: dir + '/white.html', style: dir + '/style.html',
        framework: dir + '/framework.vue', data: dir + '/visual.json', report: dir + '/cross-check.json',
        bands: draft.bands.length, palette: draft.palette, matched: 0, decisions: [],
      }
      await mkdir(join(input.root, dir), { recursive: true })
      await writeFile(join(input.root, path), bytes)
      await writeFile(join(input.root, plan.white), files.white)
      await writeFile(join(input.root, plan.style), files.style)
      await writeFile(join(input.root, plan.framework), files.framework)
      await writeJsonAtomic(input.root, plan.data, draft)
      return { shot: { path, ...size, scale, status: 'ok' as const }, draft, plan }
    } catch (error) {
      failure = (error instanceof Error ? error.message : String(error)).slice(0, 300)
      if (authorizationFailure(failure) || /没有开通|已取消/.test(failure)) break
    }
  }
  return { shot: { status: 'failed' as const, note: '整页截图或视觉草稿生成失败：' + failure } }
}

async function compareVisual(root: string, plan: VisualPlan, draft: VisualDraft, node: DesignNode, tree?: DesignTreeNode) {
  if (!tree) {
    const children: DesignTreeNode[] = []
    for (const [id, item] of placeTree(node)) {
      if (!item.box || item.node === node) continue
      const style = item.node.style ?? ''
      children.push({ id, name: item.node.name ?? id, kind: 'frame', box: item.box, fill: styleProperty(style, 'background-color') ?? styleProperty(style, 'background') })
    }
    tree = { id: node.id!, name: node.name ?? '', kind: 'frame', box: { x: 0, y: 0, width: node.width ?? 0, height: node.height ?? 0 }, children }
  }
  const result = reconcileDraft(draft, tree)
  await writeJsonAtomic(root, plan.report, result)
  plan.matched = result.matched
  plan.decisions = result.decisions.slice(0, 10)
  return new Set(result.flexibleRows)
}

/**
 * 整页参考图：让画布对设计稿根节点截一张图，存进根导出目录。
 * 只截一次、放在预读最后；像素多的页面按半尺寸截，过大的不截（会超时并占住画布队列）。
 */
async function capturePageReference(reader: CanvasReader, host: ReaderHost, input: PreReadInput, rootNode: DesignNode, rootDir: string, remaining: () => number): Promise<NonNullable<Manifest['root']['screenshot']>> {
  const width = rootNode.width, height = rootNode.height
  if (!width || !height) return { status: 'skipped', note: '设计稿根节点没有显式宽高' }
  const pixels = width * height
  if (pixels > MAX_PAGE_SHOT_PIXELS * 4) return { status: 'skipped', note: '设计稿有 ' + Math.round(pixels / 1_000_000) + ' 百万像素，整页截图会超时，没有截取；图片对比退回逐区块' }
  if (remaining() < 60_000) return { status: 'skipped', note: '预读预算不足，没有截整页参考图' }
  const scale = pixels <= MAX_PAGE_SHOT_PIXELS ? 1 : 0.5
  // 没有这张图，还原后就出不了整页对比图：失败了隔几秒再截一次（画布忙时第一次常常超时），两次都不行才放弃，并把画布的原话记下来。
  let failure = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt) { if (remaining() < 60_000) break; await new Promise(resolve => setTimeout(resolve, 3_000)) }
    try {
      const reply = await reader.call('get_screenshot', { targetNodeId: routedNode(rootNode.id!, input.target), scale }, CALL_TIMEOUT_MS)
      const source = parseScreenshotResult(reply)[0]
      if (!source || !isAbsolute(source) || !/\.(?:png|jpe?g|webp)$/i.test(source)) throw new Error('截图没有返回本地文件，画布的回复是：' + reply.replace(/\s+/g, ' ').trim().slice(0, 200))
      const path = rootDir + '/page' + source.slice(source.lastIndexOf('.')).toLowerCase()
      await copyFile(source, join(input.root, path))
      const size = imageSize(await readFile(join(input.root, path)), path)
      if (!size) throw new Error('截图文件读不出尺寸')
      return { path, width: size.width, height: size.height, scale, status: 'ok' }
    } catch (error) {
      if (host.signal.aborted) throw error
      failure = (error instanceof Error ? error.message : String(error)).slice(0, 300)
    }
  }
  return { status: 'failed', note: '整页截图失败：' + failure + '；图片对比退回逐区块' }
}

/** 骨架自检的结果图：骨架的整页截图，以及仍有差异的地方的对照图（左稿面、右骨架）。 */
export const SELF_CHECK_DIR = 'docs/design/self-check'
export const SELF_CHECK_SHOT_PATH = SELF_CHECK_DIR + '/skeleton.png'
/** 预读剩下的时间不到这么多时，自检只比不换图：换图要去画布截图、再排一遍骨架。 */
const SELF_CHECK_FIX_BUDGET = 90_000

/** 骨架预览页另存到 docs/design 下面、用浏览器直接打开时的写法：素材地址从「以项目根为站点根」改成相对路径。 */
const standalonePreview = (page: SkeletonElement) => skeletonHtml(page).replace(/(src=")\/(?!\/)/g, '$1../../').replace(/(url\()\/(?!\/)/g, '$1../../')

/**
 * 骨架自检：骨架渲染出来和画布的整页参考图比一遍（判定见 skeletonCheck.ts）。
 * 差得很多、里面又没有文字的节点：去画布截一张节点整图换上，重排骨架再比，确实变好了才留下，否则换回。
 * 其余差得很多的地方连同对照图记进结论，还原方案与还原说明会提醒。
 * 换上的整图直接加进 wholeImages、对应的说明加进 anomalies（两个数组都会被改）。
 */
export async function selfCheckSkeleton(input: {
  root: string
  design: { root: DesignTreeNode; nodes: ReadonlyMap<string, DesignTreeNode> }
  page: SkeletonElement
  reference: NonNullable<Manifest['root']['screenshot']>
  snapshot: NonNullable<PreReadInput['snapshot']>
  wholeImages: WholeImage[]
  anomalies: Anomaly[]
  remaining: () => number
  signal: AbortSignal
  /** 照现在的 wholeImages 重排一遍骨架并写盘；失败返回 undefined。 */
  recompose: () => Promise<SkeletonElement | undefined>
  /** 对这些节点各截一张节点整图。 */
  capture: (sources: { nodeId: string; name?: string }[]) => Promise<WholeImage[]>
}): Promise<SkeletonCheck> {
  const skipped = (note: string): SkeletonCheck => ({ status: 'skipped', note })
  const rootBox = input.design.root.box
  if (input.reference.status !== 'ok' || !input.reference.path) return skipped('没有整页参考图，骨架没法和稿面比')
  if (!/\.png$/i.test(input.reference.path) || !(rootBox.width > 0) || !(rootBox.height > 0)) return skipped('整页参考图不是 PNG，没有比')
  const design = decodePng(await readFile(join(input.root, input.reference.path)))
  const designScale = design.width / rootBox.width
  if (Math.abs(design.height / designScale - rootBox.height) > Math.max(4, rootBox.height * 0.02)) return skipped('整页参考图的范围和设计稿根节点对不上，没有比')
  const designBoxes = new Map<string, CheckBox>(), twins = new Map<string, string>()
  for (const [id, node] of input.design.nodes) {
    designBoxes.set(id, { x: node.box.x - rootBox.x, y: node.box.y - rootBox.y, width: node.box.width, height: node.box.height })
    // 实例内部的节点：主组件也在这张稿里、对应的节点一样大时，可以借那个节点的截图。
    if (!id.includes('/')) continue
    const twin = input.design.nodes.get(id.slice(id.lastIndexOf('/') + 1))
    if (twin && !twin.id.includes('/') && Math.abs(twin.box.width - node.box.width) <= 0.5 && Math.abs(twin.box.height - node.box.height) <= 0.5) twins.set(id, twin.id)
  }
  const shoot = async (page: SkeletonElement) => {
    const scratch = join(input.root, 'docs/design/.self-check-preview.html')
    await mkdir(dirname(scratch), { recursive: true })
    await writeFile(scratch, standalonePreview(page), 'utf8')
    let shot: SkeletonSnapshot | undefined
    try { shot = await input.snapshot({ url: pathToFileURL(scratch).href, width: rootBox.width }) } finally { await rm(scratch, { force: true }).catch(() => undefined) }
    if (!shot) return undefined
    const drawn = new Map<string, CheckBox>()
    for (const box of shot.boxes) if (!drawn.has(box.id)) drawn.set(box.id, { x: box.x, y: box.y, width: box.width, height: box.height })
    return { buffer: shot.image, image: decodePng(shot.image), drawn }
  }
  const usable = (whole: WholeImage) => whole.status === 'ok' && !!whole.image
  const check = (page: SkeletonElement, shot: NonNullable<Awaited<ReturnType<typeof shoot>>>) => checkSkeleton(page, { design, designScale, actual: shot.image, drawn: shot.drawn, designBoxes, whole: new Set(input.wholeImages.filter(usable).map(whole => whole.nodeId)), twins })
  const weight = (finding: CheckFinding) => finding.ratio * finding.box.width * finding.box.height
  let page = input.page, shot = await shoot(page)
  if (!shot) return skipped('浏览器没有截到骨架的预览页，没有比')
  let result = check(page, shot)
  const attempts = new Map<string, 'failed' | 'no-better' | 'limit' | 'budget'>()
  const fixed: NonNullable<SkeletonCheck['fixed']> = []
  const fixable = result.findings.filter(finding => finding.fixable && finding.source).sort((a, b) => weight(b) - weight(a))
  if (fixable.length) {
    // 同一个来源节点（实例内部的节点借主组件里的那个）只截一次；按「差多少 × 多大」排，先处理最显眼的。
    const hasTime = input.remaining() > SELF_CHECK_FIX_BUDGET
    const chosen = hasTime ? [...new Set(fixable.map(finding => finding.source!))].slice(0, CHECK_MAX_FIXES) : []
    for (const finding of fixable) if (!chosen.includes(finding.source!)) attempts.set(finding.nodeId, hasTime ? 'limit' : 'budget')
    const existing = new Map(input.wholeImages.filter(usable).map(whole => [whole.nodeId, whole] as const))
    const need = chosen.filter(id => !existing.has(id))
    const captured = need.length ? await input.capture(need.map(id => ({ nodeId: id, name: input.design.nodes.get(id)?.name }))) : []
    const added: { finding: CheckFinding; entry: WholeImage }[] = []
    for (const finding of fixable) {
      if (!chosen.includes(finding.source!)) continue
      const from = existing.get(finding.source!) ?? captured.find(whole => whole.nodeId === finding.source && usable(whole))
      if (!from?.image) { attempts.set(finding.nodeId, 'failed'); continue }
      let entry = from
      if (finding.source !== finding.nodeId) {
        // 借来的图另存一份、用自己的节点 ID 命名：切图清单与比对都靠文件名认图。
        const path = from.image.replace(/[^/]+(\.[A-Za-z0-9]+)$/, finding.nodeId.replace(/[^A-Za-z0-9]+/g, '-') + '$1')
        await copyFile(join(input.root, from.image), join(input.root, path))
        const { alias: _alias, covers: _covers, note: _note, ...rest } = from
        entry = { ...rest, nodeId: finding.nodeId, ...(finding.name ? { name: finding.name } : {}), image: path, reason: 'recommended' }
      }
      entry.selfCheck = true
      added.push({ finding, entry })
    }
    const remove = (items: readonly { entry: WholeImage }[]) => { for (const item of items) { const at = input.wholeImages.indexOf(item.entry); if (at >= 0) input.wholeImages.splice(at, 1) } }
    if (added.length) {
      input.wholeImages.push(...added.map(item => item.entry))
      const next = await input.recompose(), nextShot = next ? await shoot(next) : undefined
      if (!next || !nextShot) {
        // 重排或重截没成：全部换回，骨架回到自检之前的样子。
        remove(added)
        for (const item of added) attempts.set(item.finding.nodeId, 'failed')
        page = await input.recompose() ?? page
      } else {
        const reverted: typeof added = []
        for (const item of added) {
          const after = coarseMismatch(design, item.finding.box, designScale, nextShot.image, nextShot.drawn.get(item.finding.nodeId) ?? item.finding.box).ratio
          if (improved(item.finding.ratio, after)) fixed.push({ nodeId: item.finding.nodeId, ...(item.finding.name ? { name: item.finding.name } : {}), before: item.finding.ratio, after, image: item.entry.image! })
          else { reverted.push(item); attempts.set(item.finding.nodeId, 'no-better') }
        }
        page = next; shot = nextShot
        if (reverted.length) {
          remove(reverted)
          const back = await input.recompose(), backShot = back ? await shoot(back) : undefined
          if (back) page = back
          if (back && backShot) shot = backShot
        }
        result = check(page, shot)
      }
    }
    // 没留下的图不留在导出目录里：切图清单与比对按目录里的文件认图。
    const keptImages = new Set(input.wholeImages.map(whole => whole.image))
    for (const image of new Set([...captured, ...added.map(item => item.entry)].map(whole => whole.image))) if (image && !keptImages.has(image)) await rm(join(input.root, image), { force: true }).catch(() => undefined)
    for (const item of fixed) {
      const label = '「' + (item.name ?? item.nodeId) + '」'
      input.anomalies.push({ kind: 'skeleton-mismatch', nodeId: item.nodeId, ...(item.name ? { name: item.name } : {}), detail: label + '照设计数据画出来和稿面对不上（按小格比有 ' + Math.round(item.before * 100) + '% 不一致，多半是蒙版、混合这类数据里表达不全的效果），骨架自检时已换成节点整图（换后 ' + Math.round(item.after * 100) + '%）', fix: '用工作室导出的节点整图实现，不要按里面的图层重排', wholeImage: 'recommended' })
    }
  }
  // 结果图：骨架的整页截图，和仍有差异的地方的对照图。上一次预读留下的先清掉。
  await rm(join(input.root, SELF_CHECK_DIR), { recursive: true, force: true }).catch(() => undefined)
  await mkdir(join(input.root, SELF_CHECK_DIR), { recursive: true })
  await writeFile(join(input.root, SELF_CHECK_SHOT_PATH), shot.buffer)
  const actual = shot.image
  const flagged: NonNullable<SkeletonCheck['flagged']> = []
  for (const finding of [...result.findings].sort((a, b) => weight(b) - weight(a)).slice(0, CHECK_MAX_FLAGS)) {
    let pair: string | undefined
    try {
      const width = Math.round(Math.min(finding.box.width, finding.drawn.width)), height = Math.round(Math.min(finding.box.height, finding.drawn.height, 1200))
      const cut = (image: { width: number; height: number; data: Uint8Array }, box: CheckBox, scale: number) => {
        const x = Math.max(0, Math.round(box.x * scale)), y = Math.max(0, Math.round(box.y * scale)), w = Math.min(Math.round(width * scale), image.width - x), h = Math.min(Math.round(height * scale), image.height - y)
        return w > 0 && h > 0 ? scaleImage(cropImage(image, x, y, w, h), Math.max(1, Math.round(w / scale)), Math.max(1, Math.round(h / scale))) : undefined
      }
      const left = cut(design, finding.box, designScale), right = cut(actual, finding.drawn, 1)
      if (left && right) { pair = SELF_CHECK_DIR + '/' + finding.nodeId.replace(/[^A-Za-z0-9]+/g, '-') + '.png'; await writeFile(join(input.root, pair), encodePng(pairImage(left, right))) }
    } catch (error) { if (input.signal.aborted) throw error }
    flagged.push({ nodeId: finding.nodeId, ...(finding.name ? { name: finding.name } : {}), ratio: finding.ratio, reason: flagReason(finding, attempts.get(finding.nodeId)), ...(pair ? { pair } : {}) })
  }
  return { status: 'ok', similarity: result.similarity, checked: result.checked, ...(fixed.length ? { fixed } : {}), ...(flagged.length ? { flagged } : {}), image: SELF_CHECK_SHOT_PATH }
}

/** 各区块导出结构的节点树（导出成功的区块）；读不到或解析失败的区块没有条目。 */
async function blockTrees(root: string, records: readonly BlockRecord[]): Promise<Map<string, DesignNode>> {
  const trees = new Map<string, DesignNode>()
  for (const record of records) {
    if (record.status !== 'ok' || !record.html) continue
    try { const content = await readOptional(root, record.html, 4_000_000); const tree = content === null ? undefined : designRoot(parseNodeTree(content)); if (tree) trees.set(record.nodeId, tree) }
    catch (error) { /* 该区块不参与异常检测 */ }
  }
  return trees
}

/**
 * 把「另一条通道给出的正确位置」写进规格表：对应节点改成绝对定位，left / top 相对给出的基准节点。
 * 实现照规格表写就落在对的位置，审计也按它核对。
 */
export function applyPlacements(records: readonly BlockRecord[], anomalies: readonly Anomaly[]): void {
  for (const anomaly of anomalies) {
    const placement = anomaly.placement
    if (!placement) continue
    for (const record of records) {
      const node = record.spec?.find(item => item.id === anomaly.nodeId)
      if (!node) continue
      node.absolute = true; node.left = placement.left; node.top = placement.top; node.parent = placement.basis
      node.width ??= placement.width; node.height ??= placement.height
      delete node.anchor; delete node.rotate
    }
  }
}

/**
 * 节点整图：对建议整体出图的节点调用一次 2 倍截图，存进导出目录。截图是这个节点自己的渲染（透明底），不是从整页截图里裁的。
 * 应当整图的（recommended）排在前面；实例内部节点 MasterGo 不接受单独截图，记为 skipped；超出数量或预算的同样记为 skipped。
 */
async function captureWholeImages(reader: CanvasReader, host: ReaderHost, input: PreReadInput, records: readonly BlockRecord[], anomalies: readonly Anomaly[], trees: ReadonlyMap<string, DesignNode>, rootNode: DesignNode, remaining: () => number, aliases: ReadonlyMap<string, Alias> = new Map(), design?: { root: DesignTreeNode; nodes: ReadonlyMap<string, DesignTreeNode> }): Promise<WholeImage[]> {
  const seen = new Set<string>(), result: WholeImage[] = []
  const locate = (id: string): DesignNode | undefined => { for (const tree of trees.values()) { const found = findNode(tree, id); if (found) return found }; return findNode(rootNode, id) }
  // 用户点名的节点排在最前：按节点 ID 找，找不到再按图层名找（同名取第一个）。
  const named: Anomaly[] = []
  for (const name of input.wholeImageNodes ?? []) {
    const byName = (node: DesignNode): DesignNode | undefined => node.id && node.name === name ? node : node.children.map(byName).find(Boolean)
    // 依次按节点 ID、图层名、语义别名找。
    const aliased = [...aliases].find(([, alias]) => alias.alias === name)?.[0]
    const node = locate(name) ?? byName(rootNode) ?? [...trees.values()].map(byName).find(Boolean) ?? (aliased ? locate(aliased) : undefined)
    if (!node?.id) { result.push({ nodeId: name, reason: 'recommended', status: 'failed', note: '需求里点名整图的「' + name + '」在设计稿结构里找不到：核对图层名，或改写节点 ID' }); continue }
    const ids = new Set<string>()
    const collect = (current: DesignNode) => { if (current.id) ids.add(current.id); current.children.forEach(collect) }
    collect(node)
    named.push({ kind: 'mask-lost', nodeId: node.id, name: node.name, detail: '用户点名整图', fix: '用节点整图整体实现', wholeImage: 'recommended', covers: [...new Set(records.flatMap(record => record.assets.filter(asset => ids.has(record.nodeId) || (asset.usedBy !== undefined && ids.has(asset.usedBy))).map(asset => asset.path)))] })
  }
  const candidates = [...named, ...anomalies.filter(anomaly => anomaly.wholeImage).sort((a, b) => Number(b.wholeImage === 'recommended') - Number(a.wholeImage === 'recommended'))]
  let taken = 0
  for (const anomaly of candidates) {
    if (seen.has(anomaly.nodeId)) continue
    seen.add(anomaly.nodeId)
    const node = locate(anomaly.nodeId)
    const entry: WholeImage = { nodeId: anomaly.nodeId, name: anomaly.name, reason: anomaly.wholeImage!, width: node?.width, height: node?.height, ...(anomaly.covers?.length ? { covers: anomaly.covers } : {}), status: 'skipped', ...(named.includes(anomaly) ? { note: '用户在需求里点名整图' } : {}) }
    result.push(entry)
    if (anomaly.nodeId.includes('/')) { entry.note = '实例内部节点不能单独截图：按它所在的实例整体出图，或保留为结构实现'; continue }
    if (taken >= MAX_WHOLE_IMAGES) { entry.note = '节点整图数量已达上限'; continue }
    if (remaining() < 30_000) { entry.note = '预读预算不足，未导出整图'; continue }
    taken += 1
    const dir = EXPORT_DIR + '/whole'
    try {
      const shots = parseScreenshotResult(await reader.call('get_screenshot', { targetNodeId: routedNode(anomaly.nodeId, input.target), scale: 2 }, 90_000))
      const source = shots[0]
      if (!source || !isAbsolute(source) || !/\.(?:png|jpe?g|webp)$/i.test(source)) throw new Error('截图没有返回本地文件')
      const extension = source.slice(source.lastIndexOf('.')).toLowerCase()
      const path = dir + '/' + anomaly.nodeId.replace(/[^A-Za-z0-9]+/g, '-') + extension
      await mkdir(join(input.root, dir), { recursive: true })
      await copyFile(source, join(input.root, path))
      const size = imageSize(await readFile(join(input.root, path)), path)
      entry.image = path; entry.pixelWidth = size?.width; entry.pixelHeight = size?.height; entry.status = 'ok'
      // 旋转过的节点截出来的是转过之后的样子：盒子按外接矩形算，不按转之前的宽高。
      const drawn = design?.nodes.get(anomaly.nodeId)
      if (drawn?.rotate && drawn.natural && drawn.box.width > 0 && drawn.box.height > 0) { entry.width = drawn.box.width; entry.height = drawn.box.height }
      // 节点伸到页面外面：截到的只有页面里面的那部分，按那部分摆。
      const inset = size && drawn && design ? clippedBleed(drawn.box, design.root.box, size.width / 2, size.height / 2) : undefined
      if (inset) entry.bleed = inset
      // 图比节点盒子大：带着盒子外的特效。记下四边各多出多少，骨架按图片自己的范围摆。
      else if (size && entry.width && entry.height && extension === '.png' && (size.width > entry.width * 2 * 1.03 || size.height > entry.height * 2 * 1.03)) {
        try { entry.bleed = wholeBleed(decodePng(await readFile(join(input.root, path))), entry.width, entry.height, 2) } catch (error) { /* 解不开的图按盒子摆 */ }
      }
      // 导出结构里没有盒子尺寸的节点（文字、无尺寸的图形容器）：按 2 倍图折回稿面尺寸。
      if (size && entry.width === undefined) entry.width = Math.round(size.width / 2 * 10) / 10
      if (size && entry.height === undefined) entry.height = Math.round(size.height / 2 * 10) / 10
    } catch (error) {
      if (host.signal.aborted) throw error
      // 截图失败时退回区块预读时落盘的 1 倍预览图（只有节点自己就是区块时才有）。
      const preview = records.find(record => record.nodeId === anomaly.nodeId)?.screenshot
      if (preview?.status === 'ok' && preview.path) { entry.image = preview.path; entry.status = 'ok'; entry.note = '2 倍截图失败，用区块的 1 倍预览图代替' }
      else { entry.status = 'failed'; entry.note = '截图失败：' + (error instanceof Error ? error.message : String(error)).slice(0, 160) }
    }
  }
  return result
}

/**
 * 设计稿之外的切图：按需求里写的对应关系取图。来源是画布里的切图图层时按 2 倍截一张，是项目里的文件时原样复制；
 * 都放进导出目录的 slices 子目录，文件名带稿面节点的 ID（比对靠文件名认图）。
 * 稿面节点依次按节点 ID、图层名、语义别名找；「页面」指整张设计稿。找不到、取不到的记下原因，不猜。
 */
async function captureExternalSlices(reader: CanvasReader, host: ReaderHost, input: PreReadInput, records: readonly BlockRecord[], trees: ReadonlyMap<string, DesignNode>, rootNode: DesignNode, design: { root: DesignTreeNode; nodes: ReadonlyMap<string, DesignTreeNode> } | undefined, remaining: () => number, aliases: ReadonlyMap<string, Alias>): Promise<{ slices: ExternalSlice[]; whole: WholeImage[] }> {
  const slices: ExternalSlice[] = [], whole: WholeImage[] = []
  const locate = (id: string): DesignNode | undefined => { for (const tree of trees.values()) { const found = findNode(tree, id); if (found) return found }; return findNode(rootNode, id) }
  interface Target { id: string; name?: string; width?: number; height?: number; same: number }
  const fromExport = (node: DesignNode | undefined, same = 1): Target | undefined => node?.id ? { id: node.id, name: node.name, width: node.width, height: node.height, same } : undefined
  const fromTree = (node: DesignTreeNode | undefined, same = 1): Target | undefined => node ? { id: node.id, name: node.name, width: node.box.width, height: node.box.height, same } : undefined
  const resolve = (name: string): Target | undefined => {
    if (/^(?:页面|整页|整个页面|整張頁面|根节点|page|root)$/i.test(name)) return design ? fromTree(design.root) : fromExport(rootNode)
    const byId = design?.nodes.get(name)
    if (byId) return fromTree(byId)
    if (locate(name)) return fromExport(locate(name))
    // 图层名：同名的取第一个，并记下有几个——还原方案里会提醒改写节点 ID。
    if (design) { const named = [...design.nodes.values()].filter(node => node.name === name && !node.id.includes('/')); if (named.length) return fromTree(named[0], named.length) }
    const byName = (node: DesignNode): DesignNode | undefined => node.id && node.name === name ? node : node.children.map(byName).find(Boolean)
    const exported = byName(rootNode) ?? [...trees.values()].map(byName).find(Boolean)
    if (exported) return fromExport(exported)
    const aliased = [...aliases].find(([, alias]) => alias.alias === name)?.[0]
    return aliased ? fromTree(design?.nodes.get(aliased)) ?? fromExport(locate(aliased)) : undefined
  }
  // 整张替换之后，这个节点里面的导出素材不必再单独使用。
  const covered = (id: string): string[] => {
    const ids = new Set<string>()
    const walkTree = (node: DesignTreeNode) => { ids.add(node.id); node.children?.forEach(walkTree) }
    const walkExport = (node: DesignNode) => { if (node.id) ids.add(node.id); node.children.forEach(walkExport) }
    const tree = design?.nodes.get(id), exported = locate(id)
    if (tree) walkTree(tree)
    if (exported) walkExport(exported)
    return [...new Set(records.flatMap(record => record.assets.filter(asset => ids.has(record.nodeId) || (asset.usedBy !== undefined && ids.has(asset.usedBy))).map(asset => asset.path)))]
  }
  for (const request of input.externalSlices ?? []) {
    const entry: ExternalSlice = { request: request.key, target: request.target, nodeId: request.target, mode: request.mode, ...(request.axis ? { axis: request.axis } : {}), images: request.sources.map(source => ({ source: source.text })), status: 'failed' }
    slices.push(entry)
    if (request.problem) { entry.note = request.problem; continue }
    const target = resolve(request.target)
    if (!target) { entry.note = '稿面里找不到「' + request.target + '」：核对图层名，或改写节点 ID（在 MasterGo 里右键图层复制链接，链接里 layer_id 后面的就是）'; continue }
    entry.nodeId = target.id
    if (target.name) entry.name = target.name
    if (target.width) entry.width = target.width
    if (target.height) entry.height = target.height
    const alias = aliases.get(target.id)?.alias
    if (alias) entry.alias = alias
    if (slices.some(other => other !== entry && other.nodeId === target.id)) { entry.note = '这个节点已经指定过一条切图：一个节点只留一条'; continue }
    let failure = ''
    for (const [order, source] of request.sources.entries()) {
      const image = entry.images[order]!
      const stem = SLICE_DIR + '/' + target.id.replace(/[^A-Za-z0-9]+/g, '-') + (request.mode === 'background' ? '-bg' : '-slice') + (request.sources.length > 1 ? '-' + (order + 1) : '')
      try {
        let from: string
        if (source.kind === 'file') {
          try { from = await inside(input.root, source.path!) } catch (error) { throw new Error(error instanceof Error && 'code' in error && error.code === 'ENOENT' ? '项目里没有这个文件（路径相对项目根目录）' : '文件不在项目目录里') }
          const info = await stat(from)
          if (!info.isFile() || info.size === 0) throw new Error('不是一张图片文件')
          if (info.size > 30_000_000) throw new Error('文件超过 30MB')
        } else {
          if (source.nodeId!.includes('/')) throw new Error('实例内部的图层画布不接受单独出图：改指它所在的实例，或画板外面那张切图图层')
          if (remaining() < 30_000) throw new Error('预读预算不足，这张没有取：说「重新读取」再取一次')
          const shots = parseScreenshotResult(await reader.call('get_screenshot', { targetNodeId: routedNode(source.nodeId!, { ...input.target, ...(source.fileId ? { fileId: source.fileId, pageId: source.pageId ?? (source.fileId === input.target.fileId ? input.target.pageId : '') } : {}) }), scale: 2 }, 90_000))
          if (!shots[0] || !isAbsolute(shots[0]) || !/\.(?:png|jpe?g|webp)$/i.test(shots[0])) throw new Error('画布没有返回这个图层的截图')
          from = shots[0]
          image.scale = 2
        }
        const extension = from.slice(from.lastIndexOf('.')).toLowerCase(), path = stem + extension, to = join(input.root, path)
        await mkdir(join(input.root, SLICE_DIR), { recursive: true })
        if (pathResolve(from) !== pathResolve(to)) await copyFile(from, to)
        const size = extension === '.svg' ? undefined : imageSize(await readFile(to), path)
        image.path = path
        if (size) { image.pixelWidth = size.width; image.pixelHeight = size.height }
      } catch (error) {
        if (host.signal.aborted) throw error
        failure = '「' + source.text.slice(0, 80) + '」没取到：' + (error instanceof Error ? error.message : String(error)).slice(0, 160) + (source.kind === 'node' ? '。也可以把这张切图导出成文件放进项目，来源改写成文件路径' : '')
        break
      }
    }
    if (failure) { entry.note = failure; continue }
    entry.status = 'ok'
    const notes: string[] = []
    if (target.same > 1) notes.push('稿面里叫「' + request.target + '」的图层有 ' + target.same + ' 个，取了第一个（' + target.id + '）；不是它的话改写节点 ID')
    if (request.mode === 'replace') {
      const image = entry.images[0]!, box = { width: target.width ?? 0, height: target.height ?? 0 }
      const placement = image.pixelWidth && image.pixelHeight && box.width > 0 && box.height > 0 ? slicePlacement({ width: image.pixelWidth, height: image.pixelHeight }, box, image.scale) : undefined
      if (placement && !placement.fit) notes.push('切图 ' + placement.width + '×' + placement.height + ' 和节点 ' + box.width + '×' + box.height + ' 不一样大：按切图自己的尺寸居中摆在节点的位置上')
      const covers = covered(target.id)
      whole.push({ nodeId: target.id, name: target.name, reason: 'recommended', image: image.path, pixelWidth: image.pixelWidth, pixelHeight: image.pixelHeight, ...(box.width > 0 ? { width: box.width } : {}), ...(box.height > 0 ? { height: box.height } : {}), ...(covers.length ? { covers } : {}), ...(placement?.bleed ? { bleed: placement.bleed } : {}), status: 'ok', note: '用户指定的外部切图：' + image.source.slice(0, 120), external: true })
    } else if (request.sources.length === 1 && entry.images[0]!.pixelWidth && entry.images[0]!.pixelHeight && target.width && target.height) {
      // 整张铺满的背景：图和容器的宽高比差得多时会被拉变形，提醒一句。
      const ratio = (entry.images[0]!.pixelWidth! / entry.images[0]!.pixelHeight!) / (target.width / target.height)
      if (ratio > 1.06 || ratio < 0.94) notes.push('切图的宽高比和容器（' + target.width + '×' + target.height + '）不一样，铺满会被拉伸：内容高度会变的容器建议给上、中、下三张')
    }
    if (notes.length) entry.note = notes.join('；')
  }
  return { slices, whole }
}

/** 把骨架按技术栈写进 docs/design：返回骨架文件（与另放的样式表）的路径。别的技术栈留下的骨架文件删掉，免得实现时拿错。 */
async function writeSkeletonFiles(root: string, page: SkeletonElement, stack: Stack, unit: { unit: string; factor: number }, meta: { title?: string; width?: number }): Promise<{ skeleton: string; skeletonStyles?: string }> {
  const rendered = renderSkeleton(page, stack, value => Math.round(value * unit.factor * 100) / 100 + unit.unit, meta), path = skeletonPathFor(stack)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  for (const stale of ['.vue', '.tsx', '.html'].map(extension => LAYOUT_SKELETON_PATH.replace(/\.vue$/, extension)).concat(LAYOUT_SKELETON_STYLES_PATH)) if (stale !== path && !(rendered.styles !== undefined && stale === LAYOUT_SKELETON_STYLES_PATH)) await rm(join(root, stale), { force: true })
  await writeFile(join(root, path), rendered.main)
  if (rendered.styles !== undefined) await writeFile(join(root, LAYOUT_SKELETON_STYLES_PATH), rendered.styles)
  return { skeleton: path, ...(rendered.styles !== undefined ? { skeletonStyles: LAYOUT_SKELETON_STYLES_PATH } : {}) }
}

/**
 * 换技术栈：从落盘的元素树把骨架重写成另一种写法，清单里的骨架路径与技术栈跟着改。不读设计稿，也不动切图。
 * 做不了时返回 undefined（旧清单没有元素树、单位换不过来）——调用方重新预读。
 * 单页 HTML 只能用 px：清单里的单位是 rpx 时换不了，同样交给重新预读。
 */
export async function restackSkeleton(root: string, manifest: Manifest, stackId: StackId): Promise<Manifest | undefined> {
  const plan = manifest.layoutPlan, stack = stackOf(stackId)
  if (!plan?.skeletonTree || !plan.unit || !stack) return undefined
  if (stack.framework === 'html' && plan.unit.unit !== 'px') return undefined
  let tree: { page?: SkeletonElement; title?: string; width?: number }
  try { tree = JSON.parse(await readFile(await inside(root, plan.skeletonTree), 'utf8')) as typeof tree } catch (error) { return undefined }
  if (!tree.page || typeof tree.page.tag !== 'string' || !Array.isArray(tree.page.decls)) return undefined
  const files = await writeSkeletonFiles(root, tree.page, stack, { unit: plan.unit.unit, factor: plan.unit.factor }, { title: tree.title, width: tree.width })
  const { skeletonStyles, ...rest } = plan
  const next: Manifest = { ...manifest, layoutPlan: { ...rest, ...files, stack: stack.id } }
  await writeJsonAtomic(root, MANIFEST_PATH, next)
  return next
}

/** 合成的装饰背景图放在导出目录的这个子目录里：确认方案后和别的切图一起复制进项目。 */
export const BACKDROP_DIR = EXPORT_DIR + '/backdrop'

/**
 * 把骨架里各组垫底的装饰图层合成背景图并改写骨架。
 * 预览页先另存一份用相对路径引用素材的（预览页本身用的是以项目根为站点根的路径，浏览器直接打开找不到图），截完就删。
 * 内容相同的合成图（列表里每一项都有的同一组装饰）只存一份。
 * @returns 一组都没有合成出来时返回 undefined。
 */
async function mergeBackdrops(root: string, page: SkeletonElement, width: number, capture: NonNullable<PreReadInput['backdrops']>): Promise<{ page: SkeletonElement; merged: { image: string; nodes: string[] }[] } | undefined> {
  const groups = backdropGroups(page)
  if (!groups.length) return undefined
  const scratch = join(root, 'docs/design/.backdrop-preview.html')
  await mkdir(dirname(scratch), { recursive: true })
  await writeFile(scratch, standalonePreview(page), 'utf8')
  let captures: BackdropCapture[]
  try { captures = await capture({ url: pathToFileURL(scratch).href, width }, groups) } finally { await rm(scratch, { force: true }).catch(() => undefined) }
  if (!captures.length) return undefined
  await mkdir(join(root, BACKDROP_DIR), { recursive: true })
  const shots = new Map<string, BackdropShot>(), stored = new Map<string, string>()
  for (const { image, ...shot } of captures) {
    // 单张图垫底的组没有合成文件：只带回它画出来的范围，用图层自己的文件。
    if (!image) { shots.set(shot.key, shot); continue }
    const digest = createHash('sha256').update(image).digest('hex')
    let path = stored.get(digest)
    if (!path) {
      path = BACKDROP_DIR + '/' + shot.key.replace(/[^A-Za-z0-9]+/g, '-') + '.png'
      await writeFile(join(root, path), image)
      stored.set(digest, path)
    }
    shots.set(shot.key, { ...shot, path })
  }
  return applyBackdrops(page, shots)
}

/** 一次预读最多补导出的裁切 / 缩略图数量，每次约 2–3 秒。 */
export const MAX_RECOVERIES = 24

/**
 * 被父容器裁切或只导出缩略图的位图，按图片节点自己的 ID 单独再导出一次：没有裁切它的父级时通常能拿到完整原图。
 * 结果记在 asset.fullImage；没拿到更大的图或预算不足时记录原因，不影响区块状态。
 */
async function recoverPartialAssets(reader: CanvasReader, host: ReaderHost, input: PreReadInput, record: BlockRecord, remainingBudget: () => number, quota: { left: number }): Promise<void> {
  for (const asset of record.assets) {
    if (asset.partial === undefined || !asset.usedBy) continue
    if (quota.left <= 0) { asset.recovery = '补导出数量已达上限'; continue }
    if (remainingBudget() < 30_000) { asset.recovery = '预读预算不足，未补导出'; continue }
    quota.left -= 1
    // 实例内部节点的 ID 带斜杠（实例ID/内部ID），MasterGo 只接受实例本身：按实例导出，再按原文件名找同一张图。
    const target = asset.usedBy.includes('/') ? asset.usedBy.split('/')[0]! : asset.usedBy
    const dir = record.dir + '/full/' + target.replace(/[^A-Za-z0-9]+/g, '-')
    const name = asset.path.split('/').pop()!
    try {
      await reader.call('get_frontend_code', { targetNodeIds: [routedNode(target, input.target)], frontendFramework: 'html', writeToFile: true, outDir: dir }, CALL_TIMEOUT_MS)
      const base = join(input.root, dir)
      let best: { path: string; width: number; height: number; same: boolean } | undefined
      for (const file of await listFiles(join(base, 'asset'))) {
        const size = imageSize(await readFile(file), file)
        if (!size || /\.svg$/i.test(file)) continue
        const candidate = { path: (dir + '/' + relative(base, file).split(sep).join('/')).replaceAll('\\', '/'), width: size.width, height: size.height, same: file.split(sep).pop() === name }
        // 同名文件优先；都同名或都不同名时取像素最大的。
        if (!best || (candidate.same && !best.same) || (candidate.same === best.same && size.width * size.height > best.width * best.height)) best = candidate
      }
      if (best && best.width > (asset.width ?? 0) * 1.05 && best.height >= (asset.height ?? 0)) { asset.fullImage = best.path; asset.fullWidth = best.width; asset.fullHeight = best.height; continue }
      // 单独导出仍是小图：MasterGo 对实例里的图片只给缩略 / 裁切文件（预览图里却是清晰的），改用节点 2 倍截图当位图；截图也不比原文件大才算设计稿本身放大。
      const shots = parseScreenshotResult(await reader.call('get_screenshot', { targetNodeId: routedNode(target, input.target), scale: 2 }, 90_000))
      const shot = shots[0] ? await localizeScreenshot(input.root, dir, shots[0]) : undefined
      const shotSize = shot?.path ? imageSize(await readFile(join(input.root, shot.path)), shot.path) : undefined
      // 实例里的图只能截整个实例：实例比这张图大时截到的是整块卡片（带着底色、描边和别的内容），拿它顶替会多出一圈东西，不用。
      const shapeOk = target === asset.usedBy || !shotSize || !asset.cssWidth || !asset.cssHeight || sameShape(shotSize, { width: asset.cssWidth, height: asset.cssHeight })
      if (shot?.path && shotSize && !shapeOk) asset.recovery = '导出文件只有缩略图；节点截图只能截整个实例「' + target + '」（' + shotSize.width + '×' + shotSize.height + '），比这张图大，里面带着别的内容，没有采用：照区块预览图核对这张图，或在需求里点名整图「' + target + '」'
      else if (shot?.path && shotSize && shotSize.width > (asset.width ?? 0) * 1.05) { asset.fullImage = shot.path; asset.fullWidth = shotSize.width; asset.fullHeight = shotSize.height; asset.recovery = '导出文件只有缩略图，已用节点 2 倍截图代替（含该节点自身的背景与描边，按稿面尺寸显示）' }
      else if (best && best.same && Math.abs(best.width - (asset.width ?? 0)) <= 1) { asset.scaledByDesign = true; asset.recovery = '原图本身就是 ' + best.width + '×' + best.height + '，设计稿把它放大到稿面尺寸，实现时同样按 cover 放大即可' }
      else asset.recovery = '按节点单独导出仍是' + (best ? best.width + '×' + best.height : '无位图') + '，截图也未取得更大的图'
    } catch (error) {
      if (host.signal.aborted) throw error
      asset.recovery = '补导出失败：' + (error instanceof Error ? error.message : String(error)).slice(0, 160)
    }
  }
}

/** 两个盒子的宽高比是否一致（差 3% 以内）：用来判断截图截到的是不是同一块东西。 */
export function sameShape(a: { width: number; height: number }, b: { width: number; height: number }): boolean {
  if (!a.width || !a.height || !b.width || !b.height) return false
  const x = a.width / a.height, y = b.width / b.height
  return Math.abs(x - y) <= y * 0.03
}

/** 整页最多重截几张发虚的位图；时间另有预算兜底。 */
export const MAX_SHARPEN = 40

/**
 * 发虚的位图换成清晰的：导出位图不到稿面盒子 1.5 倍（多半是 1 倍图，或比盒子还小、被放大显示），在高分屏上发虚。
 * 图片节点自己按 2 倍截一张，形状一致、像素确实更多时原地替换文件——页面、骨架、切图清单引用的路径都不用改。
 * 实例内部的图片（节点 ID 带斜杠）截不了单张，只标记 lowResolution。
 */
async function sharpenAssets(reader: CanvasReader, host: ReaderHost, input: PreReadInput, record: BlockRecord, remainingBudget: () => number, quota: { left: number }): Promise<void> {
  for (const asset of record.assets) {
    if (asset.kind !== 'image' || asset.partial !== undefined || asset.flattened || asset.fullImage || asset.scaledByDesign || !asset.usedBy) continue
    if (!asset.width || !asset.height || !asset.cssWidth || !asset.cssHeight || asset.cssWidth * asset.cssHeight < 48 * 48) continue
    if (Math.min(asset.width / asset.cssWidth, asset.height / asset.cssHeight) >= 1.5) continue
    asset.lowResolution = true
    if (asset.usedBy.includes('/') || !/\.png$/i.test(asset.path) || quota.left <= 0 || remainingBudget() < 60_000) continue
    quota.left -= 1
    try {
      const dir = record.dir + '/sharp/' + asset.usedBy.replace(/[^A-Za-z0-9]+/g, '-')
      await mkdir(join(input.root, dir), { recursive: true })
      const shots = parseScreenshotResult(await reader.call('get_screenshot', { targetNodeId: routedNode(asset.usedBy, input.target), scale: 2 }, 90_000))
      const shot = shots[0] ? await localizeScreenshot(input.root, dir, shots[0]) : undefined
      if (!shot?.path || !/\.png$/i.test(shot.path)) continue
      const bytes = await readFile(join(input.root, shot.path)), size = imageSize(bytes, shot.path)
      if (!size || size.width < asset.width * 1.3 || !sameShape(size, { width: asset.cssWidth, height: asset.cssHeight })) continue
      await writeFile(join(input.root, asset.path), bytes)
      asset.sharpened = { width: asset.width, height: asset.height }
      asset.width = size.width; asset.height = size.height
      delete asset.lowResolution
    } catch (error) { if (host.signal.aborted) throw error }
  }
}

/**
 * 结构信号：把导出成功的区块的展开结构接回根节点结构，在整棵树上检测。
 * 单个区块读不到或解析失败只是少了那一块的展开细节，不影响其余区块，也不让预读失败。
 */
export async function readSignals(root: string, rootNode: DesignNode, records: readonly BlockRecord[]): Promise<DesignSignal[]> {
  const trees = new Map<string, DesignNode>(), owner = new Map<string, string>()
  for (const record of records) {
    if (record.status !== 'ok' || !record.html) continue
    try {
      const content = await readOptional(root, record.html, 4_000_000)
      const tree = content === null ? undefined : designRoot(parseNodeTree(content))
      if (!tree) continue
      trees.set(record.nodeId, tree)
      const collect = (node: DesignNode) => { if (node.id && !owner.has(node.id)) owner.set(node.id, record.nodeId); for (const child of node.children) collect(child) }
      collect(tree)
    } catch (error) { /* 该区块按根结构里的未展开节点参与检测 */ }
  }
  try { return detectSignals(assembleTree(rootNode, trees), id => owner.get(id)) }
  catch (error) { return [] }
}

/** 读取区块导出 HTML 并抽取规格表；文件不存在时返回 undefined。 */
export async function readSpec(root: string, html: string): Promise<NodeSpec[] | undefined> {
  const content = await readOptional(root, html, 4_000_000)
  return content === null ? undefined : blockSpec(parseNodeTree(content))
}

function findNode(root: DesignNode, id: string): DesignNode | undefined {
  if (root.id === id) return root
  for (const child of root.children) { const found = findNode(child, id); if (found) return found }
  return undefined
}

/** 状态标签：画板名按 / - _ 切分后去掉纯数字段（如 1920），取最后一段；少于两段时为「默认」。 */
export function frameState(name: string): string {
  const parts = name.split(/[/_-]/).map(part => part.trim()).filter(part => part && !/^\d+(?:px|x\d+)?$/i.test(part))
  return parts.length >= 2 ? parts[parts.length - 1]! : '默认'
}

interface NamedNode { key: string; node: DesignNode }

/** 画板内带节点 ID 与名称的节点（不含画板本身），同名第二次出现起键为「名称#序号」。 */
function namedNodes(root: DesignNode): NamedNode[] {
  const counts = new Map<string, number>(), result: NamedNode[] = []
  const visit = (node: DesignNode) => {
    if (node.id && node.name) {
      const count = (counts.get(node.name) ?? 0) + 1
      counts.set(node.name, count)
      result.push({ key: count === 1 ? node.name : node.name + '#' + count, node })
    }
    for (const child of node.children) visit(child)
  }
  for (const child of root.children) visit(child)
  return result
}

/** 去掉几何属性后的内联样式，用于判断颜色、背景等变化。 */
function plainStyle(style: string | undefined): string {
  return (style ?? '').split(';').map(part => part.trim()).filter(part => part && !/^(?:width|height|left|top|z-index)\s*:/.test(part)).join('; ')
}

function changedEntries(before: Record<string, string | number | boolean> = {}, after: Record<string, string | number | boolean> = {}): [string, string] | undefined {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key])
  if (!keys.length) return undefined
  const pick = (source: Record<string, string | number | boolean>) => JSON.stringify(Object.fromEntries(keys.map(key => [key, source[key] ?? null])))
  return [pick(before), pick(after)]
}

/**
 * 基础帧与状态帧的差异：节点先按 ID 配对，其余按「名称#序号」配对；
 * 比较父级相对位置、尺寸、直接文字、实例属性 / 文案与非几何样式。
 */
export function compareFrames(base: DesignNode, frame: DesignNode, state: string, frameId: string, limit = 400, options: { /** 比的是某个节点的两个状态而不是整页画板：根节点自己的属性、文字与样式也算差异。 */ includeRoot?: boolean } = {}): StateDelta[] {
  const baseNodes = namedNodes(base), frameNodes = namedNodes(frame)
  const byId = new Map(frameNodes.map(item => [item.node.id!, item])), byKey = new Map(frameNodes.map(item => [item.key, item]))
  const matched = new Set<NamedNode>(), deltas: StateDelta[] = []
  const push = (delta: StateDelta) => { if (deltas.length < limit) deltas.push(delta) }
  const differs = (x?: number, y?: number) => Math.abs((x ?? 0) - (y ?? 0)) > 1
  const position = (node: DesignNode) => (node.left ?? 0) + ',' + (node.top ?? 0)
  const size = (node: DesignNode) => (node.width ?? '?') + '×' + (node.height ?? '?')
  // 画板本身总是配对：只比较尺寸，画板改名或换 ID 不算差异。
  const rootName = options.includeRoot ? frame.name ?? '节点' : '画板'
  if (differs(base.width, frame.width) || differs(base.height, frame.height)) push({ state, frame: frameId, kind: 'resized', name: rootName, nodeId: frame.id, baseNodeId: base.id, from: size(base), to: size(frame) })
  if (options.includeRoot) {
    // 组件变体之间最主要的差别常常就在根上：状态属性换了取值，底色、描边跟着变。
    const common = { state, frame: frameId, name: rootName, nodeId: frame.id, baseNodeId: base.id }
    const variant = changedEntries(base.props, frame.props)
    if (variant) push({ ...common, kind: 'variant', from: variant[0], to: variant[1] })
    if ((base.text ?? '') !== (frame.text ?? '')) push({ ...common, kind: 'text', from: base.text, to: frame.text })
    const texts = changedEntries(base.instanceText, frame.instanceText)
    if (texts) push({ ...common, kind: 'text', from: texts[0], to: texts[1] })
    const before = plainStyle(base.style), after = plainStyle(frame.style)
    if (before !== after) push({ ...common, kind: 'style', from: before.slice(0, 160), to: after.slice(0, 160) })
  }
  for (const item of baseNodes) {
    const pair = byId.get(item.node.id!) ?? byKey.get(item.key)
    if (!pair || matched.has(pair)) { push({ state, frame: frameId, kind: 'removed', name: item.key, baseNodeId: item.node.id }); continue }
    matched.add(pair)
    const common = { state, frame: frameId, name: item.key, nodeId: pair.node.id, baseNodeId: item.node.id }
    const before = item.node, after = pair.node
    if (differs(before.left, after.left) || differs(before.top, after.top)) push({ ...common, kind: 'moved', from: position(before), to: position(after) })
    if (differs(before.width, after.width) || differs(before.height, after.height)) push({ ...common, kind: 'resized', from: size(before), to: size(after) })
    if ((before.text ?? '') !== (after.text ?? '')) push({ ...common, kind: 'text', from: before.text, to: after.text })
    const texts = changedEntries(before.instanceText, after.instanceText)
    if (texts) push({ ...common, kind: 'text', from: texts[0], to: texts[1] })
    const variant = changedEntries(before.props, after.props)
    if (variant) push({ ...common, kind: 'variant', from: variant[0], to: variant[1] })
    const styleBefore = plainStyle(before.style), styleAfter = plainStyle(after.style)
    if (styleBefore !== styleAfter) push({ ...common, kind: 'style', from: styleBefore.slice(0, 160), to: styleAfter.slice(0, 160) })
  }
  for (const item of frameNodes) if (!matched.has(item)) push({ state, frame: frameId, kind: 'added', name: item.key, nodeId: item.node.id, to: size(item.node) + '@' + position(item.node) })
  return deltas
}

/** 实例属性里表示状态的键；用它给「某个组件的另一个变体」这类链接取状态名。 */
const statePropKey = /状态|狀態|state|status|选中|選中|selected|禁用|disabled|悬停|懸停|hover|激活|active|展开|展開|expanded|open|加载|加載|loading/i

/** 节点属性里的状态取值（如 状态=悬停 → 悬停）；没有带状态含义的属性时返回 undefined。 */
export function propState(props: DesignNode['props']): string | undefined {
  for (const [key, value] of Object.entries(props ?? {})) {
    if (typeof value === 'boolean') { if (value) return key; continue }
    if (statePropKey.test(key) && String(value).trim()) return String(value).trim()
  }
  return undefined
}

/**
 * 判断一条状态链接和基础帧的关系：
 * - 同名或同宽 → 整页的另一个状态画板（frame），整页比较；
 * - 基础帧里有同名节点 → 那个节点的另一个状态（node），只和那棵子树比，尺寸最接近的同名节点优先；
 * - 都不是 → 基础帧里没有的新增内容，如弹层、下拉面板（overlay）。
 */
export function frameScope(base: DesignNode, frame: DesignNode): { scope: 'frame' | 'node' | 'overlay'; node?: DesignNode } {
  const sameWidth = base.width !== undefined && frame.width !== undefined && Math.abs(base.width - frame.width) <= Math.max(2, base.width * 0.05)
  if (sameWidth || (!!frame.name && frame.name === base.name)) return { scope: 'frame', node: base }
  const candidates: DesignNode[] = []
  const visit = (node: DesignNode) => { if (node.id && node.name && node.name === frame.name) candidates.push(node); for (const child of node.children) visit(child) }
  for (const child of base.children) visit(child)
  if (!candidates.length) return { scope: 'overlay' }
  const distance = (node: DesignNode) => Math.abs((node.width ?? 0) - (frame.width ?? 0)) + Math.abs((node.height ?? 0) - (frame.height ?? 0)) + (node.tag === frame.tag ? 0 : 1000)
  return { scope: 'node', node: candidates.sort((a, b) => distance(a) - distance(b))[0]! }
}

interface FrameReading { records: FrameRecord[]; deltas: StateDelta[]; additions: { record: FrameRecord; dir: string; node: DesignNode }[] }

/** 逐帧读取状态画板结构，写出帧目录下的 root.html，并记录与基础帧的差异和最外层新增节点。 */
async function readFrameRoots(reader: CanvasReader, host: ReaderHost, input: PreReadInput, base: DesignNode, remaining: () => number): Promise<FrameReading> {
  const reading: FrameReading = { records: [], deltas: [], additions: [] }
  for (const [index, frame] of (input.frames ?? []).entries()) {
    const record: FrameRecord = { nodeId: frame.nodeId, name: '', state: '', pageId: frame.pageId, blocks: [], exports: [], status: 'skipped' }
    reading.records.push(record)
    if (remaining() <= 0) { record.error = '超出预读预算'; continue }
    const visual = input.visualFirst ? await prepareVisual(reader, { ...input, target: { ...input.target, pageId: frame.pageId, nodeId: frame.nodeId } }, EXPORT_DIR + '/frames/' + slugFor(index + 1, 'visual', frame.nodeId), remaining) : undefined
    host.signal.throwIfAborted()
    if (visual) {
      record.screenshot = visual.shot
      if (!visual.plan) { record.status = 'error'; record.error = visual.shot.note; continue }
    }
    let html = ''
    try { html = parseSelectionResult(await reader.call('get_selection_node', { targetNodeId: routedNode(frame.nodeId, { fileId: input.target.fileId, pageId: frame.pageId }) }, CALL_TIMEOUT_MS)) }
    catch (error) { if (host.signal.aborted) throw error; record.status = 'error'; record.error = '读取状态帧失败：' + (error instanceof Error ? error.message : String(error)); continue }
    const root = designRoot(parseNodeTree(html))
    if (!root?.id) { record.status = 'error'; record.error = '状态帧没有返回可解析的结构'; continue }
    if (root.id !== frame.nodeId) { record.status = 'error'; record.error = '画布返回的节点 ' + root.id + ' 与链接中的 ' + frame.nodeId + ' 不一致'; continue }
    record.name = root.name ?? root.tag; record.width = root.width; record.height = root.height
    if (visual?.plan) {
      await compareVisual(input.root, visual.plan, visual.draft, root)
      record.visualPlan = visual.plan
    }
    const related = frameScope(base, root)
    record.scope = related.scope
    if (related.scope === 'node') record.baseNodeId = related.node!.id
    // 状态名：需求里写明的优先；节点的另一个变体取它的状态属性；整页画板按画板名的最后一段。
    const named = frameState(record.name)
    record.state = frame.label?.trim() || (related.scope === 'frame' ? named : propState(root.props) ?? (named === '默认' ? record.name : named))
    const dir = EXPORT_DIR + '/frames/' + slugFor(index + 1, record.state, frame.nodeId)
    await mkdir(join(input.root, dir), { recursive: true })
    await writeFile(join(input.root, dir, 'root.html'), html, 'utf8')
    record.html = dir + '/root.html'
    record.blocks = selectBlocks(root, input.select).blocks.map(block => ({ nodeId: block.nodeId, name: block.name, tag: block.tag, width: block.width, height: block.height }))
    record.status = 'ok'
    if (related.scope === 'overlay') {
      // 基础帧里没有它：整体是这个状态下新出现的内容，不拿去和整页逐节点比（那样只会得到「全部消失」）。
      reading.deltas.push({ state: record.state, frame: frame.nodeId, kind: 'added', name: record.name, nodeId: root.id, to: (root.width ?? '?') + '×' + (root.height ?? '?') })
      reading.additions.push({ record, dir, node: root })
      continue
    }
    const deltas = compareFrames(related.node!, root, record.state, frame.nodeId, 400, { includeRoot: related.scope === 'node' })
    reading.deltas.push(...deltas)
    // 只导出最外层的新增节点，其子节点随之导出。
    const added = new Set(deltas.filter(delta => delta.kind === 'added').map(delta => delta.nodeId!))
    const collect = (node: DesignNode) => { if (node.id && added.has(node.id)) { reading.additions.push({ record, dir, node }); return }; for (const child of node.children) collect(child) }
    collect(root)
  }
  return reading
}

/** 导出状态帧的新增节点（每帧最多 8 个），结果挂在对应帧记录的 exports 下。 */
async function exportFrameAdditions(reader: CanvasReader, host: ReaderHost, input: PreReadInput, reading: FrameReading, remaining: () => number): Promise<void> {
  const counts = new Map<FrameRecord, number>()
  for (const { record, dir, node } of reading.additions) {
    const count = (counts.get(record) ?? 0) + 1
    counts.set(record, count)
    const name = node.name ?? node.tag
    const entry: FrameExport = { nodeId: node.id!, name, dir: dir + '/' + slugFor(count, name, node.id!), assets: [], status: 'skipped' }
    record.exports.push(entry)
    if (count > 8) { entry.error = '新增节点过多，只导出前 8 个'; continue }
    if (remaining() <= 0) { entry.error = '超出预读预算'; continue }
    try {
      const result = parseExportResult(await reader.call('get_frontend_code', { targetNodeIds: [routedNode(node.id!, { fileId: input.target.fileId, pageId: record.pageId })], frontendFramework: 'html', writeToFile: true, outDir: entry.dir }, CALL_TIMEOUT_MS))
      const files = result.files.map(file => relative(input.root, isAbsolute(file) ? file : resolve(input.root, file)).split(sep).join('/'))
      await validateExport(input.root, entry.dir, files)
      entry.html = files[0]
      entry.assets = await scanAssets(input.root, entry.dir, files)
      if (result.screenshots[0]) entry.screenshot = await localizeScreenshot(input.root, entry.dir, result.screenshots[0])
      entry.status = 'ok'
    } catch (error) {
      if (host.signal.aborted) throw error
      entry.status = isTimeout(error) ? 'timeout' : 'error'
      entry.error = error instanceof Error ? error.message : String(error)
    }
  }
}

/** 只复用目标文件、页面和节点一致且本地导出仍完整的清单；优化或重读请求总是重新读取。 */
export async function reusableManifest(root: string, nodeId: string | undefined, request: string, target?: PreReadInput['target'], frameIds: readonly string[] = [], reader: 'canvas' | 'magic' = 'canvas'): Promise<Manifest | null> {
  // 需求里点名了整图节点时也重新读取：整图要现导出。
  if (!nodeId || /重新读取|重读|刷新设计稿|refresh|优化|optimi[sz]e/i.test(request) || requestedWholeImages(request).length) return null
  const content = await readOptional(root, MANIFEST_PATH, 8_000_000)
  if (content === null) return null
  try {
    const value = JSON.parse(content) as Manifest
    if (value.schemaVersion !== 1 || value.source?.nodeId !== nodeId || !Array.isArray(value.blocks)) return null
    // 需求里指定的外部切图和清单里记的不是同一批（新加了、改了或去掉了）：重新读取，取图并重排骨架。确认方案的那次调用不带需求原文，沿用。
    if (request && sliceKeys(requestedSlices(request).map(item => item.key)) !== sliceKeys((value.externalSlices ?? []).map(item => item.request))) return null
    // 换了读取方式（本机画布 ↔ Magic）就重新读取：两种方式的导出结构与素材不是一回事。
    if ((value.magic ? 'magic' : 'canvas') !== reader) return null
    // 没有结构信号字段的是旧版预读写出的清单：重新预读一次，结构判定才有依据。
    if (!Array.isArray(value.signals)) return null
    // 没有数据异常字段的是旧版预读写出的清单：重新预读一次，异常清单与节点整图才有。
    if (!Array.isArray(value.anomalies)) return null
    // 有设计树却没有页面骨架的是旧版清单：重新预读一次，布局方案与骨架才有。
    if (value.designTree && !value.layoutPlan?.skeleton) return null
    // 没有整页参考图字段的同样是旧版清单；参考图文件丢了也要重读。
    if (value.root.screenshot === undefined) return null
    if (value.root.screenshot.status === 'ok' && value.root.screenshot.path) { const info = await stat(await inside(root, value.root.screenshot.path)); if (!info.isFile() || info.size === 0) return null }
    if (target && (value.source.fileId !== target.fileId || value.source.pageId !== target.pageId)) return null
    for (const entry of [value, ...(value.frames ?? [])]) {
      const plan = entry.visualPlan
      if (!plan) continue
      const shot = 'root' in entry ? entry.root.screenshot : entry.screenshot
      if (!shot?.path || createHash('sha256').update(await readFile(await inside(root, shot.path))).digest('hex') !== plan.referenceHash) return null
      for (const path of [plan.white, plan.style, plan.framework, plan.data, plan.report]) {
        const info = await stat(await inside(root, path))
        if (!info.isFile() || !info.size) return null
      }
    }
    // 状态帧集合必须一致且全部读取成功，否则重新预读。
    // 多画板容器：自动读取的状态帧也算在应有的帧集合里；需求这次点名了另一块画板作默认态时不复用。
    const boards = value.collection?.artboards ?? []
    const auto = boards.filter(board => board.role === 'state').map(board => board.nodeId)
    const named = boards.filter(board => board.name.trim().length >= 2 && request.toLowerCase().includes(board.name.trim().toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0]
    if (named && named.nodeId !== value.collection!.base) return null
    if (JSON.stringify((value.frames ?? []).map(frame => frame.nodeId).sort()) !== JSON.stringify([...new Set([...frameIds, ...auto])].sort())) return null
    if (value.frames?.some(frame => frame.status !== 'ok' || frame.exports.some(item => item.status !== 'ok'))) return null
    const age = Date.now() - Date.parse(value.generatedAt)
    if (!Number.isFinite(age) || age < 0 || age > 24 * 3_600_000) return null
    if (value.blocks.some(block => block.status !== 'ok') || value.pending.length) return null
    if (!(await readOptional(root, value.root.html))?.trim()) return null
    for (const block of value.blocks) {
      if (!block.html) return null
      await validateExport(root, block.dir, [block.html])
      for (const asset of block.assets) { const info = await stat(await inside(root, asset.path)); if (!info.isFile() || info.size === 0) return null }
      if (block.screenshot?.path) { const info = await stat(await inside(root, block.screenshot.path)); if (!info.isFile() || info.size === 0) return null }
      if (block.screenshot?.status === 'ok' && !block.screenshot.path) return null
    }
    return value
  } catch (error) { return null }
}

/**
 * 交给模型的摘要：区块、状态、裁切素材与组件实例名，细节在 manifest 文件里。
 * @param mapping 实例名与映射表的匹配结果（命中 / 待映射），由 design_workspace 附上。
 */
export function manifestSummary(manifest: Manifest, reused = false, mapping?: object): object {
  return {
    path: MANIFEST_PATH, reused, visualPlan: manifest.visualPlan, root: { nodeId: manifest.root.nodeId, name: manifest.root.name, width: manifest.root.width, height: manifest.root.height, html: manifest.root.html },
    blocks: manifest.blocks.map(block => ({ nodeId: block.nodeId, name: block.name, ...(block.alias ? { alias: block.alias } : {}), dir: block.dir, html: block.html, screenshot: block.screenshot?.path ?? block.screenshot?.source, status: block.status, assets: block.assets.length, clipped: block.assets.filter(asset => asset.clipped).map(asset => asset.path), partial: block.assets.filter(asset => asset.partial !== undefined).map(asset => ({ path: asset.path, ratio: asset.partial, fullImage: asset.fullImage })), flattened: block.assets.filter(asset => asset.flattened).map(asset => ({ path: asset.path, node: asset.usedBy, ...asset.flattened })), sharpened: block.assets.filter(asset => asset.sharpened).length, lowResolution: block.assets.filter(asset => asset.lowResolution).map(asset => asset.path), spec: block.spec?.length ?? 0, positioned: block.spec?.filter(node => node.absolute).length ?? 0, components: (block.components ?? []).map(instance => ({ nodeId: instance.nodeId, name: instance.name })) })),
    pending: manifest.pending, variables: manifest.variables.status, calls: manifest.timing.calls, startedAt: manifest.timing.startedAt, finishedAt: manifest.timing.finishedAt,
    // 结构信号：只给节点、文字与依据，样式与成员在 manifest 文件里。
    // 多画板容器：告诉模型取了哪块作默认态、哪些成了状态帧、哪些没有读取。
    ...(manifest.collection ? { collection: { nodeId: manifest.collection.nodeId, name: manifest.collection.name, width: manifest.collection.width, height: manifest.collection.height, base: manifest.collection.base, chosenBy: manifest.collection.chosenBy, artboards: manifest.collection.artboards.slice(0, 60) } } : {}),
    signals: (manifest.signals ?? []).map(signal => ({ kind: signal.kind, nodeId: signal.nodeId, name: signal.name, block: signal.block, text: signal.text?.slice(0, 80), evidence: signal.evidence })),
    // 数据异常与节点整图：实现前逐条看；covers 太长，留在 manifest 文件里。
    ...(manifest.anomalies?.length ? { anomalies: manifest.anomalies.map(({ covers, nodes, ...anomaly }) => ({ ...anomaly, ...(nodes ? { nodeCount: nodes.length } : {}) })) } : {}),
    ...(manifest.wholeImages?.length ? { wholeImages: manifest.wholeImages.map(({ covers, ...image }) => ({ ...image, covers: covers?.length ?? 0 })) } : {}),
    ...(manifest.externalSlices?.length ? { externalSlices: manifest.externalSlices.map(({ dropped, request, ...slice }) => ({ ...slice, dropped: dropped?.length ?? 0 })) } : {}),
    // 语义别名、精简设计树与整页参考图。
    ...(manifest.designTree ? { designTree: manifest.designTree } : {}),
    ...(manifest.layoutPlan ? { layoutPlan: manifest.layoutPlan } : {}),
    ...(manifest.slices ? { slices: manifest.slices } : {}),
    ...(manifest.root.screenshot ? { pageReference: manifest.root.screenshot } : {}),
    ...(manifest.geometry ? { geometry: manifest.geometry } : {}),
    // 没有设计数据就没有页面骨架：只剩导出的绝对定位 HTML，模型最容易整段照抄。明说该怎么写，并要求告诉用户。
    ...(manifest.designTree ? {} : { noDesignData: '这次没有读到完整设计数据（' + (manifest.geometry?.note ?? '设置里没有填 MasterGo 个人访问令牌') + '），没有页面骨架和布局方案。区块导出的 HTML 全是绝对定位与写死的宽高，只能拿来量数值，不能照抄结构：页面与各区块按文档流写（纵向 flex，区块之间用间距，高度由内容和内边距撑开，最多写最小高度），一排同款项用 flex / grid 排，只有压在别的内容上面的装饰件、角标才用绝对定位。报告开头告诉用户这次没有设计数据，在设计工作室设置里填对文件有权限的个人访问令牌后重新读取，骨架、遮罩与压平图的校正才会生效。' }),
    ...(manifest.magic ? { magic: manifest.magic } : {}),
    ...(mapping ? { mapping } : {}),
    // 稿面里已经给出的状态：同款节点之间真正不同的样式，以及只出现一种状态的组件；由清单现算，不占画布请求。
    ...(() => { const states = collectStates(manifest); return states.tables.length || states.single.length ? { states } : {} })(),
    // 状态帧与差异：差异最多列 200 项，其余在 manifest 文件里。
    ...(manifest.frames ? {
      frames: manifest.frames.map(frame => ({ nodeId: frame.nodeId, name: frame.name, state: frame.state, scope: frame.scope ?? 'frame', ...(frame.baseNodeId ? { baseNodeId: frame.baseNodeId } : {}), html: frame.html, blocks: frame.blocks.length, exports: frame.exports.map(item => ({ nodeId: item.nodeId, name: item.name, dir: item.dir, html: item.html, status: item.status })), status: frame.status, error: frame.error })),
      stateDeltas: (manifest.stateDeltas ?? []).slice(0, 200), stateDeltasTotal: manifest.stateDeltas?.length ?? 0,
    } : {}),
  }
}
