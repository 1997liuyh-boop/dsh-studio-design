/**
 * 批注调整：页面还原出来之后，用户在工作室面板里对着页面截图点选或框选，写下「这里要怎么改」；
 * 批注落在项目的 docs/design/annotations/ 下，模型用 design_review(stage=annotations) 取走，逐条定点修改。
 *
 * 比对（compare）只知道「页面和设计稿哪里不一样」，不知道用户在意哪一处、也不知道用户想偏离设计稿的地方。
 * 批注补的就是这一段：每一条都带着用户原话、它落在哪个设计节点上、那个节点在实现文件里的位置、
 * 稿面数值与页面实测值，以及一张「左稿面、右页面」的对照图——模型不用再满页面去猜用户说的是哪里。
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Manifest } from './reader.ts'
import type { NodeSpec } from './spec.ts'
import { cropImage, decodePng, encodePng, scaleImage, type Image } from './compare.ts'
import { pairImage } from './visualAudit.ts'
import { implementationFiles } from './rounds.ts'
import { inside } from './project.ts'
import { ANNOTATION_TASK, MAX_ITEMS, MAX_NOTE, nodesIn, type Annotation, type Board, type BoardEdit, type BoardNode, type Box } from './annotationModel.ts'

export * from './annotationModel.ts'

export const BOARD_DIR = 'docs/design/annotations'
export const BOARD_PATH = BOARD_DIR + '/board.json'
export const PAGE_SHOT_PATH = BOARD_DIR + '/page.png'
/** 浏览器截到的页面：实现见 annotationSnapshot.ts，测试里换成假的。 */
export interface PageSnapshot { image: Buffer; width: number; height: number; nodes: BoardNode[]; warnings: string[] }
export type PageCapturer = (job: { url: string; width: number }) => Promise<PageSnapshot>

const round1 = (value: number) => Math.round(value * 10) / 10

const emptyBoard = (rootId: string): Board => ({ version: 1, rootId, items: [], nextId: 1 })

const boxOf = (value: unknown): Box | undefined => {
  const raw = value as Partial<Box> | undefined
  if (!raw || ![raw.x, raw.y, raw.width, raw.height].every(item => typeof item === 'number' && Number.isFinite(item))) return undefined
  if (raw.width! < 1 || raw.height! < 1 || raw.width! > 20_000 || raw.height! > 40_000 || Math.abs(raw.x!) > 20_000 || Math.abs(raw.y!) > 40_000) return undefined
  return { x: round1(raw.x!), y: round1(raw.y!), width: round1(raw.width!), height: round1(raw.height!) }
}

/** 读出批注板；没有或读坏了返回 undefined。 */
export async function readBoard(root: string): Promise<Board | undefined> {
  try {
    const raw = JSON.parse(await readFile(join(root, BOARD_PATH), 'utf8')) as Board
    if (raw?.version !== 1 || !Array.isArray(raw.items)) return undefined
    const items = raw.items.filter(item => Number.isInteger(item?.id) && typeof item.note === 'string' && !!boxOf(item.box))
    return { version: 1, rootId: String(raw.rootId ?? ''), ...(raw.capture && Array.isArray(raw.capture.nodes) ? { capture: raw.capture } : {}), items, nextId: Math.max(Number(raw.nextId) || 1, ...items.map(item => item.id + 1)) }
  } catch (error) { return undefined }
}

async function writeBoard(root: string, board: Board): Promise<void> {
  await mkdir(join(root, BOARD_DIR), { recursive: true })
  // 先写临时文件再改名：面板在轮询读这份文件，不能让它读到写了一半的内容。
  const target = join(root, BOARD_PATH), temporary = target + '.tmp'
  await writeFile(temporary, JSON.stringify(board), 'utf8')
  await rename(temporary, target)
}

const noteOf = (value: unknown): string => {
  const note = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
  if (!note) throw new Error('批注还没有写内容：说明这里要怎么改')
  if (note.length > MAX_NOTE) throw new Error('一条批注最多 ' + MAX_NOTE + ' 字，请写得简短些或拆成几条')
  return note
}

/**
 * 在当前的批注板上做一次操作并落盘。按「一次一个操作」而不是「整份覆盖」来存：
 * 模型登记处理结果和用户在面板上继续批注是同时发生的，整份覆盖会把对方刚写的冲掉。
 * @param rootId 当前设计稿的根节点 ID；批注板还不存在或属于另一张稿时按它新建。
 */
export async function editBoard(root: string, rootId: string, edit: BoardEdit, now = new Date()): Promise<Board> {
  const existing = await readBoard(root)
  const board = existing && (!rootId || !existing.rootId || existing.rootId === rootId) ? existing : emptyBoard(rootId)
  const find = (id: unknown) => { const item = board.items.find(entry => entry.id === Number(id)); if (!item) throw new Error('找不到这条批注（#' + String(id) + '），可能已经被删除：刷新后再试'); return item }
  if (edit.op === 'add') {
    if (board.items.length >= MAX_ITEMS) throw new Error('批注已经有 ' + MAX_ITEMS + ' 条：先让模型处理一批，或删掉不要的再加')
    const box = boxOf(edit.box)
    if (!box) throw new Error('批注的位置无效，请重新点选或框选')
    const nodeId = typeof edit.nodeId === 'string' && edit.nodeId.length <= 128 ? edit.nodeId : undefined
    board.items.push({ id: board.nextId, box, kind: edit.kind === 'region' ? 'region' : 'node', ...(nodeId ? { nodeId } : {}), note: noteOf(edit.note), status: 'open', createdAt: now.toISOString() })
    board.nextId += 1
  } else if (edit.op === 'edit') {
    find(edit.id).note = noteOf(edit.note)
  } else if (edit.op === 'remove') {
    const item = find(edit.id)
    board.items = board.items.filter(entry => entry !== item)
  } else if (edit.op === 'reopen') {
    const item = find(edit.id)
    if (edit.note !== undefined && String(edit.note).trim()) item.note = noteOf(edit.note)
    if (item.status === 'done') { item.status = 'open'; item.reopened = true; delete item.doneAt }
  } else if (edit.op === 'clear-done') {
    board.items = board.items.filter(item => item.status !== 'done')
  } else throw new Error('未知的批注操作')
  await writeBoard(root, board)
  return board
}

/**
 * 重新截取页面：存下整页截图与各节点的盒子，并把已有的批注挪到节点现在的位置。
 * 对着节点的批注跟着节点走（页面改过之后节点会移动）；框选的区域没有东西可跟，留在原处。
 */
export async function captureBoard(root: string, input: { rootId: string; url: string; width: number; capture: PageCapturer; /** 节点 ID → 设计稿里的图层名。 */ names?: ReadonlyMap<string, string> }, now = new Date()): Promise<Board> {
  const shot = await input.capture({ url: input.url, width: input.width })
  if (!shot.nodes.length) throw new Error('页面上没有找到带 data-design 的元素：' + input.url + ' 可能不是这次还原的页面，或页面还没有渲染出来。确认地址后重试')
  await mkdir(join(root, BOARD_DIR), { recursive: true })
  await writeFile(join(root, PAGE_SHOT_PATH), shot.image)
  const existing = await readBoard(root)
  const board = existing && (!input.rootId || !existing.rootId || existing.rootId === input.rootId) ? existing : emptyBoard(input.rootId)
  if (!board.rootId) board.rootId = input.rootId
  const byId = new Map<string, BoardNode>()
  for (const node of shot.nodes) { const name = input.names?.get(node.id); if (name) node.name = name; if (!byId.has(node.id)) byId.set(node.id, node) }
  for (const item of board.items) { const node = item.kind === 'node' && item.nodeId ? byId.get(item.nodeId) : undefined; if (node) item.box = { ...node.box } }
  board.capture = { url: input.url, width: shot.width, height: shot.height, at: now.toISOString(), image: PAGE_SHOT_PATH, nodes: shot.nodes, ...(shot.warnings.length ? { warnings: shot.warnings } : {}) }
  await writeBoard(root, board)
  return board
}

/**
 * 整页重做之后：旧页面连同按批注改过的地方一起换掉了。批注留着——已处理的改回待处理并标上「重做之前提的」，
 * 旧截图作废（要对着新页面重新截）。
 * @returns 改回待处理的条数；没有批注板时为 0。
 */
export async function carryBoard(root: string): Promise<number> {
  const board = await readBoard(root)
  if (!board) return 0
  let carried = 0
  for (const item of board.items) if (item.status === 'done') { item.status = 'open'; item.carried = true; delete item.doneAt; carried += 1 }
  delete board.capture
  await rm(join(root, PAGE_SHOT_PATH), { force: true }).catch(() => undefined)
  await writeBoard(root, board)
  return carried
}

/** 模型登记处理结果：这几条改完了，各自一句话说明。 */
export async function resolveAnnotations(root: string, resolved: readonly { id: number; reply: string }[], now = new Date()): Promise<{ board: Board; marked: number[]; unknown: number[] }> {
  const board = await readBoard(root)
  if (!board) throw new Error('这个项目里还没有批注：用户先在设计工作室面板的「批注调整」里截取页面并写下批注')
  const marked: number[] = [], unknown: number[] = []
  for (const entry of resolved) {
    const item = board.items.find(candidate => candidate.id === entry.id)
    if (!item) { unknown.push(entry.id); continue }
    item.status = 'done'; item.reply = entry.reply.replace(/\s+/g, ' ').trim().slice(0, 400); item.doneAt = now.toISOString()
    delete item.reopened; delete item.carried
    marked.push(item.id)
  }
  await writeBoard(root, board)
  return { board, marked, unknown }
}

/**
 * 按用户批注改过的节点：节点 ID → 「#序号 原话」。
 * 比对用它识别「这里和设计稿不一样是用户要的」，不把这些差异算成失败，也不因为它们把文件恢复成旧版本。
 */
export async function userEdits(root: string, rootId?: string): Promise<Map<string, string>> {
  const board = await readBoard(root), edits = new Map<string, string>()
  if (!board || (rootId && board.rootId && board.rootId !== rootId)) return edits
  for (const item of board.items) {
    if (item.status !== 'done' || !item.nodeId) continue
    const label = '#' + item.id + '「' + item.note.replace(/\s+/g, ' ').slice(0, 60) + '」'
    edits.set(item.nodeId, edits.has(item.nodeId) ? edits.get(item.nodeId) + '、' + label : label)
  }
  return edits
}

/** 实现文件里各节点写在哪一行（文件:行号）；一个节点出现多处时取第一处。 */
export async function locateNodes(root: string, files: readonly string[]): Promise<Map<string, string>> {
  const located = new Map<string, string>()
  for (const file of files) {
    try {
      const lines = (await readFile(join(root, file), 'utf8')).split('\n')
      for (const [number, line] of lines.entries()) for (const match of line.matchAll(/data-design=["']([^"']+)["']/g)) if (!located.has(match[1]!)) located.set(match[1]!, file + ':' + (number + 1))
    } catch (error) { /* 读不了的文件不管 */ }
  }
  return located
}

/** 稿面数值里对「细节调整」有用的那几项，去掉空值。 */
function designValues(spec: NodeSpec | undefined): Record<string, unknown> | undefined {
  if (!spec) return undefined
  const picked: Record<string, unknown> = {}
  for (const key of ['width', 'height', 'fontSize', 'lineHeight', 'fontWeight', 'fontFamily', 'color', 'background', 'radius', 'border', 'padding', 'gap', 'opacity', 'shadow', 'gradient', 'sizing', 'text'] as const) {
    const value = spec[key]
    if (value !== undefined && value !== null && value !== '') picked[key] = value
  }
  return Object.keys(picked).length ? picked : undefined
}

/** 在图上画一个框（不透明的纯色线）。 */
function outline(image: Image, box: Box, color: readonly [number, number, number], thickness = 3): void {
  const left = Math.round(box.x), top = Math.round(box.y), right = Math.round(box.x + box.width) - 1, bottom = Math.round(box.y + box.height) - 1
  for (let y = top - thickness; y <= bottom + thickness; y += 1) {
    if (y < 0 || y >= image.height) continue
    for (let x = left - thickness; x <= right + thickness; x += 1) {
      if (x < 0 || x >= image.width) continue
      if (x >= left && x <= right && y >= top && y <= bottom) continue
      const index = (y * image.width + x) * 4
      image.data[index] = color[0]; image.data[index + 1] = color[1]; image.data[index + 2] = color[2]; image.data[index + 3] = 255
    }
  }
}

/** 对照图四周多带出来的画面（px）与最小边长：只裁节点本身常常看不出它和周围的关系。 */
const PAIR_MARGIN = 48, PAIR_MIN = 240

/**
 * 给一条批注出对照图：页面截图上裁出批注周围的一块、画上红框；有设计稿整页参考图时左边放同一块稿面。
 * @param origin 页面根在截图里的位置：稿面坐标 = 页面坐标 - origin。
 * @returns 写出的文件（相对项目根）。
 */
async function writePair(root: string, item: Annotation, page: Image, design: Image | undefined, origin: { x: number; y: number }): Promise<string> {
  const grow = (size: number) => Math.max(PAIR_MARGIN, Math.ceil((PAIR_MIN - size) / 2))
  const left = Math.max(0, Math.floor(item.box.x - grow(item.box.width))), top = Math.max(0, Math.floor(item.box.y - grow(item.box.height)))
  const right = Math.min(page.width, Math.ceil(item.box.x + item.box.width + grow(item.box.width))), bottom = Math.min(page.height, Math.ceil(item.box.y + item.box.height + grow(item.box.height)))
  const width = Math.max(1, right - left), height = Math.max(1, bottom - top)
  const local: Box = { x: item.box.x - left, y: item.box.y - top, width: item.box.width, height: item.box.height }
  const actual = cropImage(page, left, top, width, height)
  outline(actual, local, [230, 40, 40])
  let image = actual
  if (design) {
    const x = Math.round(left - origin.x), y = Math.round(top - origin.y)
    // 批注落在稿面范围之外（页面比稿面长出来的部分）就只给页面这一侧。
    if (x >= 0 && y >= 0 && x + width <= design.width && y + height <= design.height) {
      const reference = cropImage(design, x, y, width, height)
      outline(reference, local, [68, 101, 191], 2)
      image = pairImage(reference, actual)
    }
  }
  const path = BOARD_DIR + '/note-' + item.id + '.png'
  await writeFile(join(root, path), encodePng(image))
  return path
}

/** 交给模型的一条批注。 */
export interface BriefItem {
  id: number
  /** 用户原话。 */
  note: string
  kind: 'node' | 'region'
  /** 批注对着的节点（框选时是完整包住那个框的最小节点）。 */
  node?: { id: string; name?: string; text?: string }
  /** 这个节点在实现文件里的位置（文件:行号）。 */
  where?: string
  /** 这个节点在页面骨架里的位置：设计稿原本的写法。 */
  skeleton?: string
  /** 稿面数值。 */
  design?: Record<string, unknown>
  /** 页面上实测：盒子与几项样式。 */
  page?: { box: Box; styles?: string }
  /** 框选圈住的节点。 */
  covers?: { id: string; name?: string; text?: string; where?: string }[]
  /** 批注圈住的范围（页面坐标，设计稿宽度下的 px）。 */
  box: Box
  /** 对照图：左稿面、右页面，红框是用户圈的地方；没有稿面参考图时只有页面。 */
  image?: string
  /** 上一次的处理（用户重新打开的批注）。 */
  previous?: string
  /** 整页重做之前提的批注。 */
  carried?: true
}

export interface AnnotationBrief {
  stage: 'annotations'
  /** 待处理 / 已处理的条数。 */
  open: number
  done: number
  /** 截图的页面地址与时间；页面在那之后又改过时，批注的位置可能对不上现在的页面。 */
  capture?: { url: string; at: string; image: string; stale?: true }
  items: BriefItem[]
  /** 这次登记成已处理的序号，与没找到的序号。 */
  marked?: number[]
  unknown?: number[]
  warnings: string[]
  next: string
}

/**
 * 整理待处理的批注交给模型：每条带上节点、实现位置、稿面数值、页面实测与对照图。
 * @param manifest 预读清单；没有时只给批注原文与位置。
 */
export async function annotationBrief(root: string, manifest: Manifest | undefined, extra: { marked?: number[]; unknown?: number[] } = {}): Promise<AnnotationBrief> {
  const board = await readBoard(root), warnings: string[] = []
  const pending = (board?.items ?? []).filter(item => item.status === 'open')
  const done = (board?.items ?? []).filter(item => item.status === 'done').length
  const marks = { ...(extra.marked?.length ? { marked: extra.marked } : {}), ...(extra.unknown?.length ? { unknown: extra.unknown } : {}) }
  const unknownNote = extra.unknown?.length ? '序号 ' + extra.unknown.join('、') + ' 在批注里不存在，没有登记。' : ''
  if (!board || !pending.length) {
    return { stage: 'annotations', open: 0, done, items: [], ...marks, warnings, next: unknownNote + (extra.marked?.length
      ? '已登记 ' + extra.marked.length + ' 条批注为已处理，没有待处理的批注了。调用 design_review(stage=compare) 核对这些修改没有碰坏别处（与批注有关、因用户要求产生的差异不要改回去），然后把每条批注改了什么告诉用户，并提示用户在设计工作室面板的「批注调整」里点「重新截取页面」查看效果、继续批注。'
      : '现在没有待处理的批注。告诉用户：在设计工作室面板的「批注调整」里点「截取页面」，对着截图点选元素或拖动框选一块区域，写下要怎么改，然后在会话里发送「@设计工作室:' + ANNOTATION_TASK + '」。') }
  }
  if (manifest && board.rootId && board.rootId !== manifest.root.nodeId) warnings.push('批注是对着另一张设计稿（根节点 ' + board.rootId + '）提的，现在的预读清单是 ' + manifest.root.nodeId + '：稿面数值与骨架位置可能对不上，以批注原话和对照图为准')
  const specs = new Map<string, NodeSpec>()
  for (const block of manifest?.blocks ?? []) for (const spec of block.spec ?? []) if (!specs.has(spec.id)) specs.set(spec.id, spec)
  const nodes = new Map<string, BoardNode>()
  for (const node of board.capture?.nodes ?? []) if (!nodes.has(node.id)) nodes.set(node.id, node)
  // 实现文件里的位置：按页面上出现的节点去找，没有截图时退回清单里的根与区块。
  const seeds = manifest ? [manifest.root.nodeId, ...manifest.blocks.map(block => block.nodeId)] : [...nodes.keys()].slice(0, 40)
  let files: string[] = []
  try { files = await implementationFiles(root, seeds) } catch (error) { files = [] }
  const located = await locateNodes(root, files)
  const skeletonPath = manifest?.layoutPlan?.skeleton
  const inSkeleton = skeletonPath ? await locateNodes(root, [skeletonPath]) : new Map<string, string>()
  // 页面在截图之后又改过：批注的位置是对着旧画面定的。
  let stale = false
  if (board.capture) {
    try { const taken = Date.parse(board.capture.at); for (const file of files) if ((await stat(join(root, file))).mtimeMs > taken + 2000) { stale = true; break } }
    catch (error) { stale = false }
  }
  // 对照图：页面截图与设计稿整页参考图各读一次。
  let page: Image | undefined, design: Image | undefined
  if (board.capture) {
    try { page = decodePng(await readFile(await inside(root, board.capture.image))) }
    catch (error) { warnings.push('页面截图读不到，这次没有对照图：' + (error instanceof Error ? error.message : String(error)).slice(0, 120)) }
  }
  const origin = { x: 0, y: 0 }
  const rootBox = manifest ? nodes.get(manifest.root.nodeId)?.box : undefined
  if (rootBox) { origin.x = rootBox.x; origin.y = rootBox.y }
  const reference = manifest?.root.screenshot?.status === 'ok' && manifest.root.screenshot.path && /\.png$/i.test(manifest.root.screenshot.path) ? manifest.root.screenshot.path : undefined
  if (page && reference) {
    try {
      const raw = decodePng(await readFile(await inside(root, reference)))
      // 参考图常是 2 倍图：缩到和页面根一样宽，两边才能按同一组坐标裁。
      const width = Math.round(rootBox?.width ?? board.capture!.width)
      design = raw.width === width ? raw : scaleImage(raw, width, Math.max(1, Math.round(raw.height * width / raw.width)))
    } catch (error) { warnings.push('设计稿整页参考图读不到，对照图只有页面一侧') }
  }
  const describe = (id: string) => { const node = nodes.get(id), name = specs.get(id)?.name; return { id, ...(name ? { name } : {}), ...(node?.text ? { text: node.text } : {}) } }
  const items: BriefItem[] = []
  for (const item of pending) {
    const node = item.nodeId ? nodes.get(item.nodeId) : undefined
    const entry: BriefItem = { id: item.id, note: item.note, kind: item.kind, box: item.box }
    if (item.nodeId) {
      entry.node = describe(item.nodeId)
      const where = located.get(item.nodeId), skeleton = inSkeleton.get(item.nodeId), values = designValues(specs.get(item.nodeId))
      if (where) entry.where = where
      if (skeleton) entry.skeleton = skeleton
      if (values) entry.design = values
      if (node) entry.page = { box: node.box, ...(node.styles ? { styles: node.styles } : {}) }
    }
    if (item.kind === 'region' && board.capture) {
      const covered = nodesIn(board.capture.nodes, item.box).covers
      if (covered.length) entry.covers = covered.map(target => ({ ...describe(target.id), ...(located.get(target.id) ? { where: located.get(target.id)! } : {}) }))
    }
    if (page) { try { entry.image = await writePair(root, item, page, design, origin) } catch (error) { /* 个别对照图出不来不影响其余 */ } }
    if (item.reopened && item.reply) entry.previous = item.reply
    if (item.carried) entry.carried = true
    items.push(entry)
  }
  const unlocated = items.filter(item => !item.where && !item.covers?.some(target => target.where)).length
  const next = unknownNote + '用户在设计工作室面板里对着页面截图提了 ' + items.length + ' 条批注，逐条处理：'
    + '① 每条的 note 是用户原话，node 是它对着的设计节点，where 是这个节点在实现文件里的位置（文件:行号），skeleton 是它在页面骨架里的位置（设计稿原本的写法），design 是稿面数值，page 是页面上实测的盒子与样式；框选的批注另有 covers（圈住的节点）。'
    + (items.some(item => item.image) ? 'image 是对照图（' + (design ? '左稿面、右页面，' : '只有页面，') + '红框是用户圈的地方）：能看图就先看图再改；看不了图而会话开了识图时，可以用 vision_describe 看这张图。' : '')
    + '② 用户的要求优先于设计稿：note 和稿面数值不一致时照用户说的做——这是用户有意的调整，不要「纠正」回稿面的样子。用户只说了现象（「没对齐」「太挤」「颜色不对」）时，先对照 design 与 page 找出差在哪个值，按稿面改。要求有两种以上差别很大的理解时，先问用户，不要猜。'
    + '③ 只改批注点名的地方：在 where 指的位置定点修改，不整段重写组件、不顺手改别处；尺寸沿用这张页面的单位与写法，data-design 原样保留。' + (unlocated ? '有 ' + unlocated + ' 条没有找到实现位置（节点不在带 data-design 的源码里，或是框选的空白处）：按 box 的位置、对照图和周围节点自己定位。' : '')
    + (items.some(item => item.previous) ? '带 previous 的是用户重新打开的批注：previous 是上一次的处理，用户看了不满意，note 可能已经改写——换一种改法，不要重复上一次的做法。' : '')
    + (items.some(item => item.carried) ? '带 carried 的批注是整页重做之前提的，旧页面上处理过、新页面是重新生成的：对着现在的页面重新做一遍。' : '')
    + (stale ? '注意：截图之后页面又改过，批注的 box 与对照图是旧画面上的位置，以 node / where 为准。' : '')
    + '④ 改完后调用 design_review(stage=annotations, resolved=[{ id, reply }]) 登记：reply 用一句话写改了什么（哪个文件、哪个值从多少改到多少）。做不到或需要用户确认的不要登记，在回复里向用户说明。'
    + '⑤ 再调用 design_review(stage=compare) 核对没有碰坏别处；与批注有关、因用户要求产生的差异不要改回去。最后把每条批注的处理结果告诉用户，并提示用户在面板的「批注调整」里点「重新截取页面」查看效果、继续批注。'
  return { stage: 'annotations', open: items.length, done, ...(board.capture ? { capture: { url: board.capture.url, at: board.capture.at, image: board.capture.image, ...(stale ? { stale: true as const } : {}) } } : {}), items, ...marks, warnings, next }
}

/** 给面板用的概况：批注板加上当前设计稿的参考图在不在。nodes 只在截图换过之后才带（一份有几百个节点）。 */
export async function boardView(root: string, known?: string): Promise<{ board: Board | null; fresh: boolean }> {
  const board = await readBoard(root)
  if (!board) return { board: null, fresh: true }
  const fresh = !board.capture || board.capture.at !== known
  return { board: fresh || !board.capture ? board : { ...board, capture: { ...board.capture, nodes: [] } }, fresh }
}
