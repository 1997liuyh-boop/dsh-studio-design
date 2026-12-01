/**
 * 直连 MasterGo 的设计数据接口：整份节点数据、区块坐标、每个矢量节点的原始 SVG、图层渲染与图片原图。
 *
 * 不经过 Magic 适配器进程：适配器握手时返回的服务说明有四万多字节，超过宿主 MCP 客户端的上限，连接会被直接拒绝；
 * 即使放宽上限，那份说明也会进入会话，要求模型「每个图层各出一个独立 HTML」，与工作室自己的流程相冲突。
 * 这里只取数据，几次 HTTP 请求就够。令牌只放在请求头里，只发往 mastergo.com；图片原图在它的素材域名上，下载时不带令牌。
 */
import { parseSectionList } from './anomalies.ts'
import { parseDsl, type RawDsl } from './designDsl.ts'
import type { Box } from './geometry.ts'

/** 区块清单接口所在的站点。 */
export const MAGIC_ORIGIN = 'https://mastergo.com'

export interface GeometryRequest {
  fileId: string
  /** 设计稿根节点 ID。 */
  layerId: string
  token: string
  /** 接口地址，缺省为 mastergo.com；只接受 https://mastergo.com，避免把令牌发到别处。 */
  address?: string
  fetcher?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
  /** 等待的实现，测试时替换；缺省按真实时间等。 */
  sleep?: (ms: number) => Promise<void>
}

/** 接口限流后最多重试几次、单次最多等多久。接口按分钟计数，一张区块多的页面读到一半就会碰到。 */
export const RATE_RETRIES = 3
export const MAX_RATE_WAIT_MS = 75_000
/** 限流解除的时刻：同一时间的其它请求一起等，不各自去撞。 */
let pausedUntil = 0

/** 等到限流解除；等待期间被取消则抛出。 */
async function waitForQuota(input: GeometryRequest): Promise<void> {
  const wait = pausedUntil - Date.now()
  if (wait <= 0) return
  // 测试替换了等待的实现时不会真的过去这段时间：等完就把记号清掉，免得后面的请求按真实时间再等一遍。
  if (input.sleep) { await input.sleep(wait); pausedUntil = 0; return }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { input.signal?.removeEventListener('abort', stop); resolve() }, wait)
    const stop = () => { clearTimeout(timer); reject(input.signal?.reason instanceof Error ? input.signal.reason : new Error('已取消')) }
    input.signal?.addEventListener('abort', stop, { once: true })
  })
}

interface CallOptions {
  /** 追加的查询参数（fileId 与 layerId 总会带上）。 */
  params?: Record<string, string | number>
  /** 有它时用 POST 发 JSON（fileId 与 layerId 并进请求体）。 */
  body?: Record<string, unknown>
  /** 要二进制返回体时填 application/octet-stream。 */
  accept?: string
}

/** 带令牌请求 mastergo.com 的一个接口，返回状态码与返回体；网络错误转成不含令牌的报错。 */
async function request(path: string, input: GeometryRequest, timeoutMs: number, options: CallOptions = {}): Promise<{ status: number; ok: boolean; body: string; bytes: Buffer; origin: string }> {
  const origin = new URL((input.address ?? MAGIC_ORIGIN).trim())
  if (origin.protocol !== 'https:' || origin.hostname !== 'mastergo.com') throw new Error('设计数据只从 https://mastergo.com 读取')
  if (!input.token) throw new Error('没有填写 MasterGo 个人访问令牌')
  const url = new URL(path, origin.origin)
  if (!options.body) {
    url.searchParams.set('fileId', input.fileId)
    url.searchParams.set('layerId', input.layerId)
    for (const [key, value] of Object.entries(options.params ?? {})) url.searchParams.set(key, String(value))
  }
  const headers: Record<string, string> = { Accept: options.accept ?? 'application/json', 'X-MG-Client': 'dsh-studio-design', 'X-MG-UserAccessToken': input.token }
  if (options.body) headers['Content-Type'] = 'application/json'
  for (let attempt = 0; ; attempt += 1) {
    input.signal?.throwIfAborted()
    await waitForQuota(input)
    const timeout = AbortSignal.timeout(input.timeoutMs ?? timeoutMs)
    try {
      const response = await (input.fetcher ?? fetch)(url, {
        ...(options.body ? { method: 'POST', body: JSON.stringify({ fileId: input.fileId, layerId: input.layerId, ...options.body }) } : {}),
        headers, signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout, redirect: 'error',
      })
      const bytes = Buffer.from(await response.arrayBuffer())
      // 限流：按接口建议的秒数等过去再试（响应头 Retry-After，或返回体里的 retryAfter）。
      if (response.status === 429 && attempt < RATE_RETRIES) {
        const text = bytes.toString('utf8')
        const seconds = Number(response.headers.get('retry-after')) || Number(/"retryAfter"\s*:\s*(\d+)/.exec(text)?.[1]) || 30
        pausedUntil = Math.max(pausedUntil, Date.now() + Math.min(seconds * 1000 + 500, MAX_RATE_WAIT_MS))
        continue
      }
      return { status: response.status, ok: response.ok, body: options.accept ? '' : bytes.toString('utf8'), bytes, origin: origin.origin }
    } catch (error) {
      input.signal?.throwIfAborted()
      throw new Error('无法访问 ' + origin.origin + '：' + (error instanceof Error ? error.message : String(error)).replaceAll(input.token, '[已隐藏]'))
    }
  }
}

/** 接口返回的错误说明：{ code, message } 形式时取 message，否则取返回体开头。 */
function replyMessage(body: string): string {
  try { const value = JSON.parse(body) as { message?: unknown }; if (typeof value.message === 'string' && value.message) return value.message.replace(/\s+/g, ' ').slice(0, 160) } catch (error) { /* 不是 JSON，按文本处理 */ }
  return body.replace(/\s+/g, ' ').slice(0, 120)
}

function rejectAuth(status: number): void {
  if (status === 401 || status === 403) throw new Error('令牌无效，或没有这个文件的权限（HTTP ' + status + '）')
}

/** 整份设计数据的体积上限：超过它的图层不整份读取，退回只读区块坐标。 */
export const MAX_DSL_BYTES = 24_000_000

/**
 * 读取根节点的整份设计数据（节点树与样式表）：每个节点的盒子、文字描边、描边对齐、蒙版、翻转、原图地址都在里面。
 * 一张活动页约一兆、十几秒。
 * @returns 解析后的原始数据；返回体里没有节点树时为 undefined。
 * @throws 令牌无效、没有权限、图层过大、网络不通时抛出带原因的错误（不含令牌）。
 */
export async function fetchDesignDsl(input: GeometryRequest): Promise<RawDsl | undefined> {
  const reply = await request('/mcp/dsl', input, 120_000)
  rejectAuth(reply.status)
  if (!reply.ok) throw new Error('设计数据接口返回 HTTP ' + reply.status + (reply.body ? '：' + reply.body.replace(/\s+/g, ' ').slice(0, 120) : ''))
  if (reply.body.length > MAX_DSL_BYTES) throw new Error('设计数据有 ' + Math.round(reply.body.length / 1_000_000) + ' MB，超过整份读取的上限')
  return parseDsl(reply.body)
}

/**
 * 读取根节点下各区块的整页绝对盒子。
 * @returns 节点 ID → 盒子；接口没有返回区块时为 undefined。
 * @throws 令牌无效、没有文件权限、网络不通或返回体不是预期格式时抛出带原因的错误（不含令牌）。
 */
export async function fetchSectionGeometry(input: GeometryRequest): Promise<Map<string, Box> | undefined> {
  const reply = await request('/mcp/design-sections', input, 60_000)
  const body = reply.body
  rejectAuth(reply.status)
  if (!reply.ok) throw new Error('区块清单接口返回 HTTP ' + reply.status + (body ? '：' + body.replace(/\s+/g, ' ').slice(0, 120) : ''))
  const boxes = parseSectionList(body)
  if (boxes) return boxes
  // 接口用 { code, message, data } 包了一层时，取里面的 data；带错误码时把服务端的说明带出来。
  try {
    const value = JSON.parse(body) as { code?: unknown; message?: unknown; data?: unknown }
    if (value.data !== undefined) { const inner = parseSectionList(JSON.stringify(value.data)); if (inner) return inner }
    if (typeof value.message === 'string' && value.message) throw new Error('区块清单接口没有返回区块：' + value.message.slice(0, 160))
  } catch (error) { if (error instanceof Error && error.message.startsWith('区块清单接口')) throw error }
  return undefined
}

/** 一张设计稿的矢量数据：每个矢量节点的原始 SVG，以及组件实例的属性值。 */
export interface VectorData {
  /** 节点 ID → MasterGo 给出的 SVG 原文（坐标在该节点父容器的坐标系里，翻转与旋转已写成变换）。 */
  svgs: Map<string, string>
  /** 组件实例节点 ID → 属性值（变体）。 */
  props: Map<string, Record<string, string | number | boolean>>
  /** 读了多少个区块。 */
  sections: number
  /** 有标记却没有换出 SVG 的节点数。 */
  unresolved: number
  /** 没读到的区块数与原因（取前几条），它们里面的矢量节点没有图形数据。 */
  failed?: number
  issues?: string[]
}

/** 一次读取最多处理的区块数：超过的设计稿应当缩小范围再读。 */
export const MAX_SECTIONS = 600

interface SectionNode { id?: string; svgShortKey?: string; _variantProps?: Record<string, unknown>; children?: SectionNode[] }

/**
 * 读取每个矢量节点的原始 SVG。
 * MasterGo 的区块数据里矢量节点只带一个短标记，SVG 原文留在服务端；先逐个区块取数据（服务端借此备好这些 SVG），
 * 再把标记当占位符交给「占位符替换」接口，一次换回全部原文。路径数据不经过任何改写。
 * @throws 令牌无效、没有权限、区块过多或接口不可用时抛出带原因的错误（不含令牌）。
 */
export async function fetchVectorSvgs(input: GeometryRequest): Promise<VectorData> {
  const list = await request('/mcp/design-sections', input, 60_000)
  rejectAuth(list.status)
  if (!list.ok) throw new Error('区块清单接口返回 HTTP ' + list.status + '：' + replyMessage(list.body))
  let total = 0
  try { total = Number((JSON.parse(list.body) as { totalSections?: unknown }).totalSections) || 0 } catch (error) { throw new Error('区块清单接口返回的不是预期格式') }
  if (total > MAX_SECTIONS) throw new Error('设计稿有 ' + total + ' 个区块，超过一次读取的上限 ' + MAX_SECTIONS + '；请选更小的图层')
  const keys = new Map<string, string>(), props: VectorData['props'] = new Map()
  const walk = (node: SectionNode) => {
    if (typeof node.id === 'string') {
      if (typeof node.svgShortKey === 'string' && /^[\w#.:-]+$/.test(node.svgShortKey)) keys.set(node.svgShortKey, node.id)
      if (node._variantProps && typeof node._variantProps === 'object') {
        const entries = Object.entries(node._variantProps).filter((entry): entry is [string, string | number | boolean] => ['string', 'number', 'boolean'].includes(typeof entry[1]))
        if (entries.length) props.set(node.id, Object.fromEntries(entries))
      }
    }
    for (const child of node.children ?? []) walk(child)
  }
  // 区块逐个取，同时最多 3 个请求；个别区块失败只是少了它里面的矢量图，不让整次读取作废。失败的最后再补读一轮。
  const issues: string[] = []
  const readSections = async (indexes: readonly number[], concurrency: number): Promise<number[]> => {
    const queue = [...indexes], failed: number[] = []
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length) {
        const index = queue.shift()!
        input.signal?.throwIfAborted()
        try {
          const reply = await request('/mcp/design-sections', input, 60_000, { params: { sectionIndex: index } })
          if (!reply.ok) { failed.push(index); if (issues.length < 3) issues.push('区块 ' + index + '：HTTP ' + reply.status + ' ' + replyMessage(reply.body)); continue }
          const value = JSON.parse(reply.body) as { dsl?: { nodes?: SectionNode[] } }
          for (const node of value.dsl?.nodes ?? []) walk(node)
        } catch (error) { input.signal?.throwIfAborted(); failed.push(index); if (issues.length < 3) issues.push('区块 ' + index + '：' + (error instanceof Error ? error.message : String(error)).slice(0, 120)) }
      }
    }))
    return failed
  }
  let failed = await readSections(Array.from({ length: total }, (_, index) => index), 3)
  if (failed.length) failed = await readSections(failed, 1)
  // 全部标记放进一次请求：服务端换过一次就把备好的 SVG 清掉，分两次的话第二次什么也换不到。
  const svgs = new Map<string, string>()
  if (keys.size) {
    const code = [...keys.keys()].map(key => '<i data-k="' + key + '">@@SVG:' + key + '@@</i>').join('\n')
    const reply = await request('/mcp/apply-design', input, 120_000, { body: { code, targetLang: 'html' } })
    rejectAuth(reply.status)
    if (!reply.ok) throw new Error('矢量图接口返回 HTTP ' + reply.status + '：' + replyMessage(reply.body))
    let patched = ''
    try { patched = String((JSON.parse(reply.body) as { patchedCode?: unknown }).patchedCode ?? '') } catch (error) { throw new Error('矢量图接口返回的不是预期格式') }
    for (const [, key, svg] of patched.matchAll(/<i data-k="([^"]+)">([\s\S]*?)<\/i>/g)) if (svg!.includes('<svg') && keys.has(key!)) svgs.set(keys.get(key!)!, svg!.trim())
  }
  return { svgs, props, sections: total - failed.length, unresolved: keys.size - svgs.size, ...(failed.length ? { failed: failed.length, issues } : {}) }
}

/** 账号没有开通图层渲染：这不是故障，也不用重试。 */
export class RenderUnavailable extends Error {}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * 把一个图层渲染成 PNG（MasterGo 服务端渲染，等同画布截图）。
 * @param nodeId 要渲染的图层；必须在 input.layerId 这个容器里。
 * @throws RenderUnavailable 账号没有开通图层渲染（错误码 10020）；其余失败抛普通错误。
 */
export async function renderLayer(input: GeometryRequest, nodeId: string, scale = 1): Promise<Buffer> {
  const reply = await request('/mcp/render-layers', input, 300_000, { body: { layerIds: [nodeId], scale } })
  if (/"code"\s*:\s*"?10020/.test(reply.body)) throw new RenderUnavailable('这个 MasterGo 账号没有开通图层渲染')
  rejectAuth(reply.status)
  if (!reply.ok) throw new Error('图层渲染接口返回 HTTP ' + reply.status + '：' + replyMessage(reply.body))
  let exportId = ''
  try {
    const value = JSON.parse(reply.body) as { assets?: { exportId?: unknown; layerId?: unknown }[]; skipped?: { reason?: unknown }[] }
    const asset = value.assets?.find(item => item.layerId === nodeId || item.exportId === nodeId) ?? value.assets?.[0]
    if (typeof asset?.exportId === 'string') exportId = asset.exportId
    else throw new Error('图层没有渲染出来' + (typeof value.skipped?.[0]?.reason === 'string' ? '：' + value.skipped[0].reason.slice(0, 120) : ''))
  } catch (error) { throw error instanceof Error && error.message.startsWith('图层没有') ? error : new Error('图层渲染接口返回的不是预期格式') }
  const file = await request('/mcp/export-asset', input, 120_000, { params: { exportId }, accept: 'application/octet-stream' })
  if (!file.ok) throw new Error('渲染结果下载失败（HTTP ' + file.status + '）')
  if (file.bytes.length < 24 || !file.bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('渲染结果不是 PNG 图片')
  return file.bytes
}

/** 单张原图的体积上限。 */
export const MAX_IMAGE_BYTES = 32_000_000

/**
 * 下载图片填充的原图。地址来自设计数据，只接受 mastergo.com 及其子域名的 https 地址，不带令牌、不跟随跳转。
 * @throws 地址不在允许范围、下载失败、为空或超过体积上限时抛出。
 */
export async function downloadImage(address: string, options: { fetcher?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Buffer> {
  let url: URL
  try { url = new URL(address) } catch (error) { throw new Error('原图地址不合法') }
  if (url.protocol !== 'https:' || !(url.hostname === 'mastergo.com' || url.hostname.endsWith('.mastergo.com'))) throw new Error('原图地址不在 mastergo.com 上：' + url.hostname)
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 90_000)
  let response: Response
  try { response = await (options.fetcher ?? fetch)(url, { signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout, redirect: 'error' }) }
  catch (error) { options.signal?.throwIfAborted(); throw new Error('原图下载失败：' + (error instanceof Error ? error.message : String(error))) }
  if (!response.ok) throw new Error('原图下载失败（HTTP ' + response.status + '）')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('原图为空或超过大小上限')
  return bytes
}
