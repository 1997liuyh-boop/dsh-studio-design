/** 通过 dsh 既有 Shell 和 Jobs 管理预览进程，不在页面运行命令。 */
import { readdir, stat } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { Project, PreviewState } from './types.ts'

interface OutputRead { text: string; nextOffset: number; lossy: boolean }
interface Execution {
  status: string
  exitCode: number | null
  done: Promise<void>
  kill(): boolean
  observed: { stdout: { readFrom(offset: number): OutputRead }; stderr: { readFrom(offset: number): OutputRead } }
}
/** 与宿主公开能力对应的窄调用接口。 */
export interface PreviewHost {
  shell?: { resolve(input: object): object; execute(spec: object): Promise<Execution> }
  jobs?: {
    start(spec: { kind: 'bash'; label: string; owner: string; output: { channel: 'stdout' | 'stderr'; read(offset: number): OutputRead }[]; run(): { cancel(): void; done: Promise<{ status: 'completed' | 'killed' | 'failed'; detail?: string }> } }): string
    get(id: string, owner: string): { status: string; detail?: string }
    kill(id: string, owner: string, reason: string): string
  }
}
interface Running { owner: string; jobId: string; command: string; execution?: Execution; controller: AbortController; done: Promise<unknown>; error: string; /** 构建产物预览：服务地址、构建输出与构建完成的时间（还在构建时为 0）。 */ built?: { url: string; log: string; at: number } }

/** 不参与构建的目录：依赖、产物、设计稿导出与文档。 */
const SKIPPED = new Set(['node_modules', '.nuxt', '.output', '.git', 'dist', 'docs', '.mastergo', '.playwright-mcp', 'coverage', '.dsh', '.claude'])
/**
 * 项目源码里最近一次修改的时间（毫秒）。用构建产物起的预览不会热更新：源码比上次构建新，就得重新构建。
 * @param root 项目根目录。
 */
export async function newestSource(root: string): Promise<number> {
  let newest = 0, seen = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || seen > 6000) return
    let entries: import('node:fs').Dirent[] = []
    try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) { return }
    for (const entry of entries) {
      if (SKIPPED.has(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (entry.isFile()) { seen += 1; try { const time = (await stat(path)).mtimeMs; if (time > newest) newest = time } catch (error) { /* 读不到的文件不算 */ } }
    }
  }
  await walk(root, 0)
  return newest
}
/** 找一个空闲的本机端口。 */
const freePort = () => new Promise<number>((resolve, reject) => { const server = createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0; server.close(() => resolve(port)) }) })

/** 本工作室创建的任务按真实项目隔离，关闭页面不创建第二个进程。 */
export class Previews {
  private entries = new Map<string, Running>()
  constructor(private host: PreviewHost) {}
  /** 返回当前项目进程、真实输出和从自身日志取得的本机地址。 */
  async snapshot(root: string): Promise<PreviewState> {
    const entry = this.entries.get(root)
    if (!entry || !this.host.jobs) return { state: 'idle', jobId: '', command: '', url: '', log: '' }
    const execution = entry.execution
    const job = this.host.jobs.get(entry.jobId, entry.owner)
    const status = job.status
    const log = [entry.error, entry.built?.log, execution?.observed.stdout.readFrom(0).text, execution?.observed.stderr.readFrom(0).text, status === 'failed' ? '预览启动失败：' + (job.detail || '未返回退出原因，请检查 dsh Shell 日志') : ''].filter(Boolean).join('\n').replace(/\x1b\[[0-9;]*m/g, '').slice(-64000)
    const state = status === 'running' ? execution ? 'running' : 'starting' : ['completed', 'failed', 'killed', 'stopping'].includes(status) ? status as PreviewState['state'] : 'starting'
    let url = ''
    if (execution?.status === 'running' && (!entry.built || entry.built.at > 0)) {
      // 构建产物预览的端口是工作室自己定的，不用从日志里找。
      const found = entry.built?.url ?? log.match(/http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:\/[^\s\u001b<>]*)?/g)?.at(-1)
      if (found) {
        try { const response = await fetch(found, { signal: AbortSignal.timeout(1200), redirect: 'manual' }); await response.body?.cancel(); if (response.status < 500) url = found }
        catch (_notReady) { /* 服务尚未就绪，保留进程和日志。 */ }
      }
    }
    return { state: url ? 'ready' : state, jobId: entry.jobId, command: entry.command, url, log }
  }
  /** 用户明确选择已有脚本后启动，同项目已有活动任务时只返回状态。 */
  async start(project: Project, owner: string, script: string): Promise<PreviewState> {
    const shell = this.host.shell, jobs = this.host.jobs
    if (!shell || !jobs) throw new Error('当前宿主缺少 Shell 或 Jobs 服务，请在 dsh 会话中启动预览')
    if (!owner) throw new Error('请先创建项目会话')
    const previous = await this.snapshot(project.root)
    if (['starting', 'running', 'ready', 'stopping'].includes(previous.state)) return previous
    const manager = project.packageManager.split('@')[0]
    if (!['npm', 'pnpm', 'yarn', 'bun'].includes(manager) || !/^[\w:-]+$/.test(script) || !Object.hasOwn(project.scripts, script)) throw new Error('请选择项目已有的有效脚本')
    const command = manager + ' run ' + script, controller = new AbortController()
    const entry: Running = { owner, jobId: '', command, controller, done: Promise.resolve(), error: '' }
    const output = (channel: 'stdout' | 'stderr') => ({ channel, read: (offset: number): OutputRead => entry.execution?.observed[channel].readFrom(offset) ?? { text: '', nextOffset: offset, lossy: false } })
    entry.jobId = jobs.start({ kind: 'bash', label: '设计预览 · ' + project.name + ' · ' + command, owner, output: [output('stdout'), output('stderr')], run: () => {
      const done = (async () => {
        try {
          entry.execution = await shell.execute(shell.resolve({ command, workdir: project.root, onExpiry: 'none', signal: controller.signal, env: { HOST: '127.0.0.1' } }))
          await entry.execution.done
          return { status: controller.signal.aborted ? 'killed' as const : entry.execution.exitCode === 0 ? 'completed' as const : 'failed' as const, detail: 'exit code: ' + entry.execution.exitCode }
        } catch (failed) { entry.error = failed instanceof Error ? failed.message : '预览进程未能启动，请查看 dsh 日志'; return { status: controller.signal.aborted ? 'killed' as const : 'failed' as const, detail: entry.error } }
      })()
      entry.done = done
      return { done, cancel: () => { controller.abort(); entry.execution?.kill() } }
    } })
    this.entries.set(project.root, entry)
    return this.snapshot(project.root)
  }
  /**
   * dev 脚本起不来时（宿主沙箱里常见：没有权限改写 .nuxt 下的文件）：先跑项目的 build，再用构建产物起服务。
   * 目前只认 Nuxt（产物入口 .output/server/index.mjs）。进程归工作室管，不会随模型的命令行结束而被收走。
   * @param project 目标项目。
   * @param owner 会话 ID。
   */
  async startBuilt(project: Project, owner: string): Promise<PreviewState> {
    const shell = this.host.shell, jobs = this.host.jobs
    if (!shell || !jobs) throw new Error('当前宿主缺少 Shell 或 Jobs 服务，请在 dsh 会话中启动预览')
    if (!owner) throw new Error('请先创建项目会话')
    const manager = project.packageManager.split('@')[0]
    if (project.framework !== 'Nuxt' || !['npm', 'pnpm', 'yarn', 'bun'].includes(manager) || !Object.hasOwn(project.scripts, 'build')) throw new Error('构建后预览目前只支持带 build 脚本的 Nuxt 项目')
    const previous = this.entries.get(project.root)
    if (previous) { previous.controller.abort(); previous.execution?.kill(); await previous.done.catch(() => undefined) }
    const port = await freePort(), build = manager + ' run build', serve = 'node .output/server/index.mjs', controller = new AbortController()
    const entry: Running = { owner, jobId: '', command: build + ' → ' + serve, controller, done: Promise.resolve(), error: '', built: { url: 'http://127.0.0.1:' + port + '/', log: '', at: 0 } }
    const output = (channel: 'stdout' | 'stderr') => ({ channel, read: (offset: number): OutputRead => entry.execution?.observed[channel].readFrom(offset) ?? { text: '', nextOffset: offset, lossy: false } })
    entry.jobId = jobs.start({ kind: 'bash', label: '设计预览 · ' + project.name + ' · 构建后预览', owner, output: [output('stdout'), output('stderr')], run: () => {
      const done = (async () => {
        try {
          const building = await shell.execute(shell.resolve({ command: build, workdir: project.root, onExpiry: 'none', signal: controller.signal, env: {} }))
          entry.execution = building
          await building.done
          entry.built!.log = (building.observed.stdout.readFrom(0).text + '\n' + building.observed.stderr.readFrom(0).text).slice(-8000)
          if (controller.signal.aborted) return { status: 'killed' as const, detail: '已取消' }
          if (building.exitCode !== 0) return { status: 'failed' as const, detail: build + ' 失败，exit code: ' + building.exitCode }
          entry.execution = await shell.execute(shell.resolve({ command: serve, workdir: project.root, onExpiry: 'none', signal: controller.signal, env: { HOST: '127.0.0.1', NITRO_HOST: '127.0.0.1', PORT: String(port), NITRO_PORT: String(port) } }))
          entry.built!.at = Date.now()
          await entry.execution.done
          return { status: controller.signal.aborted ? 'killed' as const : entry.execution.exitCode === 0 ? 'completed' as const : 'failed' as const, detail: 'exit code: ' + entry.execution.exitCode }
        } catch (failed) { entry.error = failed instanceof Error ? failed.message : '预览进程未能启动，请查看 dsh 日志'; return { status: controller.signal.aborted ? 'killed' as const : 'failed' as const, detail: entry.error } }
      })()
      entry.done = done
      return { done, cancel: () => { controller.abort(); entry.execution?.kill() } }
    } })
    this.entries.set(project.root, entry)
    return this.snapshot(project.root)
  }
  /** 当前项目的预览是不是工作室用构建产物起的；是的话返回它的构建完成时间与地址。 */
  builtAt(root: string): { at: number; url: string } | undefined {
    const entry = this.entries.get(root)
    return entry?.built ? { at: entry.built.at, url: entry.built.url } : undefined
  }
  /** 只停止本工作室登记的当前项目任务。 */
  async stop(root: string): Promise<PreviewState> {
    const entry = this.entries.get(root)
    if (entry && this.host.jobs) this.host.jobs.kill(entry.jobId, entry.owner, '用户停止设计预览')
    return this.snapshot(root)
  }
  /** 卸载时取消并等待本工作室拥有的进程。 */
  async dispose(): Promise<void> {
    for (const entry of this.entries.values()) { entry.controller.abort(); entry.execution?.kill() }
    await Promise.all([...this.entries.values()].map(entry => entry.done))
    this.entries.clear()
  }
}
