/**
 * 第二条几何通道：直接向 MasterGo 的区块清单接口要整页绝对坐标，用来补上导出结构里缺失的位置、纠正写偏的位置。
 *
 * 不经过 Magic 适配器进程：适配器握手时返回的服务说明有四万多字节，超过宿主 MCP 客户端的上限，连接会被直接拒绝；
 * 即使放宽上限，那份说明也会进入会话，要求模型「每个图层各出一个独立 HTML」，与工作室自己的流程相冲突。
 * 这里只需要一份坐标，一次 HTTP 请求就够。令牌只放在请求头里，只发往 mastergo.com。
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
}

/** 带令牌请求 mastergo.com 的一个只读接口，返回状态码与返回体；网络错误转成不含令牌的报错。 */
async function request(path: string, input: GeometryRequest, timeoutMs: number): Promise<{ status: number; ok: boolean; body: string; origin: string }> {
  const origin = new URL((input.address ?? MAGIC_ORIGIN).trim())
  if (origin.protocol !== 'https:' || origin.hostname !== 'mastergo.com') throw new Error('设计数据只从 https://mastergo.com 读取')
  if (!input.token) throw new Error('没有填写 MasterGo 个人访问令牌')
  const url = new URL(path, origin.origin)
  url.searchParams.set('fileId', input.fileId)
  url.searchParams.set('layerId', input.layerId)
  const timeout = AbortSignal.timeout(input.timeoutMs ?? timeoutMs)
  try {
    const response = await (input.fetcher ?? fetch)(url, { headers: { Accept: 'application/json', 'X-MG-Client': 'dsh-studio-design', 'X-MG-UserAccessToken': input.token }, signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout, redirect: 'error' })
    return { status: response.status, ok: response.ok, body: await response.text(), origin: origin.origin }
  } catch (error) {
    input.signal?.throwIfAborted()
    throw new Error('无法访问 ' + origin.origin + '：' + (error instanceof Error ? error.message : String(error)).replaceAll(input.token, '[已隐藏]'))
  }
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
  if (reply.status === 401 || reply.status === 403) throw new Error('令牌无效，或没有这个文件的权限（HTTP ' + reply.status + '）')
  if (!reply.ok) throw new Error('设计数据接口返回 HTTP ' + reply.status + (reply.body ? '：' + reply.body.replace(/\s+/g, ' ').slice(0, 120) : ''))
  if (reply.body.length > MAX_DSL_BYTES) throw new Error('设计数据有 ' + Math.round(reply.body.length / 1_000_000) + ' MB，超过整份读取的上限')
  return parseDsl(reply.body)
}

/**
 * 读取根节点下各区块的整页绝对盒子。
 * @returns 节点 ID → 盒子；接口没有返回区块时为 undefined。
 * @throws 令牌无效、没有文件权限、网络不通或返回体不是预期格式时抛出带原因的错误（不含令牌）。
 */
export async function fetchSectionGeometry(request: GeometryRequest): Promise<Map<string, Box> | undefined> {
  const origin = new URL((request.address ?? MAGIC_ORIGIN).trim())
  if (origin.protocol !== 'https:' || origin.hostname !== 'mastergo.com') throw new Error('区块坐标只从 https://mastergo.com 读取')
  if (!request.token) throw new Error('没有填写 MasterGo 个人访问令牌')
  const url = new URL('/mcp/design-sections', origin.origin)
  url.searchParams.set('fileId', request.fileId)
  url.searchParams.set('layerId', request.layerId)
  const timeout = AbortSignal.timeout(request.timeoutMs ?? 60_000)
  let response: Response
  try {
    response = await (request.fetcher ?? fetch)(url, { headers: { Accept: 'application/json', 'X-MG-Client': 'dsh-studio-design', 'X-MG-UserAccessToken': request.token }, signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout, redirect: 'error' })
  } catch (error) {
    request.signal?.throwIfAborted()
    throw new Error('无法访问 ' + origin.origin + '：' + (error instanceof Error ? error.message : String(error)).replaceAll(request.token, '[已隐藏]'))
  }
  const body = await response.text()
  if (response.status === 401 || response.status === 403) throw new Error('令牌无效，或没有这个文件的权限（HTTP ' + response.status + '）')
  if (!response.ok) throw new Error('区块清单接口返回 HTTP ' + response.status + (body ? '：' + body.replace(/\s+/g, ' ').slice(0, 120) : ''))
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
