/**
 * 批注调整的数据结构与几何判断：面板（浏览器）和工作室（宿主）共用，所以这里不碰文件系统。
 * 落盘、对照图与交给模型的清单在 annotations.ts。
 */

/** 一张页面上最多留多少条批注；一条批注最多写多少字。 */
export const MAX_ITEMS = 100, MAX_NOTE = 600
/** 快捷任务的显示名：会话里发送「@设计工作室:按批注调整」。 */
export const ANNOTATION_TASK = '按批注调整'

export interface Box { x: number; y: number; width: number; height: number }

/** 截图时页面上带 data-design 的一个元素：盒子是页面坐标（设计稿宽度下的 CSS px）。 */
export interface BoardNode {
  id: string
  box: Box
  /** 设计稿里的图层名。 */
  name?: string
  /** 元素自己的文字（折叠空白，最多 40 字）。 */
  text?: string
  tag?: string
  /** 页面上实测的几项样式，压成一行（字号 / 行高 / 颜色 / 内边距 / 间距……）。 */
  styles?: string
}

/** 一条批注。 */
export interface Annotation {
  /** 序号，从 1 起，删掉的不复用：用户、面板与模型都用它指同一条。 */
  id: number
  /** 批注圈住的范围（页面坐标）。点选时就是节点的盒子，框选时是用户画的框。 */
  box: Box
  /** 点选 = 对着一个节点；框选 = 画了一块区域（nodeId 是完整包住它的最小节点）。 */
  kind: 'node' | 'region'
  nodeId?: string
  /** 用户原话。 */
  note: string
  status: 'open' | 'done'
  createdAt: string
  /** 模型处理之后登记的说明：改了哪个文件、哪个值。 */
  reply?: string
  doneAt?: string
  /** 处理过又被用户重新打开：reply 留着，是上一次的处理。 */
  reopened?: true
  /** 整页重做之前提的批注：旧页面上处理过，新页面上要重新看。 */
  carried?: true
}

export interface BoardCapture {
  url: string
  /** 截图时的视口宽度（设计稿宽度）与整页高度。 */
  width: number
  height: number
  at: string
  /** 截图文件，相对项目根。 */
  image: string
  nodes: BoardNode[]
  warnings?: string[]
}

export interface Board {
  version: 1
  /** 这些批注属于哪张设计稿（根节点 ID）；换了设计稿就另起一份。 */
  rootId: string
  capture?: BoardCapture
  items: Annotation[]
  nextId: number
}

/** 面板上的一次操作：新增、改文字、删除、重新打开、清掉已处理的。 */
export type BoardEdit =
  | { op: 'add'; box: unknown; kind?: unknown; nodeId?: unknown; note: unknown }
  | { op: 'edit'; id: unknown; note: unknown }
  | { op: 'remove'; id: unknown }
  | { op: 'reopen'; id: unknown; note?: unknown }
  | { op: 'clear-done' }

/** 面板接口返回的内容。 */
export interface BoardView {
  /** 批注板；项目里还没有时为 null。 */
  board: Board | null
  /** 截图和上次拿到的是不是同一张：是同一张时 board.capture.nodes 为空（省流量），沿用面板手里的。 */
  fresh: boolean
  rootId: string
  rootName: string
  /** 有没有设计稿整页参考图可以并排对照。 */
  reference: boolean
  /** 页面地址的默认值。 */
  suggestedUrl: string
  /** 这个项目是不是正在截取页面。 */
  capturing: boolean
  /** 发到会话里的指令。 */
  task: string
}

const area = (box: Box) => Math.max(0, box.width) * Math.max(0, box.height)
const contains = (outer: Box, inner: Box, slack = 0.5) => inner.x >= outer.x - slack && inner.y >= outer.y - slack && inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack
const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/**
 * 点在哪个节点上：包住这个点的节点里面积最小的那个（最里层）。
 * 页面根之类铺满整页的大容器面积最大——点到空白处才会落到它们头上。
 */
export function nodeAt(nodes: readonly BoardNode[], x: number, y: number): BoardNode | undefined {
  let best: BoardNode | undefined
  for (const node of nodes) {
    const box = node.box
    if (box.width < 1 || box.height < 1 || x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height) continue
    if (!best || area(box) < area(best.box)) best = node
  }
  return best
}

/**
 * 框选落在哪里：anchor 是完整包住这个框的最小节点（改动大概率发生在它里面），
 * covers 是大半落在框里的节点里最外层的几个（用户圈住的东西）。
 */
export function nodesIn(nodes: readonly BoardNode[], region: Box): { anchor?: BoardNode; covers: BoardNode[] } {
  let anchor: BoardNode | undefined
  const within: BoardNode[] = []
  for (const node of nodes) {
    if (node.box.width < 1 || node.box.height < 1) continue
    if (contains(node.box, region, 2)) { if (!anchor || area(node.box) < area(anchor.box)) anchor = node }
    else if (overlap(node.box, region) >= area(node.box) * 0.6) within.push(node)
  }
  // 只留最外层：被另一个选中的节点完整包住的不单列。
  const covers = within.filter(node => !within.some(other => other !== node && area(other.box) > area(node.box) && contains(other.box, node.box, 1))).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x).slice(0, 8)
  return { ...(anchor ? { anchor } : {}), covers }
}

/** 节点在面板上显示的名字：图层名 → 文字 → 标签。 */
export function nodeLabel(node: Pick<BoardNode, 'id' | 'name' | 'text' | 'tag'> | undefined): string {
  if (!node) return '页面上的一块区域'
  // 容器节点的文字是里面所有文字连起来的，只取开头一段。
  const text = node.text && node.text.length > 24 ? node.text.slice(0, 24) + '…' : node.text
  if (node.name && text && node.name !== node.text) return node.name + '「' + text + '」'
  return node.name || (text ? '「' + text + '」' : (node.tag ? '<' + node.tag + '> ' : '') + '节点 ' + node.id)
}
