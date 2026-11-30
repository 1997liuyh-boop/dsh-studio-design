import type { ConnectionSpec, Snapshot } from './types.ts'

/** 本机画布与远程团队文件采用各自的官方适配器。令牌仅通过进程环境传递。 */
export function mastergoSpec(address: string, version: string, service: 'vibe' | 'magic' = 'vibe'): ConnectionSpec {
  const url = new URL(address.trim())
  if (service === 'vibe' && (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error('Vibe 服务地址应为本机 HTTP 地址，例如 http://127.0.0.1:30678')
  if (service === 'magic' && (url.protocol !== 'https:' || url.hostname !== 'mastergo.com')) throw new Error('Magic 服务地址应为 https://mastergo.com')
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('服务地址只能填写来源地址，不含路径或凭据')
  if (!/^(?:latest|\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.test(version)) throw new Error('适配器版本应为完整版本号或 latest')
  return { command: 'npx', args: ['-y', '@mastergo/' + service + '-mcp@' + version, '--url=' + url.origin] }
}

/** 额外参数留在自定义模式，避免表单改写用户命令。 */
export function mastergoForm(spec: ConnectionSpec): { mode: 'visual' | 'custom'; service: 'vibe' | 'magic'; address: string; version: string } {
  const fallback = { mode: 'custom' as const, service: 'vibe' as const, address: 'http://127.0.0.1:30678', version: 'latest' }
  if (!['npx', 'npx.cmd'].includes(spec.command) || spec.args.length !== 3 || spec.args[0] !== '-y') return fallback
  const match = spec.args[1].match(/^@mastergo\/(vibe|magic)-mcp@(.+)$/)
  if (!match || !spec.args[2].startsWith('--url=')) return fallback
  const service = match[1] === 'magic' ? 'magic' : 'vibe', version = match[2], address = spec.args[2].slice(6)
  try { mastergoSpec(address, version, service); return { mode: 'visual', service, address, version } }
  catch (error) { return fallback /* 不损坏无法由表单表示的配置。 */ }
}

/**
 * 连接实际运行的官方适配器：不只认表单能表示的 `npx -y @mastergo/<服务>-mcp@<版本> --url=…`，
 * 也认直接用 node 启动适配器入口文件的写法（`node …/@mastergo/vibe-mcp/dist/index.js --url=…`，
 * 常见于为了跳过 npx 每次联网检查而改的配置）。只要命令行里出现适配器包名和合法的服务地址就算。
 * 认不出时返回 null：那才是真正的自定义连接，工作室不替它探测画布，也不做预读。
 */
export function mastergoAdapter(spec: ConnectionSpec): { service: 'vibe' | 'magic'; address: string } | null {
  const form = mastergoForm(spec)
  if (form.mode === 'visual') return { service: form.service, address: form.address }
  const words = [spec.command, ...spec.args]
  const service = words.map(word => /@mastergo[\\/](vibe|magic)-mcp(?![\w-])/.exec(word)?.[1]).find(Boolean) as 'vibe' | 'magic' | undefined
  if (!service) return null
  // 地址写成 --url=<地址> 或 --url <地址>
  const inline = spec.args.find(arg => arg.startsWith('--url='))?.slice(6)
  const address = inline ?? spec.args[spec.args.indexOf('--url') + 1]
  if (!address || (inline === undefined && !spec.args.includes('--url'))) return null
  try { mastergoSpec(address, 'latest', service); return { service, address: new URL(address.trim()).origin } }
  catch { return null }
}

/** 只读取本机状态中的画布标识，不向页面或模型暴露服务令牌。 */
export async function mastergoCanvas(spec: ConnectionSpec): Promise<NonNullable<Snapshot['mastergoCanvas']>> {
  const form = mastergoAdapter(spec)
  if (!form) return { state: 'unavailable', message: '自定义连接：请通过实际设计读取工具验证文档' }
  if (form.service === 'magic') return { state: 'remote', message: 'Magic 读取远程团队文件，需要个人访问令牌和文件权限' }
  try {
    const response = await fetch(form.address + '/api/status', { signal: AbortSignal.timeout(2500), redirect: 'error' })
    if (!response.ok) throw new Error('status ' + response.status)
    const value = await response.json() as Record<string, unknown>
    const documentId = typeof value.documentId === 'string' ? value.documentId : ''
    const pageId = typeof value.documentPageId === 'string' ? value.documentPageId : ''
    return Number(value.wsClientNum) > 0 && documentId ? { state: 'ready', message: '画布已连接', documentId, pageId }
      : { state: 'offline', message: '服务已启动，画布未连接。请在 MasterGo 打开设计文件并开启该文件的 MCP' }
  } catch (error) { return { state: 'offline', message: '无法连接本机 MasterGo，请检查桌面端 MCP 地址和端口' } }
}

/** 需求里的 MasterGo 文件链接：到空白、尖括号或中文标点与括号为止（链接后面常紧跟「（悬停）」「，」之类的说明）。 */
const mastergoLink = /https:\/\/mastergo\.com\/file\/\d+[^\s<>（）()，。；、「」【】“”"']*/

/** 从用户明确指定的 MasterGo 链接读取目标，不用当前选区替换它。 */
export function mastergoTarget(request: string): { fileId: string; pageId: string; nodeId: string } | null {
  const link = request.match(mastergoLink)?.[0]
  if (!link) return null
  const url = new URL(link.replace(/&amp;/g, '&'))
  // page_id=M 是 MasterGo 链接里「文件默认页」的标记，不是页面的真实 ID：Vibe 适配器拿它与画布页面 ID 逐字比较，
  // 会直接报 TargetNodePageMismatch。当作未指定页面，由节点 ID 定位。
  const page = url.searchParams.get('page_id') || ''
  return { fileId: url.pathname.split('/')[2], pageId: page === 'M' ? '' : page, nodeId: url.searchParams.get('layer_id') || '' }
}

/**
 * 链接旁写明的状态名：前面的「状态 悬停：」「悬停态：」「登录态 」，或后面括号里的「（悬停）」。
 * @param before 链接所在行里链接之前的文字。
 * @param after 链接之后紧跟的文字。
 */
export function linkLabel(before: string, after: string): string | undefined {
  const explicit = /(?:状态|狀態|state)\s*[「“"']?\s*([^「」“”"'：:\s][^「」“”"'：:]{0,19}?)\s*[」”"']?\s*[:：]\s*$/i.exec(before)?.[1]
  if (explicit) return explicit.trim()
  // 「悬停态：」必须带冒号：否则「读取这个状态 <链接>」这样的普通句子会被当成状态名。
  const suffixed = /(?:^|[\s，,；;、（(])([^\s，,；;、：:（）()]{1,12})(?:态|態|状态|狀態)\s*[:：]\s*$/.exec(before)?.[1]
  if (suffixed) return suffixed.trim()
  const trailing = /^\s*[（(]\s*([^）)\n]{1,16}?)\s*(?:态|態|状态|狀態)?\s*[）)]/.exec(after)?.[1]
  return trailing?.trim() || undefined
}

/**
 * 请求里的全部 MasterGo 链接（去重、保持顺序）：第一条是基础帧，其余是同一文件的其他状态——
 * 整页的状态画板，或某个节点 / 组件的另一个状态。链接旁写了状态名时带上 label。
 */
export function mastergoTargets(request: string): { fileId: string; pageId: string; nodeId: string; label?: string }[] {
  const seen = new Set<string>(), targets: { fileId: string; pageId: string; nodeId: string; label?: string }[] = []
  for (const match of request.matchAll(new RegExp(mastergoLink.source, 'g'))) {
    const target = mastergoTarget(match[0])
    if (!target) continue
    const key = target.fileId + '/' + target.pageId + '/' + target.nodeId
    if (seen.has(key)) continue
    seen.add(key)
    const lineStart = request.lastIndexOf('\n', match.index!) + 1
    const label = linkLabel(request.slice(lineStart, match.index!), request.slice(match.index! + match[0].length, match.index! + match[0].length + 24))
    targets.push(label ? { ...target, label } : target)
  }
  return targets
}
