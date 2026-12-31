/**
 * 虚拟画布：读取方式是 Magic（远程团队文件）时，由它代替本机画布回答预读的那几个请求。
 *
 * 预读流程（reader.ts）是照本机画布的三个工具写的：读根节点结构、按区块导出 HTML 与素材、截图。
 * 这里用 MasterGo 的设计数据接口把同样的东西合成出来——结构与样式来自整份节点数据，矢量图来自每个节点的原始 SVG，
 * 位图是图片填充的原图——预读本身一行不用改，后面的规格表、数据异常、设计树、审计也都照旧。
 * 截图要账号开通了图层渲染才有；没开通时预览图、节点整图与整页参考图都记为没有拿到，其余不受影响。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { RawDsl, RawNode } from './designDsl.ts'
import type { ToolCallInput, ToolCallOutcome } from './host.ts'
import { assetStem, documentDsl, graftMerged, hasMask, mergedVectorNodes, prepareDocument, synthesize, type MagicDocument } from './magicExport.ts'
import { downloadImage, fetchDesignDsl, fetchVectorSvgs, renderLayer, RenderUnavailable, type GeometryRequest, type VectorData } from './magicGeometry.ts'

/** 设计数据的来源；测试时换成本地夹具。 */
export interface MagicSource {
  dsl(layerId: string): Promise<RawDsl | undefined>
  vectors(layerId: string): Promise<VectorData>
  image(url: string): Promise<Buffer>
  /** 把一个图层渲染成 PNG；账号没有开通时抛 RenderUnavailable。 */
  render?(layerId: string, nodeId: string, scale: number): Promise<Buffer>
}

/** 直连 mastergo.com 的数据来源。 */
export function magicSource(request: Omit<GeometryRequest, 'layerId'>): MagicSource {
  return {
    dsl: layerId => fetchDesignDsl({ ...request, layerId }),
    vectors: layerId => fetchVectorSvgs({ ...request, layerId }),
    image: url => downloadImage(url, { fetcher: request.fetcher, signal: request.signal }),
    render: (layerId, nodeId, scale) => renderLayer({ ...request, layerId }, nodeId, scale),
  }
}

/** 一次读取里最多单独展开多少种已合并的矢量编组。 */
export const MAX_MERGED_PROBES = 24
/** 值得单独读一次的已合并编组：图层名说明它是蒙版组。接口按分钟限流，不能每个合并编组都去问一遍。 */
const maskLike = /蒙版|遮罩|mask/i

export interface MagicLoad {
  document: MagicDocument
  /** 矢量图没有读到的原因；读到了为空。 */
  vectorIssue?: string
  /** 单独展开了多少个已合并的矢量编组。 */
  expanded: number
}

/** 同时最多跑 limit 个任务。 */
async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => { while (queue.length) await work(queue.shift()!) }))
}

/**
 * 读一个图层的整份设计数据并整理成可以合成导出结构的文档。
 * 矢量图读不到不算失败：结构、文字与位图照常，矢量节点记为缺图形数据。
 * @throws 设计数据本身读不到时抛出（令牌无效、没有权限、图层过大、网络不通）。
 */
export async function loadMagicDocument(source: MagicSource, layerId: string, signal?: AbortSignal): Promise<MagicLoad> {
  let vectorIssue: string | undefined
  const [raw, vectors] = await Promise.all([
    source.dsl(layerId),
    source.vectors(layerId).catch((error: unknown): VectorData => { signal?.throwIfAborted(); vectorIssue = (error instanceof Error ? error.message : String(error)).slice(0, 200); return { svgs: new Map(), props: new Map(), sections: 0, unresolved: 0 } }),
  ])
  if (!raw) throw new Error('接口没有返回这个图层的设计数据，请确认链接里的 layer_id 指向一个画板或容器')
  const svgs = new Map(vectors.svgs)
  // 服务端合并成一张图的编组里如果有蒙版，那张图是错的（见 graftMerged）：按编组单独读一次，把子节点接回来。
  // 实例内部的节点 ID 是「实例/…/母版节点」，单独读取要用最后一段（母版里的那个节点）；同一个母版节点只读一次。
  let expanded = 0
  if (!vectorIssue) {
    const groups = new Map<string, RawNode[]>()
    for (const node of mergedVectorNodes(raw)) { if (!maskLike.test(node.name ?? '')) continue; const key = node.id.split('/').pop()!; groups.set(key, [...(groups.get(key) ?? []), node]) }
    await pool([...groups].slice(0, MAX_MERGED_PROBES), 2, async ([key, targets]) => {
      signal?.throwIfAborted()
      try {
        const sub = await source.dsl(key)
        if (!sub?.nodes[0]?.children?.length || !hasMask(sub.nodes[0])) return
        const subVectors = await source.vectors(key)
        for (const target of targets) { graftMerged(raw, svgs, target, sub, subVectors.svgs); expanded += 1 }
      } catch (error) { signal?.throwIfAborted() /* 读不到就保留合并出来的那张图 */ }
    })
  }
  return { document: prepareDocument(layerId, raw, { svgs, props: vectors.props }), ...(vectorIssue ? { vectorIssue } : {}), expanded }
}

/** 工具参数里的节点：goto 链接取 layer_id，否则就是节点 ID。 */
function targetId(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!/^https?:\/\//i.test(text)) return text
  try { return new URL(text).searchParams.get('layer_id') ?? '' } catch (error) { return '' }
}

/** 没有本机画布时的截图说明。 */
const NO_RENDER = '这个 MasterGo 账号没有开通图层渲染，拿不到截图（预览图、节点整图与整页参考图都没有）'

export class MagicCanvas {
  private readonly documents = new Map<string, Promise<MagicLoad>>()
  private readonly images = new Map<string, Promise<Buffer>>()
  private renderState: 'unused' | 'ok' | 'unavailable' = 'unused'
  private first = ''

  constructor(private readonly source: MagicSource, private readonly signal?: AbortSignal) {}

  /** 预读用的工具执行入口：与宿主的嵌套工具调用同一个签名。 */
  readonly execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const tool = input.name.replace(/^mcp__design_mastergo__/, '')
    const args = (input.arguments && typeof input.arguments === 'object' ? input.arguments : {}) as Record<string, unknown>
    const work = tool === 'get_selection_node' ? this.selection(args) : tool === 'get_frontend_code' ? this.exportBlock(args) : tool === 'get_screenshot' ? this.screenshot(args)
      : Promise.reject(new Error('读取方式是 Magic 时没有这个画布工具：' + tool))
    try {
      // 调用方取消（单次请求到时、整个预读取消）时不再等数据。
      const aborted = new Promise<never>((_resolve, reject) => { const stop = () => reject(input.signal.reason instanceof Error ? input.signal.reason : new Error('已取消')); if (input.signal.aborted) stop(); else input.signal.addEventListener('abort', stop, { once: true }) })
      const text = await Promise.race([work, aborted])
      return { isError: false, content: [{ type: 'text', text }] }
    } catch (error) {
      work.catch(() => undefined)
      return { isError: true, error: { message: error instanceof Error ? error.message : String(error) }, content: [] }
    }
  }

  /** 找到含有这个节点的文档；都没有时把它当作一个新的图层去读（状态帧、同文件里的其他画板）。 */
  private async documentFor(nodeId: string): Promise<MagicLoad> {
    for (const pending of this.documents.values()) {
      const loaded = await pending.catch(() => undefined)
      if (loaded?.document.nodes.has(nodeId)) return loaded
    }
    const pending = loadMagicDocument(this.source, nodeId, this.signal)
    this.documents.set(nodeId, pending)
    // 读失败的不留着，下一次请求可以重试。
    pending.catch(() => { if (this.documents.get(nodeId) === pending) this.documents.delete(nodeId) })
    return pending
  }

  /** 根节点结构：组件实例不展开，内部结构在各自的区块导出里。 */
  private async selection(args: Record<string, unknown>): Promise<string> {
    const id = targetId(args.targetNodeId)
    if (!id) throw new Error('读取方式是 Magic 时读不到「当前选区」：需求里要带 MasterGo 链接（复制链接到所选图层，含 layer_id）')
    const loaded = await this.documentFor(id)
    const result = synthesize(loaded.document, id, { expand: false, standalone: false })
    if (!result) throw new Error('设计数据里没有节点 ' + id)
    if (!this.first) this.first = id
    return '- 节点: ' + result.name + ' (' + id + ')\n代码内容：\n' + result.html
  }

  /** 区块导出：HTML 写进 outDir，矢量图与原图写进它下面的 asset/。 */
  private async exportBlock(args: Record<string, unknown>): Promise<string> {
    const id = targetId(Array.isArray(args.targetNodeIds) ? args.targetNodeIds[0] : undefined)
    const project = typeof args.projectDir === 'string' ? args.projectDir : '', outDir = typeof args.outDir === 'string' ? args.outDir : ''
    if (!id || !project || !outDir) throw new Error('导出缺少节点或输出目录')
    const dir = resolve(project, outDir), within = relative(resolve(project), dir)
    if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) throw new Error('导出目录不在项目目录内')
    const loaded = await this.documentFor(id)
    const result = synthesize(loaded.document, id, { expand: true, standalone: true })
    if (!result) throw new Error('设计数据里没有节点 ' + id)
    await mkdir(dir, { recursive: true })
    for (const asset of result.assets) {
      const path = join(dir, asset.path)
      await mkdir(dirname(path), { recursive: true })
      if (asset.kind === 'svg') { await writeFile(path, asset.content, 'utf8'); continue }
      let pending = this.images.get(asset.url)
      if (!pending) { pending = this.source.image(asset.url); this.images.set(asset.url, pending); pending.catch(() => this.images.delete(asset.url)) }
      await writeFile(path, await pending)
    }
    const file = join(dir, assetStem(result.name, id) + '.html')
    await writeFile(file, result.html, 'utf8')
    return '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + file + '（图片 ' + result.counts.images + '，图标 ' + result.counts.icons + '，图形 ' + result.counts.shapes + '）'
  }

  /** 截图：服务端渲染。账号没开通时第一次就记下来，后面的截图请求直接回绝，不再一个个去问。 */
  private async screenshot(args: Record<string, unknown>): Promise<string> {
    const id = targetId(args.targetNodeId)
    const project = typeof args.projectDir === 'string' ? args.projectDir : ''
    if (!id || !project) throw new Error('截图缺少节点')
    if (!this.source.render || this.renderState === 'unavailable') throw new Error(NO_RENDER)
    const loaded = (await Promise.all(this.documents.values())).find(item => item.document.nodes.has(id))
    const scale = Number(args.scale) > 0 ? Number(args.scale) : 1
    let bytes: Buffer
    try { bytes = await this.source.render(loaded?.document.layerId ?? id, id, scale) }
    catch (error) { if (error instanceof RenderUnavailable) { this.renderState = 'unavailable'; throw new Error(NO_RENDER) } throw error }
    this.renderState = 'ok'
    const node = loaded?.document.nodes.get(id)?.node
    const file = join(resolve(project), '.mastergo', 'export', '.render', assetStem(node?.name ?? 'node', id) + '@' + scale + 'x.png')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, bytes)
    return '✅ 已保存预览图\n- [' + id + '] ' + file
  }

  /** 给设计树用的整份数据：以预读最终选定的根节点为根。 */
  async dsl(rootId?: string): Promise<RawDsl | undefined> {
    const id = rootId || this.first
    if (!id) return undefined
    const loaded = await this.documentFor(id)
    return documentDsl(loaded.document, id)
  }

  /** 这次读取的概况：写进清单，也用来告诉模型哪些东西没有。 */
  async summary(): Promise<{ vectors: number; missingVectors: number; expandedMerged: number; render: 'unused' | 'ok' | 'unavailable'; vectorIssue?: string }> {
    let vectors = 0, missing = 0, expanded = 0, vectorIssue: string | undefined
    for (const pending of this.documents.values()) {
      const loaded = await pending.catch(() => undefined)
      if (!loaded) continue
      vectors += loaded.document.vectors.size; missing += loaded.document.missing.length; expanded += loaded.expanded
      vectorIssue ??= loaded.vectorIssue
    }
    return { vectors, missingVectors: missing, expandedMerged: expanded, render: this.renderState, ...(vectorIssue ? { vectorIssue } : {}) }
  }
}
