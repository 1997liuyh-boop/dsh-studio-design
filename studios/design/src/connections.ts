import type { ConnectionSpec, ConnectionStatus } from './types.ts'

/** Cordis 子插件拥有 MCP 传输；工作室不实现自己的 JSON-RPC。 */
export interface McpFiber { await(): Promise<unknown>; dispose(): Promise<unknown> }
export type StartMcp = (config: Record<string, unknown>) => Promise<McpFiber>
/**
 * 能读取设计稿的工具。前三个是本机画布（Vibe）适配器的；其余是 Magic 适配器的。
 * Magic 的工具名自带 mcp__ 前缀（适配器的 tools/list 返回 mcp__getDsl、mcp__getDesignSections……，
 * 宿主登记成 mcp__design_mastergo__mcp__getDsl）；以前这里写成单下划线的 mcp_getDsl，一个也对不上，
 * 连接明明成功却报「MCP 未提供设计读取工具」。设了 MG_NO_PREFIX 的适配器没有前缀，一并认。
 */
const mastergoReaders = ['get_frontend_code', 'get_selection_node', 'get_selection_code',
  'mcp__getDesignSections', 'mcp__getDsl', 'mcp__getD2c', 'mcp__getPageLayers', 'getDesignSections', 'getDsl', 'getD2c', 'getPageLayers', 'mcp_getDsl', 'mcp_getD2c']
const mastergoTools = [...mastergoReaders, 'get_screenshot', 'get_selection_image', 'get_variables', 'agent_sync_design',
  'mcp__getMeta', 'mcp__extractSvg', 'mcp__applyDesign', 'mcp__getComponentLink', 'mcp__getExportList', 'mcp__downloadExportAssets', 'mcp__renderLayers', 'extractSvg', 'applyDesign', 'getComponentLink']
const toolName = (name: string, tool: string) => 'mcp__design_' + name + '__' + tool
/**
 * 工具调用超时：MasterGo 读取整页或大区块时桌面端解析常超过 60 秒（1920×5989 的首页节点实测 1–3 分钟），
 * 过早超时会让模型反复整页重试；Reborn 只读本地知识库，保持 60 秒。
 */
export const toolCallTimeouts = { mastergo: 180_000, reborn: 60_000 } as const
/**
 * 服务说明（MCP 握手时服务端返回的 instructions）的字节上限。宿主默认 32768，超出即拒绝连接；
 * MasterGo 的 Magic 适配器从 0.2.10 起说明就超过了这个数（0.2.24 是 47018 字节），按默认值根本连不上，
 * 报出来只有一句「initial connection or tool synchronization failed」。Reborn 是内置服务，说明很短，保持默认。
 */
export const instructionLimits = { mastergo: 262_144, reborn: 32_768 } as const

/** 每条连接串行变更，断线后根据真实工具是否存在显示状态。 */
export class Connections {
  private fibers = new Map<string, McpFiber>()
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false
  private pending = new Set<McpFiber>()
  private statuses: Record<'mastergo' | 'reborn', ConnectionStatus> = {
    mastergo: { state: 'disconnected', message: '请运行 MasterGo 桌面端并打开设计文档' },
    reborn: { state: 'disconnected', message: '连接后可查询真实参数与示例' },
  }
  constructor(private start: StartMcp, private hasTool: (name: string) => boolean) {}
  /** 已完成握手后仍检查工具是否在线。 */
  snapshot(): typeof this.statuses {
    return Object.fromEntries(Object.entries(this.statuses).map(([name, status]) => [name, status.state === 'connected' && !status.tools?.some(tool => (name === 'reborn' || mastergoReaders.includes(tool)) && this.hasTool(toolName(name, tool))) ? { state: 'error', message: 'MCP 已断开，请重新连接' } : { ...status }])) as typeof this.statuses
  }
  /** 显式连接；失败时释放半启动子插件并保留可重试的错误。 */
  connect(name: 'mastergo' | 'reborn', spec: ConnectionSpec, cwd: string): Promise<void> {
    const task = this.queue.then(async () => {
      if (this.closed) throw new Error('设计工作室已卸载')
      await this.disconnectOne(name)
      if (!spec.command) throw new Error('MCP 启动命令为空')
      this.statuses[name] = { state: 'connecting', message: '正在连接' }
      let fiber: McpFiber | undefined
      try {
        fiber = await this.start({ serverName: 'design_' + name, transport: 'stdio', ...spec, cwd, env: spec.env ?? {}, toolCallTimeoutMs: toolCallTimeouts[name], maxInstructionBytes: instructionLimits[name], failOnStartupError: true, reconnect: { enabled: false, initialDelayMs: 1000, maxDelayMs: 30000, maxAttempts: 3 } })
        this.pending.add(fiber)
        if (this.closed) throw new Error('设计工作室已卸载')
        await fiber.await()
        if (this.closed) throw new Error('设计工作室已卸载')
        const tools = (name === 'reborn' ? ['get_component'] : mastergoTools).filter(tool => this.hasTool(toolName(name, tool)))
        if (!tools.some(tool => name === 'reborn' || mastergoReaders.includes(tool))) throw new Error('MCP 未提供设计读取工具，请检查适配器的工具列表后重连')
        this.fibers.set(name, fiber)
        this.statuses[name] = { state: 'connected', message: '工具已就绪', tools }
      } catch (error) {
        if (fiber) await fiber.dispose()
        this.statuses[name] = { state: 'error', message: '连接失败，请检查启动命令、网络及桌面端文档后重连' }
        // 宿主把真实原因放在 cause 里（如服务说明超限、启动超时、工具登记失败），外层只有一句笼统的话：带出来才知道该查什么。
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
        throw cause && error instanceof Error && !error.message.includes(cause) ? new Error(error.message + '（' + cause.slice(0, 160) + '）', { cause: error.cause }) : error
      } finally { if (fiber) this.pending.delete(fiber) }
    })
    this.queue = task.catch(() => {})
    return task
  }
  private async disconnectOne(name: 'mastergo' | 'reborn'): Promise<void> {
    const fiber = this.fibers.get(name)
    if (fiber) { await fiber.dispose(); this.fibers.delete(name) }
    this.statuses[name] = { state: 'disconnected', message: '已断开' }
  }
  /** 项目切换仅释放 MasterGo；省略名称时释放全部连接。 */
  async disconnect(name?: 'mastergo' | 'reborn'): Promise<void> {
    const task = this.queue.then(async () => { if (name) await this.disconnectOne(name); else { await this.disconnectOne('mastergo'); await this.disconnectOne('reborn') } })
    this.queue = task.catch(() => {})
    await task
  }
  /** 卸载后拒绝新连接。 */
  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all([...this.pending].map(fiber => fiber.dispose()))
    await this.disconnect()
  }
}
