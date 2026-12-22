import { readFile } from 'node:fs/promises'
import type { ConnectionSpec, Project, SetupTarget, SetupTest, Workspace } from './types.ts'
import { runTest, testMastergo } from './setupTests.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mastergoAdapter, mastergoCanvas, mastergoTarget, mastergoTargets } from './mastergo.ts'
import { syncInteractions } from './interactions.ts'
import { Store, settings } from './storage.ts'
import { catalog, inside, inspectProject, object, readOptional, text } from './project.ts'
import { Connections } from './connections.ts'
import { childDirectory } from './childDirectory.ts'
import { AgentConnections } from './agentConnections.ts'
import { participation } from './participation.ts'
import { designPrompt, workspaceInstructions } from './prompt.ts'
import { restoreBrief } from './brief.ts'
import { restorePrompt } from './restorePrompt.ts'
import { backupDir, pageExists, pagePathOf, placeSkeletonAssets, previousRestore, retireFiles, writeSkeletonPage, type PlacedAssets, type PreviousRestore, type WrittenPage } from './skeletonAssets.ts'
import { resetRounds } from './rounds.ts'
import { ANNOTATION_TASK, BOARD_DIR, annotationBrief, boardView, captureBoard, carryBoard, editBoard, readBoard, resolveAnnotations, type BoardEdit } from './annotations.ts'
import { capturePage } from './annotationSnapshot.ts'
import { COMPARE_REPORT_PATH, checklistPreviewUrl, readManifestForCompare } from './compare.ts'
import { renderBackdrops, type BackdropGroup } from './skeletonBackdrop.ts'
import { renderSnapshot } from './skeletonSnapshot.ts'
import { describeSelfCheck } from './skeletonCheck.ts'
import { JOURNAL_PATH, appendJournal, describeOutcome } from './journal.ts'
import { Reviews, customAllowances, reachablePreview, reviewPatterns, transpiledPages } from './review.ts'
import { ManifestSeals } from './manifestSeal.ts'
import { locatePlaywright, playwrightMeasurer } from './measure.ts'
import { playwrightDriver } from './interact.ts'
import { installComponents, locateRegistry, type InstallReport } from './install.ts'
import { authorizationFailure, MANIFEST_PATH, manifestSummary, preRead, requestedWholeImages, restackSkeleton, reusableManifest, type Manifest } from './reader.ts'
import { LEGACY_STACK, defaultStack, requestedStack, stackChoices, stackIds, stackOf, type Stack, type StackId } from './skeletonStack.ts'
import { requestedSlices } from './externalSlices.ts'
import { declaredFontFamilies } from './anomalies.ts'
import { fetchDesignDsl, fetchSectionGeometry } from './magicGeometry.ts'
import { MagicCanvas, magicSource } from './magicCanvas.ts'
import type { PromptMapping } from './componentMap.ts'
import { loadKnowledge } from './knowledge.ts'
import { resolveMapping } from './knowledgeMapping.ts'
import { loadComponentMap, recordUnmapped } from './componentMapStore.ts'
import type { Host, DesignAgent, AgentContext } from './host.ts'
import { randomUUID } from 'node:crypto'
import { nestedToolExecutor } from './toolExecution.ts'
import { runVisualAudit, type VisualAudit, type VisualFinding, type VisualTile } from './visualAudit.ts'
import { syncSource, locateSource } from './source.ts'
import { Previews, newestSource, type PreviewHost } from './preview.ts'
import { applyEngineering } from './engineering/index.ts'
import { studioTasks } from './engineering/prompt.ts'
import { plainStructureHints, projectUiPackages, resolveLibrary, type ComponentLibrary, type LibraryChoice } from './library.ts'
import { projectConvertsRpx, resolveUnit, rpxSetup, unitQuestion, withDesignWidth, type DesignUnit, type UnitPlan } from './unit.ts'

/** 清单原文，供来源凭据核对；文件不存在时为空串（核对必然不通过）。 */
const readManifestText = async (root: string): Promise<string> => (await readOptional(root, MANIFEST_PATH, 8_000_000)) ?? ''

/** 插件注册名与安装包一致。 */
export const name = 'dsh-studio-design'
/** 会话目录、工具和参与投影由宿主提供。 */
export const inject = ['studioProjects', 'tools', 'sessions', 'agents', 'sessionProjections', 'systemPrompt']
/** 构建时注入的 studio.json 声明；tasks 是输入框 @ 候选里的快捷任务。 */
declare const STUDIO_PROJECT: { name: string; icon: string; description: string; tasks?: { id: string; label: string; description?: string; text: string }[] }

/** 注册工作区设计工具与页面；任务始终使用执行会话的目录。 */
export async function apply(ctx: Host): Promise<void> {
  const store = new Store()
  const seals = new ManifestSeals()
  // plan / check 与 design_workspace 用同一份知识库判定：每次按当前生效的知识库目录读取（内置快照、本地目录或 GitHub 同步的版本）。
  // 组件库模式按会话记录：design_workspace 决定后，同一会话的 plan / check / compare 用同一个结论；
  // 会话里还没准备过任务（如宿主重启后直接调用审计）时回退到项目设置。
  const modes = new WeakMap<object, ComponentLibrary>()
  /** 每个会话本次任务的基础单位；check 与 compare 按它核对。 */
  const units = new WeakMap<object, UnitPlan>()
  /** 每个会话选定的技术栈（工具参数或需求里写的）：确认方案的那次调用没再带时沿用。 */
  const stacks = new WeakMap<object, StackId>()
  /** 刚向用户问过单位的会话：只有这时工具参数里的 unit 才算用户的回答。 */
  /** 已经给出还原方案、等用户确认的会话：值是方案对应的根节点，确认调用要对得上。 */
  const briefed = new WeakMap<object, string>()
  // 还原方案里向用户交代过「这张稿以前还原过，这次整页重做」的会话：确认之后旧文件让位，不用再问一遍。
  const redo = new WeakMap<object, PreviousRestore>()
  // 看图验收：各会话看过的对照图（图没变就沿用结论），以及看图后端出故障的时间（十分钟内不再尝试）。
  const visualSeen = new WeakMap<object, Map<string, { same: boolean; findings: VisualFinding[] }>>()
  const visualDown = new WeakMap<object, { at: number; reason: string }>()
  /** 各项目上次用的单位：只用来给提问的选项排序，不代替用户回答。 */
  const lastUnits = new Map<string, DesignUnit>()
  const reviews = new Reviews(seals, () => loadKnowledge(knowledgeDir()), async (owner, root) => modes.get(owner) ?? ((await store.workspace(root)).library || undefined), owner => units.get(owner))
  let config = await store.loadSettings(), closed = false
  const builtin = fileURLToPath(new URL('../reborn/', import.meta.url))
  /** 工作室安装目录：长驻子进程的工作目录不能落在它里面。 */
  const installRoot = fileURLToPath(new URL('../', import.meta.url))
  // 宿主启动时装着的版本。工作室升级后宿主不重启，内存里跑的仍是旧代码：每次准备设计任务时与磁盘上的版本对一下，不一致就直说。
  const installedVersion = async () => { try { return String(JSON.parse(await readFile(join(installRoot, 'package.json'), 'utf8')).version ?? '') } catch (error) { return '' } }
  const runningVersion = await installedVersion()
  const staleNote = async () => { const current = await installedVersion(); return current && runningVersion && current !== runningVersion ? '设计工作室已经升级到 ' + current + '，但宿主还在运行启动时加载的 ' + runningVersion + '：这次还原用的是旧版规则。先把这一点原样告诉用户，请其完全退出并重新打开 DSH 后再还原；用户明确要求继续时才往下做。' : '' }
  // 几何与像素审计用的 Playwright 不随插件打包：从目标项目、插件目录、宿主工作目录或 DSH_HARNESS_ROOT 解析，找不到时审计阶段说明原因。
  // 审计时预览没起来：用项目自己的 dev / start / preview 脚本经 dsh Shell 与 Jobs 启动（宿主侧），等它报出本机地址。
  const startPreview = async (project: Project, sessionId: string, signal: AbortSignal): Promise<string | { failure: string } | undefined> => {
    const script = ['dev', 'start', 'serve', 'preview'].find(name => Object.hasOwn(project.scripts, name))
    if (!script) return { failure: 'package.json 里没有 dev / start / serve / preview 脚本' }
    // 等预览报出地址：脚本退出了就把它输出的末尾带回去，模型与用户才知道为什么起不来（端口被占、目录没有写权限……）。
    const waitFor = async (attempts: number, timeoutNote: string): Promise<string | { failure: string }> => {
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        signal.throwIfAborted()
        const state = await previews.snapshot(project.root)
        if (state.url) return state.url
        if (['failed', 'completed', 'killed'].includes(state.state)) return { failure: state.command + ' 已退出（' + state.state + '）：' + state.log.trim().split('\n').slice(-8).join(' ⏎ ') }
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
      return { failure: timeoutNote }
    }
    // 上一次已经确认 dev 起不来、改用构建产物预览的项目，这次直接构建，不再白等一次 dev。
    let first: string | { failure: string } = { failure: '' }
    if (!previews.builtAt(project.root)) {
      try { await previews.start(project, sessionId, script) }
      catch (error) { return { failure: error instanceof Error ? error.message : String(error) } }
      first = await waitFor(45, '等了 90 秒，项目脚本还没有报出本机地址')
      if (typeof first === 'string') return first
    }
    // dev 起不来（宿主沙箱里常见：没有权限改写 .nuxt 下的文件）：工作室自己构建，再用构建产物起服务。
    if (project.framework !== 'Nuxt' || !Object.hasOwn(project.scripts, 'build')) return first
    try { await previews.startBuilt(project, sessionId) }
    catch (error) { return { failure: first.failure + ' ⏎ 改用构建后预览也没有成功：' + (error instanceof Error ? error.message : String(error)) } }
    const built = await waitFor(180, '构建后预览等了 6 分钟还没有起来')
    return typeof built === 'string' ? built : { failure: (first.failure ? first.failure + ' ⏎ ' : '') + '改用构建后预览也没有成功：' + built.failure }
  }
  // 工作室用构建产物起的预览不会热更新：源码比上次构建新，比对前先重新构建，否则量到的是旧页面。
  const refreshBuiltPreview = async (project: Project, sessionId: string, signal: AbortSignal): Promise<string | undefined> => {
    const built = previews.builtAt(project.root)
    if (!built || built.at === 0) return undefined
    const state = await previews.snapshot(project.root)
    if (state.url && await newestSource(project.root) <= built.at) return state.url
    const started = await startPreview(project, sessionId, signal)
    return typeof started === 'string' ? started : undefined
  }
  const playwrightFor = (root: string) => locatePlaywright({ explicit: process.env.DSH_PLAYWRIGHT_MODULE, roots: [root, fileURLToPath(new URL('./', import.meta.url)), process.cwd(), process.env.DSH_HARNESS_ROOT ?? ''] })
  const measurerFor = async (root: string, signal: AbortSignal) => {
    const module = await playwrightFor(root)
    return module ? playwrightMeasurer({ module, signal }) : undefined
  }
  // 合成装饰背景图也用宿主侧的浏览器；找不到 Playwright 时不合成，骨架里的装饰图层照旧逐层摆放。
  const backdropsFor = async (root: string, signal: AbortSignal) => {
    const module = await playwrightFor(root)
    return module ? (preview: { url: string; width: number }, groups: readonly BackdropGroup[]) => renderBackdrops({ module, url: preview.url, width: preview.width, groups, signal }) : undefined
  }
  // 骨架自检要把骨架渲染出来截图，同样用宿主侧的浏览器；找不到 Playwright 时不做自检。
  const snapshotFor = async (root: string, signal: AbortSignal) => {
    const module = await playwrightFor(root)
    return module ? (preview: { url: string; width: number }) => renderSnapshot({ module, url: preview.url, width: preview.width, signal }) : undefined
  }
  // 交互断言同样在宿主侧用 Playwright 执行，模型不必在沙箱里起浏览器。
  const driverFor = async (root: string, signal: AbortSignal) => {
    const module = await playwrightFor(root)
    return module ? playwrightDriver({ module, signal }) : undefined
  }
  const lifetime = new AbortController()
  const previews = new Previews({ get shell() { return ctx.get('shell') as PreviewHost['shell'] }, get jobs() { return ctx.get('jobs') as PreviewHost['jobs'] } })
  const start = (owner: AgentContext) => async (value: Record<string, unknown>) => {
    // 使用宿主同版本的 MCP 实现，保留 Agent 的工具作用域。
    const specifier = '@deepseek-ai/dsh-mcp-client'
    const plugin: object = await import(specifier)
    return owner.plugin(plugin, value)
  }
  const connections = new Connections(start(ctx), name => !!ctx.tools.get(name))
  const scoped = new AgentConnections(agent => start(agent.ctx), (agent, name) => !!ctx.tools.get(name, agent))
  let mutations: Promise<unknown> = Promise.resolve()
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = mutations.then(() => { if (closed) throw new Error('设计工作室正在卸载'); return operation() })
    mutations = task.catch(() => { /* 调用者接收错误，队列继续接受后续重试。 */ })
    return task
  }
  // 设计稿预读按会话串行，但不进入配置队列：一次预读可能持续十几分钟，不能挡住设置页与预览请求。
  const readers = new Map<DesignAgent, Promise<unknown>>()
  function serial<T>(agent: DesignAgent, operation: () => Promise<T>): Promise<T> {
    const task = (readers.get(agent) ?? Promise.resolve()).then(() => { if (closed) throw new Error('设计工作室正在卸载'); return operation() })
    readers.set(agent, task.catch(() => {}))
    return task
  }
  const codeRoot = () => config.rebornSource === 'local' || config.rebornSource === 'github' && config.rebornCommit ? config.rebornRoot : ''
  const sourceRoot = () => config.rebornSource === 'github' && config.rebornKnowledge === false ? '' : codeRoot()
  const knowledgeDir = () => join(sourceRoot() || builtin, 'knowledge')
  const source = () => ({ kind: codeRoot() ? config.rebornSource! : 'builtin', root: codeRoot() || builtin, knowledge: sourceRoot() ? 'repository' as const : 'builtin' as const, commit: config.rebornCommit || '', contentCommit: config.rebornContentCommit || '', repository: config.rebornCachedRepository || config.rebornRepository || '' })
  const builtinSpec = () => ({ command: process.execPath, args: [fileURLToPath(new URL('./reborn-mcp.js', import.meta.url)), '--kb-dir', join(sourceRoot() || builtin, 'knowledge'), '--spec-dir', join(builtin, 'spec')] })
  const connectReborn = async () => {
    if (connections.snapshot().reborn.state === 'connected') return
    // 工作目录放在安装目录之外：子进程持有工作目录的句柄，设在安装目录里会让 Windows 上的升级换不掉目录
    await connections.connect('reborn', config.reborn.command ? config.reborn : builtinSpec(), await childDirectory(store.dir, installRoot))
  }
  ctx.effect(() => async () => { closed = true; lifetime.abort(); await mutations; await Promise.all(readers.values()); await previews.dispose(); await scoped.dispose(); await connections.dispose() }, '设计工作室：结束在途操作并关闭连接')
  try { if (!config.reborn.command) await connectReborn() }
  catch (error) { /* Connections 保留失败状态，设置页可重试。 */ }

  // 项目研发（原研发工作室）：代码知识图谱、项目体检、迭代方案与编码准则，界面在「项目工作区」里。
  // 它出错不该连累设计稿流程：注册失败时页面上的研发工作台报告原因，其余功能照常。
  let engineering: Awaited<ReturnType<typeof applyEngineering>> | undefined, engineeringIssue = ''
  try { engineering = await applyEngineering(ctx, { skillsDir: fileURLToPath(new URL('../skills/', import.meta.url)), tasks: studioTasks() }) }
  catch (error) { engineeringIssue = error instanceof Error ? error.message : String(error) }

  /** 配置流程各步骤最近一次测试结果；设置变化后对应步骤的结果作废。 */
  const tests = new Map<SetupTarget, SetupTest>()

  function context(sessionId: unknown) {
    if (sessionId === undefined || sessionId === '') return null
    const id = text(sessionId, 256)
    const sessions = ctx.get('sessions') as { get(id: string): { header: { cwd?: string } } | undefined }
    const session = sessions.get(id)
    if (!session?.header.cwd) throw new Error('此会话没有工作区，请先在 dsh 打开项目会话')
    const agents = ctx.get('agents') as { get(id: string): DesignAgent | undefined }
    return { sessionId: id, root: session.header.cwd, agent: agents.get(id) }
  }
  const snapshot = async (sessionId?: unknown) => {
    const selected = context(sessionId)
    let project = null, projectError = ''
    if (selected) {
      try { project = await inspectProject(selected.root) }
      catch (error) { projectError = error instanceof Error ? error.message : '项目读取失败' }
    }
    return { context: selected ? { sessionId: selected.sessionId, root: selected.root } : null, settings: { ...config, mastergoToken: '' }, mastergoTokenSet: !!config.mastergoToken, mastergoCanvas: await mastergoCanvas(config.mastergo), project, projectError,
      workspace: project ? await store.workspace(project.root) : null,
      components: await catalog(join(sourceRoot() || builtin, 'knowledge')),
      connections: { ...connections.snapshot(), mastergo: selected?.agent ? scoped.peek(selected.agent)?.snapshot().mastergo ?? connections.snapshot().mastergo : connections.snapshot().mastergo },
      source: source(), tests: Object.fromEntries(tests) }
  }
  ctx.effect(() => ctx.sessionProjections.register(participation), '设计工作室：会话参与投影')
  ctx.effect(() => ctx.systemPrompt.section({ name: 'studio-design-workspace', order: 920, interpolate: false,
    text: workspaceInstructions }), '设计工作室：工作区调用指引')
  ctx.effect(() => ctx.tools.register({
    name: 'design_workspace', description: '准备当前会话的设计任务，读取实际工作区、组件映射并返回实施指引。rules 归纳项目设计规则，无需 MasterGo；read 只读选区；generate 实现用户需求（task 缺省即 generate，request 只给 MasterGo 链接也可）；optimize 重新通过 MCP 读取指定节点并优化已有实现；sync 仅用于明确授权的画布同步。自动准备当前会话的 MasterGo；请求含 layer_id 链接时由工作室按区块预读设计稿、导出素材并写入 docs/design/mastergo-manifest.json，并把组件实例与识别出的结构（下划线输入、角标、互斥选择组、展开收起列表）交给 Reborn 知识库判定组件与取值，再把清单与判定交给模型；预读条件不满足时返回 preRead.reason 说明原因；request 里可含同一文件的多条画板链接，第一条为默认态，其余为状态帧，差异写入 manifest.stateDeltas，交互规范同步到 docs/design/interactions.yaml；其余链接也可以只是某个组件的另一个变体或一个弹层（可写成「状态 悬停：<链接>」），工作室判断它是整页状态、某个节点的另一个状态还是新增内容再比较。返回的预读摘要里 states 是稿面已经给出的状态样式表（同款节点之间真正不同的样式）与只出现一种状态的组件。library 决定是否使用 Reborn 组件库：none 时不建映射表、不问知识库、不安装组件，返回一套原生实现指引；不传时按需求原文与项目设置决定。generate 与 optimize 必须有基础单位（rpx = 移动端稿、随屏幕等比缩放；px = 桌面稿、原样像素）：用户在需求里写了（「单位 rpx」「使用 px」）就直接用；没写时本工具返回 needs=unit 与一个提问，此时不读设计稿，把提问原样转给用户，拿到回答后带 unit 重新调用。',
    parameters: { type: 'object', properties: { task: { type: 'string', enum: ['rules', 'read', 'generate', 'optimize', 'sync'] }, request: { type: 'string', maxLength: 8000, description: '用户需求原文；可含多条 MasterGo 链接（第一条默认态，其余状态画板）与「交互 <节点>：<触发> → <响应>」行、「切图 <稿面节点>[ 背景]：<切图图层的链接 / 节点 ID / 项目里的图片路径>」行（设计稿外的切图对应哪个节点）' }, preRead: { type: 'boolean', description: '是否由工作室预读设计稿，默认 true；传 false 时模型自行按区块读取' }, confirm: { type: 'boolean', description: '用户已经确认还原方案：generate / optimize 第一次调用会返回 needs=confirm 与一页还原方案，把它原样给用户，用户确认后带 confirm=true 再调用一次（request 保持原文）' }, adjustments: { type: 'string', maxLength: 2000, description: '用户确认还原方案时提的调整，原话（如「标题用文字不用整图」「奖品区不要拆组件」）；没有就不传' }, page: { type: 'string', maxLength: 300, description: '页面文件路径，相对项目根（如 app/pages/activity.vue、src/pages/activity/index.vue；扩展名跟技术栈走——Vue 是 .vue，React 是 .tsx，单页 HTML 是 .html）。confirm=true 时带上：工作室会把页面骨架直接写成这个文件，你不用自己把骨架抄成页面。路径由你按项目的路由约定和用户的需求定，不用问用户；还原方案里有「已有页面」一节时就传那里写的路径（用户确认方案即同意整页重做，旧文件先备份再覆盖）；别的已有文件不会被覆盖，工作室会让你先问用户' }, overwrite: { type: 'boolean', description: 'page 指向的文件已经存在时怎么办，照用户的回答传：true = 整页重做（旧文件备份到 docs/design/backup/ 后用页面骨架覆盖）；false = 保留旧页面，在它上面修改。用户没有表态时不要传' }, library: { type: 'string', enum: ['reborn', 'none'], description: '本次任务的实现方式：reborn 使用 Reborn 组件库，none 不使用组件库（语义化原生标签 + Tailwind，复用项目已有组件）。用户明确说了才传；不传时按需求原文里的说法、再按项目设置决定，默认 reborn' }, stack: { type: 'string', enum: [...stackIds], description: '本次还原的技术栈：vue-tailwind / vue-css（Vue 单文件组件，样式写 Tailwind 类或 <style scoped>）、uniapp-css（uni-app 页面：标签是 view / text / image，样式写 <style scoped>）、react-tailwind / react-css（React 函数组件，样式写 Tailwind 类或 CSS Modules）、html-tailwind / html-css（一份独立的 HTML 页面）。用户点名了才传（如看过还原方案后说「技术栈用 React + Tailwind」）；不传时按需求原文里的说法、再按项目依赖决定。选 uni-app、React 或单页 HTML 时不使用 Reborn 组件库；单页 HTML 的单位固定是 px' }, unit: { type: 'string', enum: ['rpx', 'px'], description: '本次设计稿的基础单位。只在本工具上一次返回 needs=unit、并且用户已经回答之后才传，值为用户的回答；其余情况不要传——需求原文里写了单位时工具自己会读到，没写时工具会先提问，不得替用户选择' } }, required: ['request'], additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(input, execution) {
      const args = object(input), task = args.task === undefined ? 'generate' : text(args.task, 32)
      if (task !== 'rules' && task !== 'read' && task !== 'generate' && task !== 'optimize' && task !== 'sync') throw new Error('未知设计任务')
      const target = mastergoTarget(text(args.request, 8000))
      // 第二条起的链接是同一文件的状态画板（如「首页/登录态」），逐帧预读后与默认态比较。
      const frameTargets = target ? mastergoTargets(text(args.request, 8000)).slice(1).filter(frame => frame.fileId === target.fileId && frame.nodeId && frame.nodeId !== target.nodeId) : []
      // 只给链接时补上固定需求，模型不必再追问；原文保留在后面供核对。固定需求的说法跟随本次的组件库模式。
      const bare = text(args.request, 8000).trim()
      const linkOnly = !!target && bare.replace(/https:\/\/mastergo\.com\/file\/\S+/g, '').trim().length < 4
      const requestFor = (library: ComponentLibrary) => !linkOnly ? bare : (library === 'none'
        ? '按链接节点 1:1 还原为页面：不使用组件库，优先复用项目已有组件，其余用语义化原生标签与 Tailwind 实现，素材用导出原图，完成后在设计稿基准宽度截图核对。链接：'
        : '按链接节点 1:1 还原为页面：优先复用项目组件与 Reborn 组件，素材用导出原图，完成后在设计稿基准宽度截图核对。链接：') + bare
      type Prepared = { blocked: string } | { agent: DesignAgent; project: Project; workspace: Workspace; connection: Connections | undefined; canvas: Awaited<ReturnType<typeof mastergoCanvas>> | undefined; mismatch: string; imageInput: 'supported' | 'unsupported' | 'unknown'; choice: LibraryChoice; request: string; unit?: UnitPlan; magicDirect: boolean; stack: Stack; stackPicked: boolean; libraryForced: boolean }
      const prepared = await enqueue<Prepared>(async () => {
        execution.signal.throwIfAborted()
        const agent = execution.agent
        if (!agent?.session.header.cwd) throw new Error('请先在 dsh 工作区打开项目会话，再 @设计工作室')
        const project = await inspectProject(agent.session.header.cwd)
        const workspace = await store.workspace(project.root)
        // 组件库模式：工具参数 → 需求原文（「不使用组件库」「使用 Reborn 组件库」）→ 项目设置 → 默认使用 Reborn。
        const libraryChoice = resolveLibrary({ explicit: args.library, request: bare, project: workspace.library })
        // 技术栈：工具参数 → 需求原文 → 这个会话上次选的 → 按项目依赖给默认值。
        const pickedStack = task === 'generate' || task === 'optimize' ? stackOf(args.stack)?.id ?? requestedStack(bare) ?? stacks.get(agent) : undefined
        if (pickedStack) stacks.set(agent, pickedStack)
        // Reborn 是 Web 端的 Vue 组件库：选了 uni-app / React / 单页 HTML，或项目本身是 uni-app、React 时，这次不使用组件库。
        const libraryForced = libraryChoice.library !== 'none' && (project.platform === 'uniapp' || (pickedStack ? stackOf(pickedStack)!.framework !== 'vue' : /^(?:React|Next\.js)$/.test(project.framework)))
        const choice: LibraryChoice = libraryForced ? { library: 'none', source: 'argument' } : libraryChoice
        // 用组件库还原、又没点名技术栈时保持原来的写法（Vue + Tailwind）；不使用组件库时看项目装了什么。
        const stack = stackOf(pickedStack ?? (choice.library === 'none' ? defaultStack(project) : LEGACY_STACK))!
        const request = requestFor(choice.library)
        modes.set(agent, choice.library)
        // 基础单位：生成与优化任务必须由用户给出。需求里没写就先问，问完再读稿——在连接 MasterGo 与预读之前返回，不占画布请求。
        let unit: UnitPlan | undefined
        if (task === 'generate' || task === 'optimize') {
          // 单位不再单独提问：需求里写了或参数里带了就用它，否则读完稿按设计稿宽度给建议，放进还原方案和布局、切图一起请用户确认。
          const resolved = resolveUnit({ explicit: args.unit, request: bare, asked: true })
          if (resolved) { unit = { ...resolved, ...(resolved.unit === 'rpx' ? { projectReady: projectConvertsRpx(project.config, project.dependencies) } : {}) }; units.set(agent, unit); lastUnits.set(project.root, unit.unit) }
          else units.delete(agent)
          // 单页 HTML 不经过构建，没有人替它换算 rpx：单位固定是 px，不用再问。
          if (stack.framework === 'html') { unit = { unit: 'px', source: resolved?.source ?? 'answer' }; units.set(agent, unit) }
        } else units.delete(agent)
        if (task === 'generate' || task === 'optimize') { reviews.reset(agent); reviews.allow(agent, customAllowances(request)) }
        const connection = task === 'rules' ? undefined : scoped.get(agent)
        const canvas = task === 'rules' ? undefined : await mastergoCanvas(config.mastergo)
        // 读取方式是 Magic、设置里有令牌、需求里的链接带文件与图层：工作室直接向 MasterGo 的数据接口读取并预读，不启动 Magic 适配器
        //（它的服务说明有四万多字节，进了会话会要求「每个图层各出一个独立 HTML」，与工作室的流程打架）。
        const magicDirect = (task === 'generate' || task === 'optimize' || task === 'read') && args.preRead !== false
          && mastergoAdapter(config.mastergo)?.service === 'magic' && !!config.mastergoToken && !!target?.fileId && !!target.nodeId
        execution.signal.throwIfAborted()
        if (connection) {
          try {
            if (canvas?.state === 'offline') throw new Error(canvas.message)
            // 链接与激活画布不一致不再直接拒绝：Vibe 读取工具按链接里的 documentId 定位，目标文件在桌面端另一个标签页打开时同样能读；
            // 真正未打开时读取会返回 409 或超时，由预读或 instructions 要求模型停止并提示用户切换文件。
            if (mastergoAdapter(config.mastergo)?.service === 'magic' && !config.mastergoToken) throw new Error('请在设计工作室设置中填写 MasterGo 个人访问令牌，并确认团队文件权限')
            // 不使用组件库的任务不依赖 Reborn MCP：它连不上也不该挡住设计稿读取。
            if (choice.library === 'reborn') await connectReborn()
            execution.signal.throwIfAborted()
            if (connection.snapshot().mastergo.state !== 'connected' && !magicDirect) await connection.connect('mastergo', { ...config.mastergo, env: config.mastergoToken ? { MG_MCP_TOKEN: config.mastergoToken } : {} }, project.root)
          } catch (error) {
            execution.signal.throwIfAborted()
            return { blocked: JSON.stringify({ ready: false, root: project.root, target, canvas, issue: error instanceof Error ? error.message.replaceAll(config.mastergoToken || '\0', '[已隐藏]') : '设计稿连接失败', instructions: '尚未读取设计稿。停止页面生成、素材替换和画布修改，保留原文件。明确说明连接问题；不能使用想象或其他文档代替。修复连接后重试 design_workspace。' }) }
          }
        }
        const mismatch = canvas?.state === 'ready' && target && (target.fileId !== canvas.documentId || target.pageId && target.pageId !== canvas.pageId)
          ? '链接指向的文件或页面不是 MasterGo 当前激活画布（当前 ' + canvas.documentId + ' / ' + canvas.pageId + '）。读取按 documentId 定位；若返回未打开、409 或超时，停止并请用户在 MasterGo 切换到该文件和页面，不要改读当前选区。'
          : ''
        const selected = agent.session.requestHeader?.()?.config
        const llm = ctx.get('llm') as { resolveModelInfo(provider: string, model: string, signal: AbortSignal): Promise<{ inputModalities?: readonly string[] }> } | undefined
        let imageInput: 'supported' | 'unsupported' | 'unknown' = 'unknown'
        if (task !== 'rules' && llm && selected?.provider && selected.model) {
          const model = await llm.resolveModelInfo(selected.provider, selected.model, execution.signal)
          if (model.inputModalities) imageInput = model.inputModalities.includes('image') ? 'supported' : 'unsupported'
        }
        return { agent, project, workspace, connection, canvas, mismatch, imageInput, choice, request, unit, magicDirect, stack, stackPicked: !!pickedStack, libraryForced }
      })
      if ('blocked' in prepared) return prepared.blocked
      const { agent, project, workspace, connection, canvas, mismatch, imageInput, choice, request, magicDirect, unit, stack, stackPicked, libraryForced } = prepared
      /** 设计稿根节点宽度：预读后才知道，用来算单位换算系数。 */
      let designWidth: number | undefined
      /** 预读写出的完整清单：还原方案从它整理。 */
      let rawManifest: Manifest | undefined
      const plain = choice.library === 'none'
      /** 不使用组件库时，预读识别出的结构（下划线输入、角标、互斥选择组等）翻译成的原生写法提示。 */
      let structure: string[] = []
      // 预读：Vibe 连接就绪且链接带 layer_id 时，由工作室按区块读取并落盘；模型随后只读本地文件。
      let manifest: object | undefined, reused = false, preReadIssue = '', mapping: PromptMapping | undefined, interactions: object | undefined, installation: InstallReport | undefined
      /** 项目里已经存在、含这次设计稿节点的整树转写页面：在上面打补丁过不了静态检查，开工前就要说。 */
      let transpiled: { file: string; nodes: number }[] = []
      // 没有链接时读取画布当前选区（工作室首页按钮与「读取当前选区」提示词走这条路），根节点 ID 由返回头部给出。
      // 预读条件不满足时记下原因：以前这里静默退回「模型自行读取」，模型和用户都不知道规格表、结构判定与几何审计为什么全没了。
      const wantsPreRead = (task === 'generate' || task === 'optimize' || task === 'read') && args.preRead !== false
      const adapter = mastergoAdapter(config.mastergo)
      const preReadBlocked = !wantsPreRead ? ''
        : magicDirect ? ''
        : connection?.snapshot().mastergo.state !== 'connected' ? 'MasterGo 连接未就绪'
        : !adapter ? 'MasterGo 的连接命令不是工作室能识别的适配器写法（命令行里需要出现 @mastergo/vibe-mcp 与 --url=本机地址），工作室无法替它探测画布和预读；在设计工作室设置里改用表单配置，或把命令改成直接启动 @mastergo/vibe-mcp'
        : adapter.service !== 'vibe' ? '读取方式是 Magic（远程团队文件）时，工作室按链接直接读取设计数据来预读，但这次需求里没有带图层的 MasterGo 链接（Magic 读不到「当前选区」）。请在 MasterGo 里对要还原的图层「复制链接」（链接里要有 layer_id），把链接写进需求后重试'
        : canvas?.state !== 'ready' ? '画布未就绪：' + (canvas?.message ?? '请在 MasterGo 桌面端打开设计文件并开启 MCP')
        : typeof ctx.tools.execute !== 'function' ? '当前宿主版本不支持工具内嵌调用' : ''
      const canPreRead = wantsPreRead && !preReadBlocked
      if (canPreRead) {
        const signal = AbortSignal.any([execution.signal, lifetime.signal])
        const source = { fileId: target?.fileId ?? canvas?.documentId ?? '', pageId: target?.pageId ?? canvas?.pageId ?? '', nodeId: target?.nodeId || undefined }
        const outcome = await serial(agent, async () => {
          const frames = frameTargets.map(frame => ({ pageId: frame.pageId || source.pageId, nodeId: frame.nodeId, ...(frame.label ? { label: frame.label } : {}) }))
          // 用户确认方案后的那次调用沿用给方案时读的那份稿：需求里有「优化」「重新读取」或点名了整图，也不再读第二遍。
          const briefedNode = args.confirm === true ? briefed.get(agent) : undefined, confirming = !!briefedNode && (!source.nodeId || source.nodeId === briefedNode)
          const previous = await reusableManifest(project.root, confirming ? briefedNode : source.nodeId, confirming ? '' : task === 'optimize' ? '重新读取 ' + request : request, source, frames.map(frame => frame.nodeId), magicDirect ? 'magic' : 'canvas')
          // 只复用工作室自己写出的清单：模型手写或改过的清单内容与凭据对不上，直接重新预读覆盖它
          // 骨架是按某个单位写的：这次的单位与它不一致时重新预读，让骨架按新单位重写。
          const sameUnit = !unit || !previous?.layoutPlan?.unit || previous.layoutPlan.unit.unit === unit.unit
          // 上次没截到整页参考图（没有它就出不了整页对比图）：不是在确认方案的话就重新读一遍，再截一次。
          const noReference = !confirming && !magicDirect && previous?.root?.screenshot?.status === 'failed'
          if (previous && sameUnit && !noReference && await seals.verify(project.root, await readManifestText(project.root))) {
            // 骨架是按某个技术栈写的：这次换了，就从落盘的元素树重写一遍，不重读设计稿；元素树不在（旧清单）或单位换不过来时才重新预读。
            if (!previous.layoutPlan?.skeleton || (previous.layoutPlan.stack ?? LEGACY_STACK) === stack.id) { reused = true; return previous }
            const restacked = await restackSkeleton(project.root, previous, stack.id)
            if (restacked) { await seals.seal(project.root); reused = true; return restacked }
          }
          const fonts = declaredFontFamilies(Object.values(project.config).filter((value): value is string => typeof value === 'string'))
          if (magicDirect) {
            // 虚拟画布：结构、矢量图与原图都直接来自 MasterGo 的设计数据接口，预读流程照常走。
            const magic = new MagicCanvas(magicSource({ fileId: source.fileId, token: config.mastergoToken!, signal }), signal)
            const result = await preRead({ execute: magic.execute, signal }, { root: project.root, target: source, readVariables: false, frames, request, dsl: rootId => magic.dsl(rootId), declaredFonts: fonts, wholeImageNodes: requestedWholeImages(request), externalSlices: requestedSlices(request), backdrops: await backdropsFor(project.root, signal), snapshot: await snapshotFor(project.root, signal), unit, stack: stack.id, magic: () => magic.summary() })
            if (!result.ok) { preReadIssue = result.issue.replaceAll(config.mastergoToken!, '[已隐藏]'); return undefined }
            await seals.seal(project.root)
            return result.manifest
          }
          const executor = await nestedToolExecutor(ctx, execution)
          // 第二条几何通道：设置里填了 MasterGo 个人访问令牌时，直接向 MasterGo 请求一次区块清单（整页绝对坐标），纠正导出里缺失或写偏的位置。
          // 不经过 Magic 适配器：它的服务说明超过宿主上限会连不上，说明内容进入会话后还会和工作室的流程打架。读不到只是少了这层校正，原因写进 manifest.geometry。
          const token = config.mastergoToken
          // 没贴链接、读的是当前选区时，根节点 ID 要等预读读到根结构才知道，由预读传进来；选中的是多画板容器时传进来的是选作默认态的那块画板。
          const safeGeometry = token && source.fileId ? (rootId: string) => fetchSectionGeometry({ fileId: source.fileId, layerId: rootId, token, signal }) : undefined
          // 整份设计数据：同一个令牌、同一个站点，多一次请求（一张活动页约十几秒）。读到了就不再单独请求区块坐标；读不到退回区块坐标。
          const safeDsl = token && source.fileId ? (rootId: string) => fetchDesignDsl({ fileId: source.fileId, layerId: rootId, token, signal }) : undefined
          const result = await preRead({ execute: executor, agent, rootCallId: execution.rootCallId ?? execution.callId, parent: execution.token, signal }, { root: project.root, target: source, readVariables: !mismatch, frames, request, geometry: safeGeometry, dsl: safeDsl, declaredFonts: fonts, wholeImageNodes: requestedWholeImages(request), externalSlices: requestedSlices(request), backdrops: await backdropsFor(project.root, signal), snapshot: await snapshotFor(project.root, signal), unit, stack: stack.id })
          if (!result.ok) { preReadIssue = result.issue; return undefined }
          await seals.seal(project.root)
          return result.manifest
        })
        execution.signal.throwIfAborted()
        designWidth = outcome?.root.width
        rawManifest = outcome
        if (outcome && (task === 'generate' || task === 'optimize')) transpiled = await transpiledPages(project.root, [outcome.root.nodeId, ...outcome.blocks.map(block => block.nodeId)])
        if (outcome && plain) {
          // 不使用组件库：不建映射表、不问知识库、不往项目里装组件；结构信号只作为原生写法的提示。
          structure = plainStructureHints(outcome.signals ?? [])
          manifest = manifestSummary(outcome, reused)
          if (task === 'generate' || task === 'optimize') interactions = await syncInteractions(project.root, outcome, request)
        } else if (outcome) {
          // 映射表：实例名与项目 docs/design/component-map.json 匹配，未命中的登记到实现清单；项目没有映射表时写出默认骨架。
          const known = new Set((await catalog(join(sourceRoot() || builtin, 'knowledge'))).map(component => component.id))
          const map = await loadComponentMap(project.root, { create: true, known })
          // 判定 = 映射表 + Reborn 知识库：结构信号交给知识库的信号规则（强制），映射表没覆盖的实例交给配方表（建议）。
          const result = resolveMapping(map.rules, outcome, await loadKnowledge(knowledgeDir()))
          await recordUnmapped(project.root, result)
          mapping = { path: map.path, source: map.source, rules: map.rules, result }
          // 映射命中的组件（含伴随组件）由工作室在实现前装进项目，模型不再在沙箱里跑包管理器。
          if (task === 'generate' || task === 'optimize') {
            // 强制的命中与知识库建议的组件都提前装好：建议的组件装不上，模型就只能退回自写。
            const required = [...new Set([...result.matched, ...(result.suggested ?? [])].flatMap(hit => [hit.rule.component, ...(hit.rule.with ?? [])]))].filter(id => known.has(id))
            try { installation = await installComponents(project.root, required, { registry: await locateRegistry({ explicit: process.env.REBORN_REGISTRY_DIR || config.rebornRegistry, roots: [config.rebornRoot, builtin] }), cli: process.env.DSH_REBORN_CLI, signal: execution.signal }) }
            catch (error) { installation = { installed: [], skipped: [], failed: required.map(id => ({ id, reason: error instanceof Error ? error.message : String(error) })), npmDependencies: [], missingShared: [], method: 'none' } }
          }
          manifest = manifestSummary(outcome, reused, { path: map.path, source: map.source, created: map.created, warnings: map.warnings, total: result.total,
            matched: result.matched.filter(hit => hit.rule.origin !== 'signal').map(hit => ({ name: hit.name, nodeIds: hit.nodeIds, component: hit.rule.component })),
            structural: result.matched.filter(hit => hit.rule.origin === 'signal').map(hit => ({ name: hit.name, nodeIds: hit.nodeIds, component: hit.rule.component, with: hit.rule.with, requires: hit.rule.requires, evidence: hit.evidence, usage: hit.usage })),
            suggested: (result.suggested ?? []).map(hit => ({ name: hit.name, nodeIds: hit.nodeIds, component: hit.rule.component, with: hit.rule.with })),
            hints: result.hints, unmatched: result.unmatched, ignored: result.ignored.map(hit => hit.name) })
          // 交互规范：按区块、实例与状态帧补骨架，并把需求里的「交互 …：… → …」写回 docs/design/interactions.yaml。
          if (task === 'generate' || task === 'optimize') interactions = await syncInteractions(project.root, outcome, request)
        }
      }
      // 没有预读时也按项目映射表渲染提示词里的【组件】段（存在即用，不新建文件）。
      if (!mapping && task !== 'rules' && !plain) mapping = await loadComponentMap(project.root)
      if (preReadIssue) await appendJournal(project.root, 'error', '第一步 · 设计稿没有读到', preReadIssue)
      if (preReadIssue) return JSON.stringify({ ready: false, root: project.root, target, canvas, issue: preReadIssue, instructions: magicDirect || authorizationFailure(preReadIssue)
        ? '设计稿未读到。停止页面生成和素材替换，保留原文件；把上述原因告诉用户（令牌是否有这个文件的权限、链接里的 layer_id 是否指向画板或容器、网络是否能访问 mastergo.com），待其确认后重试 design_workspace。不能用想象或旧稿代替。'
        : '设计稿未读到。停止页面生成和素材替换，保留原文件；把上述原因告诉用户，待其在 MasterGo 中打开目标文件并选中图层后重试 design_workspace。不能用想象或旧稿代替。' })
      const installNote = installation ? '\n\n【组件安装】工作室已按映射命中把缺失的 Reborn 组件装进项目（数据）：' + JSON.stringify(installation) + '。installed 为本次写入、skipped 为项目已有；failed 的组件按 get_install_command 由用户在沙箱外安装；npmDependencies 列出组件引用但 package.json 没有的包，先在清单「已知差异」记录并提示用户安装，不要自己运行包管理器；missingShared 是组件引用的共享文件（lib / composables），缺失时按 Reborn 文档补齐。' : ''
      const unreadNote = !manifest && preReadBlocked && task !== 'read' ? plain
        ? '\n\n【未预读】工作室这次没有预读设计稿，原因：' + preReadBlocked + '。没有预读就没有规格表、状态样式表和结构提示，design_review(stage=compare) 也不可用，尺寸与样式只能靠你自己逐节点核对：读到节点后把每个节点的宽高、内边距、间距、字号、行高、字重、颜色、圆角、描边、阴影记进实现清单再动手，同款节点之间的样式差异（选中 / 未选中、展开 / 收起）单独列出。报告开头向用户说明本次未经工作室预读与几何审计以及上述原因，不要当成正常流程略过。'
        : '\n\n【未预读】工作室这次没有预读设计稿，原因：' + preReadBlocked + '。没有预读就没有规格表、结构判定和知识库建议，design_review(stage=compare) 也不可用，组件选型只能靠你自己把关：读到节点后，把实例名、变体、子节点名，连同能从结构里量出来的特征（只有底边一条线的输入 = underline-field、图标或头像角上的数字 = corner-badge、一列同款项里只有一项带底色 = selection-list、每行「标题 + 加减号」且有一行展开 = accordion、文字 + 下拉箭头 = select-trigger）作为 signals，稿面的宽高、圆角、描边作为 style，整批传给 mcp__design_reborn__match_design_nodes，按返回的 component / requires / resolved 实现；写完模板调 mcp__design_reborn__check_usage 自查。报告开头向用户说明本次未经工作室预读与几何审计以及上述原因，不要当成正常流程略过。' : ''
      const transpiledNote = transpiled.length ? '\n\n【已有页面是整树转写的】' + transpiled.map(item => item.file + '（' + item.nodes + ' 处 data-node-id）').join('、') + ' 是以前把导出 HTML 整树转写出来的页面，里面就有这次设计稿的节点。在它上面修改、或写脚本对照新旧导出给它打补丁，都过不了 design_review(stage=check)，后面的 compare 也就做不了。这次按区块重新实现：新建组件文件，数值取规格表、设计树与数据异常清单，写完让页面改用新组件，再删掉旧文件；动手前先在回复里告诉用户旧页面会被整体重写。' : ''
      // 没有预读（连接没就绪、任务不预读）就没有还原方案可以一起确认单位：这时仍然单独问，不替用户选。
      if (!rawManifest && !prepared.unit && (task === 'generate' || task === 'optimize')) return JSON.stringify({ ready: false, needs: 'unit', root: project.root, target, ...(preReadBlocked ? { preRead: { done: false, reason: preReadBlocked } } : {}), ...unitQuestion(lastUnits.get(project.root)) })
      // 单位：没定时用预读给骨架用的那个（按设计稿宽度建议），仍没有就看设计稿宽度。
      const proposedUnit = !prepared.unit && (task === 'generate' || task === 'optimize')
      const fallbackUnit: DesignUnit = (rawManifest?.layoutPlan?.unit?.unit === 'rpx' || rawManifest?.layoutPlan?.unit?.unit === 'px' ? rawManifest.layoutPlan.unit.unit : (designWidth && designWidth <= 800 ? 'rpx' : lastUnits.get(project.root) ?? 'px')) as DesignUnit
      const chosenUnit: UnitPlan | undefined = prepared.unit ?? (proposedUnit ? { unit: fallbackUnit, source: 'answer', ...(fallbackUnit === 'rpx' ? { projectReady: projectConvertsRpx(project.config, project.dependencies) } : {}) } : undefined)
      const unitPlan = chosenUnit ? withDesignWidth(chosenUnit, designWidth) : undefined
      if (unitPlan) { units.set(agent, unitPlan); lastUnits.set(project.root, unitPlan.unit) }
      // 三步合一的确认：布局、切图、框架与单位整理成一页还原方案，用户确认之后才交付还原说明。
      const stale = await staleNote()
      let brief: ReturnType<typeof restoreBrief> | undefined
      let placed: PlacedAssets | undefined
      let written: WrittenPage | undefined
      let retired: { backup: string; files: string[]; shared?: string[] } | undefined
      if ((task === 'generate' || task === 'optimize') && rawManifest && unitPlan && !preReadIssue) {
        let rules: string | undefined
        try { if (await readOptional(project.root, 'docs/design-rules.md')) rules = 'docs/design-rules.md' } catch (error) { /* 没有规则文件 */ }
        // 这张稿以前还原过没有：有的话方案里交代清楚，确认后旧文件整套让位。只在「工作室写页面」的做法下才有这回事。
        let previous: PreviousRestore | undefined
        if (plain && task === 'generate' && rawManifest.layoutPlan?.skeleton) {
          try {
            const skeletonText = await readOptional(project.root, rawManifest.layoutPlan.skeleton, 4_000_000)
            const found = await previousRestore(project.root, rawManifest.root.nodeId, new Set([...(skeletonText ?? '').matchAll(/data-design="([^"]+)"/g)].map(match => match[1]!)))
            if (found.page) previous = found
          } catch (error) { if (execution.signal.aborted) throw error }
        }
        brief = restoreBrief({ manifest: rawManifest, project, ...(previous ? { previous } : {}), unit: { unit: unitPlan.unit, factor: unitPlan.factor, designWidth: unitPlan.designWidth, proposed: proposedUnit }, plain, rules, ...(plain || stackPicked ? { stack, ...(plain ? { stackChoices: stackChoices(project) } : {}) } : {}) })
        const key = rawManifest.source.nodeId || rawManifest.root.nodeId
        if (args.confirm !== true || (briefed.get(agent) !== key && briefed.get(agent) !== rawManifest.root.nodeId)) {
          briefed.set(agent, key)
          if (previous) redo.set(agent, previous); else redo.delete(agent)
          const checked = reused ? undefined : rawManifest.layoutPlan?.selfCheck
          if (checked) await appendJournal(project.root, checked.status === 'ok' ? 'step' : 'note', '骨架自检', describeSelfCheck(checked).join('；'))
          await appendJournal(project.root, 'step', '第一至三步 · 还原方案已给出，等用户确认', '节点 ' + rawManifest.root.nodeId + '「' + rawManifest.root.name + '」，' + (reused ? '沿用上次预读' : '已预读 ' + rawManifest.blocks.length + ' 个区块') + '；单位 ' + unitPlan.unit + (proposedUnit ? '（建议）' : '') + '；切图 ' + (brief.slices.whole + brief.slices.bitmap + brief.slices.vector) + ' 张，还缺 ' + brief.slices.pending.length + ' 张')
          return JSON.stringify({ ready: false, needs: 'confirm', studioVersion: runningVersion, ...(stale ? { restartRequired: stale } : {}), root: project.root, target, brief: { layout: brief.layout, slices: brief.slices, conventions: brief.conventions }, question: brief.markdown,
            instructions: (stale ? '【先重启 DSH】' + stale + '\n\n' : '') + '设计稿已读完，但还没有开始还原。把 question 里的「还原方案」原样发给用户（不要改写、不要省略，也不要替用户做决定），等用户回复。用户确认后重新调用 design_workspace：request 保持用户原来的需求原文，confirm 传 true；用户改了单位就带上 unit，改了技术栈就带上 stack（' + stackIds.join(' / ') + '），提了别的调整就把原话放进 adjustments。' + (previous ? 'question 里有「已有页面」一节：用户确认方案就是同意整页重做，调用时 page 传那一节写的页面路径；用户说要保留旧页面，就另带 overwrite=false。' : '') + '用户回复的是设计稿外的切图对应关系（「切图 <稿面节点>：<来源>」这样的行，或用自己的话说哪张切图对应哪一块）时，这不是确认：把它整理成一行一条的「切图 …」接在 request 后面重新调用（不带 confirm），工作室会取图、重排骨架并给出新的方案' + (plain && rawManifest.layoutPlan?.skeleton ? '；同时带上 page——这张页面的文件路径（相对项目根，扩展名 ' + stack.extension + '，按项目的路由约定和用户的需求定，不用问用户；用户这次换了技术栈时扩展名跟着换），工作室会把页面骨架直接写成这个文件' : '') + '。在此之前不要写页面、不要复制素材、不要读导出的 HTML。' })
        }
        // 新做页面时页面文件由工作室写：没给路径就先要路径（由模型定，不用问用户），不退回「让模型自己把骨架抄成页面」。
        const pagePath = typeof args.page === 'string' ? args.page.trim() : ''
        const fromSkeleton = plain && !!rawManifest.layoutPlan?.skeleton
        if (fromSkeleton && task === 'generate' && !pagePath) {
          return JSON.stringify({ ready: false, needs: 'page', studioVersion: runningVersion, ...(stale ? { restartRequired: stale } : {}), root: project.root, target,
            instructions: '用户已经确认还原方案，还差一项由你来定、不用问用户：这张页面的文件路径。按项目的路由约定和用户的需求决定（如 ' + (stack.framework === 'uniapp' ? 'pages/activity/index.vue、src/pages/activity/index.vue' : stack.framework === 'react' ? 'src/pages/Activity.tsx、app/activity/page.tsx' : stack.framework === 'html' ? 'public/activity.html、activity.html' : 'app/pages/activity.vue、src/pages/activity/index.vue') + '），然后再调用一次 design_workspace：request、confirm=true 以及 unit、stack、adjustments 与刚才相同，另外带上 page（相对项目根的 ' + stack.extension + ' 路径）。工作室会把页面骨架直接写成这个文件；在此之前不要自己写页面。' })
        }
        // 页面文件已经在那里：方案里交代过整页重做的（这张稿上次的页面），确认即同意；别的文件不替用户决定，先问。
        const normalized = pagePath ? pagePathOf(pagePath) : '', disclosed = redo.get(agent)
        const writing = fromSkeleton && task === 'generate' && !!normalized
        const redoing = writing && !!disclosed?.page && args.overwrite !== false, agreed = redoing && disclosed!.page === normalized
        if (writing && !agreed && typeof args.overwrite !== 'boolean' && await pageExists(project.root, normalized)) {
          const mine = previous?.page === normalized ? previous : undefined
          return JSON.stringify({ ready: false, needs: 'overwrite', studioVersion: runningVersion, ...(stale ? { restartRequired: stale } : {}), root: project.root, target, page: normalized,
            question: '页面文件 `' + normalized + '` 已经存在' + (mine ? '，是这张稿上次还原出来的页面' + (mine.parts.length ? '（另有 ' + mine.parts.length + ' 个从它拆出去的文件）' : '') : '，而且不是这张稿上次还原出来的页面') + '。这次怎么处理：\n\n- **整页重做**：旧文件先备份到 `docs/design/backup/` 下，再用新的页面骨架覆盖；\n- **保留旧页面**：不动它，对照页面骨架在上面修改；\n- 或者告诉我换一个页面路径。',
            instructions: '把 question 原样发给用户，等用户回复后再调用 design_workspace：request、confirm=true 以及 unit、stack、adjustments 与刚才相同；用户选整页重做传 overwrite=true，选保留旧页面传 overwrite=false，要换路径就换 page。不要替用户决定，在此之前不要改那个文件。' })
        }
        briefed.delete(agent)
        redo.delete(agent)
        // 切图放进项目、骨架里的地址改成能直接用的：这一步没有需要判断的地方，不留给模型逐张去做。
        if (plain && rawManifest.layoutPlan?.skeleton) {
          try {
            placed = await placeSkeletonAssets(project.root, project.platform, rawManifest.root.nodeId, rawManifest.layoutPlan.skeleton, rawManifest.layoutPlan.skeletonStyles, stackOf(rawManifest.layoutPlan.stack ?? LEGACY_STACK)?.framework === 'uniapp')
            if (placed) await appendJournal(project.root, placed.missing.length ? 'error' : 'step', '切图已放进项目', placed.files + ' 个文件 → ' + placed.dir + '，骨架里的图片地址已改成 ' + placed.base + '/…' + (placed.missing.length ? '；导出目录里没有的 ' + placed.missing.length + ' 个：' + placed.missing.slice(0, 5).join('、') : ''))
          } catch (error) { if (execution.signal.aborted) throw error; await appendJournal(project.root, 'error', '切图没能放进项目', error instanceof Error ? error.message : String(error)) }
        }
        // 页面骨架直接写成页面文件：模型接手时页面已经在那里，不再有「照着骨架重新敲一遍」这一步。
        if (fromSkeleton && pagePath) {
          try {
            // 整页重做：旧页面先备份再覆盖；页面写成之后，上次拆出去的文件（以及路径不同的旧页面）一起移进备份目录，之前各轮的比对记录清掉。
            const takeOver = writing && (agreed || args.overwrite === true), stamp = backupDir()
            written = await writeSkeletonPage(project.root, rawManifest.layoutPlan!.skeleton!, pagePath, rawManifest.root.name, rawManifest.root.nodeId, { stack: stackOf(rawManifest.layoutPlan!.stack ?? LEGACY_STACK), styles: rawManifest.layoutPlan!.skeletonStyles, ...(placed ? { assets: placed } : {}), ...(takeOver ? { backup: stamp } : {}) })
            if (written.written && (takeOver || redoing)) {
              const old = previous && (redoing || previous.page === written.path) ? previous : undefined
              const moved = old ? await retireFiles(project.root, [...(old.page && old.page !== written.path ? [old.page] : []), ...old.parts], stamp) : []
              if (written.replaced || moved.length) {
                retired = { backup: stamp, files: [...(written.replaced ? [written.path] : []), ...moved], ...(old?.shared.length ? { shared: old.shared } : {}) }
                await resetRounds(project.root)
                // 旧页面连同按批注改过的地方一起换掉了：批注留着，已处理的改回待处理，等用户对着新页面重新截图。
                const carried = await carryBoard(project.root).catch(() => 0)
                if (carried) await appendJournal(project.root, 'note', '整页重做：' + carried + ' 条已处理的批注改回待处理', '旧页面上按批注做过的调整随旧文件一起备份走了；用户在面板的「批注调整」里重新截取页面后，发送「@设计工作室:' + ANNOTATION_TASK + '」可以在新页面上重做')
                await appendJournal(project.root, 'step', '整页重做：旧文件已备份', retired.files.length + ' 个文件 → ' + stamp + '/（' + retired.files.slice(0, 6).join('、') + (retired.files.length > 6 ? ' 等' : '') + '）；之前各轮的比对记录已清空')
              }
            }
            await appendJournal(project.root, written.written ? 'step' : 'error', written.written ? '页面已由工作室写出' : '页面没有写出', written.path + (written.written ? '（照页面骨架原样生成' + (written.styles ? '，样式表 ' + written.styles : '') + '）' : written.reason === 'exists' ? '：文件已经存在，' + (args.overwrite === false ? '用户选择保留旧页面' : '没有覆盖') : written.reason === 'invalid' ? '：路径不在项目里或不是 ' + stack.extension + ' 文件' : '：读不到页面骨架'))
          } catch (error) { if (execution.signal.aborted) throw error; await appendJournal(project.root, 'error', '页面没有写出', error instanceof Error ? error.message : String(error)) }
        }
        await appendJournal(project.root, 'step', '用户已确认还原方案，进入第四步 · 还原', '单位 ' + unitPlan.unit + (typeof args.adjustments === 'string' && args.adjustments.trim() ? '；调整：' + args.adjustments.trim() : ''))
      }
      // uni-app 项目走到旧说明（预读没成、还没有还原方案）时，补一句写法：旧说明是按 Web 页面写的。
      const uniappNote = stack.framework === 'uniapp' ? '\n\n这是 uni-app 项目，按 uni-app 的写法实现：容器用 view、文字用 text、图片用 image（不写 div / span / img），样式写在 <style scoped> 里，不使用 Tailwind 类与 Reborn 组件；可点击的元素用 button 组件或带 @tap 的 view，页面在 pages.json 里登记。' : ''
      const legacyInstructions = () => designPrompt(project, workspace, request, task, source(), connection?.snapshot().mastergo.tools, imageInput, manifest, mapping, interactions, { library: choice.library, structure, uiPackages: projectUiPackages(project.dependencies), unit: unitPlan, reader: magicDirect && manifest ? 'magic' : undefined }) + uniappNote + installNote + unreadNote + transpiledNote + (mismatch ? '\n\n画布提示：' + mismatch : '')
      // 还原说明：不使用组件库、且方案已确认时，只交付一页——骨架是唯一的结构来源，规格表与导出 HTML 不再点名。
      const compact = !!brief && plain
      const instructions = compact
        ? restorePrompt({ request, rootId: rawManifest!.root.nodeId, brief: brief!, unit: { unit: unitPlan!.unit, designWidth: unitPlan!.designWidth, factor: unitPlan!.factor, projectReady: unitPlan!.projectReady }, adjustments: typeof args.adjustments === 'string' && args.adjustments.trim() ? args.adjustments.trim().slice(0, 2000) : undefined, interactions: interactions ? 'docs/design/interactions.yaml' : undefined, imageInput, hasSkeleton: !!rawManifest!.layoutPlan?.skeleton, placed, page: written, ...(retired ? { retired } : {}), backdrops: rawManifest!.layoutPlan?.backdrops?.length, selfCheck: rawManifest!.layoutPlan?.selfCheck }) + transpiledNote + (mismatch ? '\n\n画布提示：' + mismatch : '')
        : legacyInstructions()
      // 摘要同样精简：只留指路的几项（布局方案、骨架、切图清单、整页参考图），区块规格、数据异常的细节留在清单文件里给比对用。
      const delivered = compact && rawManifest ? { root: rawManifest.root, source: rawManifest.source, blocks: rawManifest.blocks.length, layoutPlan: rawManifest.layoutPlan && { path: rawManifest.layoutPlan.path, preview: rawManifest.layoutPlan.preview, skeleton: rawManifest.layoutPlan.skeleton, stack: rawManifest.layoutPlan.stack, skeletonStyles: rawManifest.layoutPlan.skeletonStyles, skeletonPreview: rawManifest.layoutPlan.skeletonPreview, skeletonCensus: rawManifest.layoutPlan.skeletonCensus, unit: rawManifest.layoutPlan.unit, ...(rawManifest.layoutPlan.selfCheck ? { selfCheck: rawManifest.layoutPlan.selfCheck } : {}) }, slices: rawManifest.slices, pageReference: rawManifest.root.screenshot, journal: JOURNAL_PATH } : manifest
      execution.signal.throwIfAborted()
      // library 说明本次按哪种方式实现以及这个结论从哪来（参数、需求原文、项目设置或默认），模型据此向用户交代。
      return JSON.stringify({ ready: true, studioVersion: runningVersion, ...(stale ? { restartRequired: stale } : {}), sessionId: agent.session.id, root: project.root, target, canvas, canvasMismatch: mismatch || undefined,
        library: { value: choice.library, source: choice.source, note: plain ? '本次不使用组件库：按' + (stack.framework === 'uniapp' ? ' uni-app 的内置组件（view / text / image）与' : '原生语义标签与') + (stack.styles === 'tailwind' ? ' Tailwind ' : '样式表') + '实现，不调用 Reborn MCP，不安装组件。' + (libraryForced ? project.platform === 'uniapp' ? 'Reborn 是 Web 端的 Vue 组件库，uni-app 项目用不了它。' : 'Reborn 是 Web 端的 Vue 组件库，这次的技术栈是 ' + stack.label + '，所以不用它。' : choice.source === 'project' ? '' : '想让本项目一直如此，在设计工作室面板第 2 步「组件知识库」把组件库设为「不使用组件库」。') : undefined },
        // stack 说明本次按哪个技术栈写：chosen 是用户点名的（参数或需求原文），default 是按项目依赖给的。
        stack: task === 'generate' || task === 'optimize' ? { value: stack.id, label: stack.label, source: stackPicked ? 'chosen' : 'default' } : undefined,
        // unit 说明本次所有尺寸用什么单位写、稿面 1px 折合多少；rpx 而项目还没有转换配置时附上接入步骤。
        unit: unitPlan ? { value: unitPlan.unit, source: unitPlan.source, designWidth: unitPlan.designWidth, factor: unitPlan.factor, ...(unitPlan.unit === 'rpx' ? { projectReady: unitPlan.projectReady, ...(unitPlan.projectReady ? {} : { setup: rpxSetup() }) } : {}) } : undefined,
        preRead: manifest ? { done: true } : { done: false, reason: preReadBlocked || (wantsPreRead ? '' : '本次任务不预读') },
        // 已有的整树转写页面：要整体重写，不能在上面打补丁。
        rewrite: transpiled.length ? transpiled : undefined,
        imageInput, manifest: delivered, interactions, installation, workflow: task === 'generate' || task === 'optimize' ? { version: 3, preset: plain ? 'mastergo-plain' : 'mastergo-reborn', phases: [manifest ? 'manifest-ready' : 'read-design', ...(interactions ? ['interactions-spec'] : []), 'brief-confirmed', 'implement-from-skeleton', 'design_review:check', 'design_review:compare', 'design_review:interact', 'design_review:verify'] } : undefined, instructions: stale ? '【先重启 DSH】' + stale + '\n\n' + instructions : instructions })
    },
    presentCall(input) { const args = object(input); const labels: Record<string, string> = { rules: '生成设计规则', read: '读取设计稿', generate: '实现页面', optimize: '优化节点', sync: '同步画布' }; return { card: 'generic', title: '设计工作室 · ' + (labels[String(args.task)] ?? '准备工作区'), kind: 'read', rawInput: input } },
  }), '设计工作室：当前会话任务工具')

  ctx.effect(() => ctx.tools.register({
    name: 'design_review',
    description: '固定还原流程的检查：plan 登记节点语义、项目或 Reborn 组件、全部导出素材和应验证交互；check 核对实际组件与原图，按映射表与 Reborn 知识库的结构判定核对组件标签及必须写的属性，并执行知识库的模板用法规则（不存在的 ui 键、用 ui 覆盖仿造已有变体）；compare 用浏览器在设计稿基准宽度实测模板里 data-design 节点的位置、尺寸、字号、颜色、圆角、描边、阴影、渐变、不透明度、文字截断与 flex 间距并与预读规格表比对，把设计稿页面结构按各区块实际尺寸重排后核对区块在整页里的位置（page-x / page-y），把一批朝同一方向偏了同样距离的节点归并到共同父容器，再把区块截图与预览图做像素比对并把不一致的区域对应到节点（hotspots），相似度低的区块另存并排对照图，输出按「先因后果」排序的清单（位置尺寸容差 2px，颜色各通道容差 2，其余精确，字体族只提示）；interact 由工作室在宿主侧用浏览器按 docs/design/interactions.yaml 已填写条目执行交互（trigger 翻译为 点击 / 悬停 / 输入 / 按键 / 滚动，response 里的 出现 / 消失 / 文字 / aria 属性 / 路由 作断言），前后截图写到 docs/design/screenshots/，另截 390 宽窄屏整页图，报告写 docs/design/interaction-report.json；verify 登记证据，有 interact 报告时直接采用其结果与截图。check 与 verify 不修改项目，compare 只把报告与差异图写进 docs/design/compare。本会话的任务不使用组件库（design_workspace 返回 library.value 为 none）时：plan 的 source 用 native 或 project，check 不核对 Reborn 组件与取值，改查原生写法（可点击的 div / span 算问题），compare 不要求位图用 RebornImage。compare 不需要先登记计划或通过 check，写完一个区块就可以带 blocks 比对这一块（不占轮次）；check 之后工作室会自动做一次整页比对，结论在返回的 fidelity 里（verdict 为 not-restored 时本次还原不能按完成交付）。note 把还原过程中遇到的报错记进过程日志 docs/design/journal.md（工作室自己各阶段的结果与报错会自动记录，不用重复记）。annotations 取走用户在设计工作室面板「批注调整」里对着页面截图提的批注（用户说「按批注调整」「看一下我的批注」时调用）：每条带用户原话、对着的设计节点、它在实现文件里的位置、稿面数值、页面实测与一张对照图，照返回的 next 逐条定点修改；改完带 resolved=[{ id, reply }] 再调用一次登记处理结果。',
    parameters: { type: 'object', properties: {
      stage: { type: 'string', enum: ['plan', 'check', 'compare', 'interact', 'verify', 'note', 'annotations'] },
      resolved: { type: 'array', maxItems: 100, items: { type: 'object', properties: { id: { type: 'integer', description: '批注的序号' }, reply: { type: 'string', maxLength: 400, description: '一句话写改了什么：哪个文件、哪个值从多少改到多少' } }, required: ['id', 'reply'], additionalProperties: false }, description: 'annotations：登记已经改完的批注。不带时只是取走待处理的批注' },
      note: { type: 'string', maxLength: 2000, description: 'note：还原过程中遇到的报错或要留档的说明（构建失败、命令出错、预览起不来、素材缺失等），原样写；工作室追加到 docs/design/journal.md' },
      url: { type: 'string', maxLength: 512, description: 'check / compare / interact：预览地址（本机回环地址）；缺省读实现清单「预览地址」行；地址不可达时工作室用项目自己的 dev 脚本在宿主侧启动' },
      blocks: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 128 }, description: 'compare：只比对这些区块节点 ID' },
      requirements: { type: 'array', maxItems: 100, items: { type: 'object', properties: { node: { type: 'string', maxLength: 256 }, component: { type: 'string', maxLength: 128 }, file: { type: 'string', maxLength: 2048 }, source: { type: 'string', enum: ['project', 'reborn', 'custom', 'native'], description: 'reborn = Reborn 组件；project = 项目已有组件（evidence 填源码路径）；custom = 自定义并说明依据；native = 不使用组件库的任务里的原生标签或本次新写的组件' }, pattern: { type: 'string', enum: [...reviewPatterns] }, evidence: { type: 'string', maxLength: 2048 } }, required: ['node', 'component', 'file'], additionalProperties: false } },
      assets: { type: 'array', maxItems: 200, items: { type: 'object', properties: { node: { type: 'string', maxLength: 256 }, exported: { type: 'string', maxLength: 2048 }, used: { type: 'string', maxLength: 2048 } }, required: ['node', 'exported', 'used'], additionalProperties: false } },
      interactions: { type: 'array', maxItems: 100, items: { type: 'object', properties: { node: { type: 'string', maxLength: 256 }, action: { type: 'string', maxLength: 512 }, expected: { type: 'string', maxLength: 1024 }, actual: { type: 'string', maxLength: 2048 }, passed: { type: 'boolean' }, evidence: { type: 'string', maxLength: 2048 } }, required: ['node', 'action', 'expected'], additionalProperties: false } },
      visual: { type: 'boolean', description: 'compare：看图验收的开关。默认在会话开启了识图时自动做（把差异最大的几块对照图交给看图工具，指出具体哪里不同）；用户明确不要时传 false' },
      visuals: { type: 'array', maxItems: 20, items: { type: 'object', properties: { viewport: { type: 'string', maxLength: 128 }, evidence: { type: 'string', maxLength: 2048 }, reference: { type: 'string', maxLength: 2048 } }, required: ['viewport', 'evidence', 'reference'], additionalProperties: false } },
    }, required: ['stage'], additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(input, execution) {
      execution.signal.throwIfAborted()
      const agent = execution.agent
      if (!agent?.session.header.cwd) throw new Error('请先在当前工作区会话准备设计任务')
      const project = await inspectProject(agent.session.header.cwd), args = object(input)
      if (args.stage === 'plan' && Array.isArray(args.requirements) && (modes.get(agent) ?? ((await store.workspace(project.root)).library || 'reborn')) !== 'none') {
        const known = new Set((await catalog(join(sourceRoot() || builtin, 'knowledge'))).map(component => component.id))
        for (const value of args.requirements) {
          const requirement = object(value)
          if ((requirement.source === undefined || requirement.source === 'reborn') && !known.has(String(requirement.component))) throw new Error('Reborn 知识库中不存在组件：' + String(requirement.component))
        }
      }
      const previewOptions = async () => { const builtUrl = await refreshBuiltPreview(project, agent.session.id, execution.signal); return { measurer: await measurerFor(project.root, execution.signal), fallbackUrl: project.framework === 'Nuxt' ? 'http://localhost:3000/' : undefined, ...(builtUrl ? { builtUrl } : {}), startPreview: () => startPreview(project, agent.session.id, execution.signal) } }
      // 看图验收：整页比对之后，把差异最大的几块对照图交给会话里的看图工具（dsh-vision-router 的 vision_describe）。
      // 只在这个工具对当前 Agent 可见时做——也就是用户在这个会话里开了识图；图片会发给看图插件配置的视觉供应商，开不开由用户定。
      // 调用走宿主的工具流水线（与模型自己调用同一条路：策略、审批、超时都照常），工作室不自己连任何视觉接口。
      const visualFor = () => async (tiles: readonly VisualTile[]): Promise<VisualAudit> => {
        const report = async (audit: VisualAudit) => {
          const seen = audit.tiles.filter(tile => !tile.error)
          await appendJournal(project.root, audit.status === 'unavailable' ? 'error' : 'step', '看图验收', audit.status === 'done'
            ? '看了 ' + seen.length + ' 块（' + seen.map(tile => tile.name + (tile.cached ? '·沿用上一轮' : '')).join('、') + '），指出 ' + seen.reduce((sum, tile) => sum + tile.findings.length, 0) + ' 处不同'
            : audit.note ?? audit.status)
          return audit
        }
        if (args.visual === false) return report({ status: 'skipped', note: '这次调用传了 visual=false，没有做看图验收。', tiles: [] })
        const view = (execution.toolSet as { view?(scope: unknown): ReadonlyMap<string, unknown> } | undefined)?.view?.(agent)
        if (!view?.has('vision_describe')) return report({ status: 'off', note: '看图验收没有做：这个会话里没有可用的看图工具（vision_describe）。装有 dsh-vision-router 时，在输入框旁开启「识图」后再比对，工作室会把差异最大的几块交给视觉模型对照、指出具体是哪里不同；图片会发给看图插件配置的视觉供应商。把这句话转告用户一次，之后不用重复。', tiles: [] })
        const down = visualDown.get(agent)
        if (down && Date.now() - down.at < 600_000) return report({ status: 'unavailable', note: '看图验收这一轮没有做：看图后端刚才不可用（' + down.reason + '），十分钟内不再尝试。照实测的差异清单修改即可。', tiles: [] })
        const executor = await nestedToolExecutor(ctx, execution)
        const cache = visualSeen.get(agent) ?? new Map<string, { same: boolean; findings: VisualFinding[] }>()
        visualSeen.set(agent, cache)
        const audit = await runVisualAudit(project.root, tiles, async (image, question, signal) => {
          const outcome = await executor({ callId: 'design-visual-' + randomUUID(), rootCallId: execution.rootCallId ?? execution.callId, name: 'vision_describe', arguments: { paths: [image], question }, agent, parent: execution.token, signal })
          const answer = (outcome.content ?? []).map(block => block.text ?? '').join('\n') || (typeof outcome.value === 'string' ? outcome.value : '')
          if (outcome.isError) throw new Error(outcome.error?.message || answer || 'vision_describe 调用失败')
          return answer
        }, { cache, signal: execution.signal })
        if (audit.backendDown) visualDown.set(agent, { at: Date.now(), reason: audit.backendDown }); else visualDown.delete(agent)
        return report(audit)
      }
      // check 之后工作室自动把页面与设计稿比一次（不管静态检查过没过），结果放在 fidelity 里：还原度不再取决于模型有没有走到 compare。
      const checkWithFidelity = async () => {
        const checked = await reviews.check(agent, project.root)
        execution.signal.throwIfAborted()
        return { ...checked, fidelity: await reviews.fidelity(agent, project.root, args, await previewOptions()) }
      }
      // note：模型把自己在命令行里遇到的报错补记进过程日志。
      if (args.stage === 'note') {
        const note = typeof args.note === 'string' ? args.note.trim() : ''
        if (!note) throw new Error('note 阶段需要带 note 参数：把遇到的报错或要留档的说明原样写进去')
        await appendJournal(project.root, 'note', note.split('\n')[0].slice(0, 120), note.includes('\n') || note.length > 120 ? note : '')
        return JSON.stringify({ recorded: true, journal: JOURNAL_PATH })
      }
      // annotations：取走用户在面板上提的批注；带 resolved 时先登记处理结果，再返回还剩下的。
      if (args.stage === 'annotations') {
        let manifest: Manifest | undefined
        try { manifest = await readManifestForCompare(project.root) } catch (error) { manifest = undefined }
        let marks: { marked?: number[]; unknown?: number[] } = {}
        if (args.resolved !== undefined) {
          if (!Array.isArray(args.resolved) || args.resolved.length > 100) throw new Error('resolved 需要数组：[{ id: 批注序号, reply: "改了什么" }]')
          const resolved = args.resolved.map(value => {
            const entry = object(value), id = Number(entry.id), reply = typeof entry.reply === 'string' ? entry.reply.trim() : ''
            if (!Number.isInteger(id)) throw new Error('resolved 里的 id 需要是批注的序号（数字）')
            if (!reply) throw new Error('resolved 里每一条都要带 reply：一句话写改了什么')
            return { id, reply }
          })
          const outcome = await resolveAnnotations(project.root, resolved)
          marks = { marked: outcome.marked, unknown: outcome.unknown }
          await appendJournal(project.root, 'step', '批注已处理 ' + outcome.marked.length + ' 条', resolved.filter(entry => outcome.marked.includes(entry.id)).map(entry => '#' + entry.id + ' ' + entry.reply).join('；'))
        }
        const brief = await annotationBrief(project.root, manifest, marks)
        if (args.resolved === undefined) await appendJournal(project.root, 'step', '批注调整：模型取走批注', '待处理 ' + brief.open + ' 条，已处理 ' + brief.done + ' 条')
        return JSON.stringify(brief)
      }
      const stageLabel: Record<string, string> = { plan: '登记计划', check: '第五步 · 检查与自动比对', compare: '第五步 · 比对', interact: '交互断言', verify: '登记证据' }
      let result: Awaited<ReturnType<typeof reviews.plan>> | Awaited<ReturnType<typeof checkWithFidelity>> | Awaited<ReturnType<typeof reviews.verify>> | Awaited<ReturnType<typeof reviews.compare>> | Awaited<ReturnType<typeof reviews.interact>> | null
      try {
        result = args.stage === 'plan' ? await reviews.plan(agent, project.root, args)
          : args.stage === 'check' ? await checkWithFidelity() : args.stage === 'verify' ? await reviews.verify(agent, project.root, args)
          : args.stage === 'compare' ? await reviews.compare(agent, project.root, args, { ...await previewOptions(), visual: visualFor() })
          : args.stage === 'interact' ? await reviews.interact(agent, project.root, args, { open: await driverFor(project.root, execution.signal), signal: execution.signal, fallbackUrl: project.framework === 'Nuxt' ? 'http://localhost:3000/' : undefined, startPreview: () => startPreview(project, agent.session.id, execution.signal) }) : null
      } catch (error) {
        // 这一步报错：记进日志再照常抛出（用户中止不算报错）。
        if (!execution.signal.aborted) await appendJournal(project.root, 'error', (stageLabel[String(args.stage)] ?? String(args.stage)) + ' 失败', error instanceof Error ? error.message : String(error))
        throw error
      }
      if (!result) throw new Error('未知检查阶段：' + (args.stage === undefined ? '这次调用没有带 stage。' : '') + 'stage 只能是 plan、check、compare、interact、verify、note、annotations 之一，参数名也只有 stage、url、blocks、requirements、assets、interactions、visual、visuals、note、resolved')
      execution.signal.throwIfAborted()
      await appendJournal(project.root, 'step', (stageLabel[String(args.stage)] ?? String(args.stage)) + (Array.isArray(args.blocks) && args.blocks.length ? '（区块 ' + args.blocks.length + ' 个）' : ''), describeOutcome(String(args.stage), result as unknown as Record<string, unknown>))
      return JSON.stringify(result)
    },
    presentCall(input) { const args = object(input); return { card: 'generic', title: '设计工作室 · ' + (args.stage === 'plan' ? '登记还原计划' : args.stage === 'verify' ? '登记交互与视觉证据' : args.stage === 'compare' ? '几何与像素审计' : args.stage === 'interact' ? '执行交互断言' : args.stage === 'note' ? '记录还原过程' : args.stage === 'annotations' ? (args.resolved === undefined ? '读取批注' : '登记批注处理结果') : '检查组件与素材'), kind: 'read', rawInput: input } },
  }), '设计工作室：还原检查工具')

  const dispatch = async (input: Record<string, unknown>) => {
    if (input.action === 'configure') {
      const next = settings(input.settings)
      if (!next.mastergoToken && input.clearMastergoToken !== true) next.mastergoToken = config.mastergoToken
      // 旧项目目录保留在文件中，任务与页面不再使用它选择工作区。
      next.projectRoot = config.projectRoot
      if (next.rebornSource === 'local') {
        const local = await locateSource(next.rebornRoot)
        next.rebornRoot = local.root; next.rebornContentCommit = local.contentCommit
        next.rebornCommit = ''; next.rebornCachedRepository = ''; next.rebornKnowledge = true
      }
      if (next.rebornSource === 'github') {
        next.rebornRoot = config.rebornSource === 'github' ? config.rebornRoot : ''
        next.rebornCommit = config.rebornSource === 'github' ? config.rebornCommit : ''
        next.rebornCachedRepository = config.rebornCachedRepository || config.rebornRepository
        next.rebornKnowledge = config.rebornSource === 'github' ? config.rebornKnowledge : false
        next.rebornContentCommit = config.rebornSource === 'github' ? config.rebornContentCommit : ''
      }
      const mastergoChanged = JSON.stringify([next.mastergo, next.mastergoToken]) !== JSON.stringify([config.mastergo, config.mastergoToken])
      const rebornChanged = JSON.stringify([next.reborn, next.rebornRoot, next.rebornSource]) !== JSON.stringify([config.reborn, config.rebornRoot, config.rebornSource])
      await store.saveSettings(next)
      config = next
      if (mastergoChanged) { await scoped.reset(); tests.delete('mastergo') }
      if (rebornChanged) { await connections.disconnect('reborn'); tests.delete('reborn') }
      if (!config.reborn.command) await connectReborn()
    } else if (input.action === 'sync-source') {
      if (config.rebornSource !== 'github') throw new Error('请先选择 GitHub 资料来源')
      const fetched = await syncSource(join(store.dir, 'sources'), config.rebornRepository || '', config.rebornRef || 'main', lifetime.signal)
      if (closed) throw new Error('工作室已关闭')
      const next = { ...config, rebornRoot: fetched.root, rebornCommit: fetched.commit, rebornContentCommit: fetched.contentCommit, rebornCachedRepository: config.rebornRepository, rebornKnowledge: fetched.knowledge }
      await store.saveSettings(next)
      await connections.disconnect('reborn')
      config = next
      await connectReborn()
    } else if (input.action === 'diagnose') {
      const selected = context(input.sessionId)
      if (!selected) throw new Error('请先打开项目会话')
      if (!selected.agent) return snapshot(input.sessionId)
      const spec: ConnectionSpec = { ...config.mastergo, env: config.mastergoToken ? { MG_MCP_TOKEN: config.mastergoToken } : {} }
      await scoped.get(selected.agent).connect('mastergo', spec, selected.root)
    } else if (input.action === 'test') {
      const target = input.target
      if (target !== 'mastergo' && target !== 'reborn' && target !== 'project') throw new Error('未知测试步骤')
      const selected = context(input.sessionId)
      let result: SetupTest
      if (target === 'mastergo') {
        // 有项目会话时真正启动适配器（与任务开始时同一条连接），没有会话只做网络探测。
        const connect = selected?.agent ? async () => {
          const connection = scoped.get(selected.agent!)
          await connection.connect('mastergo', { ...config.mastergo, env: config.mastergoToken ? { MG_MCP_TOKEN: config.mastergoToken } : {} }, selected.root)
          return connection.snapshot().mastergo.tools ?? []
        } : undefined
        result = await testMastergo(config.mastergo, config.mastergoToken ?? '', connect)
      } else if (target === 'reborn') {
        result = await runTest('reborn', async () => {
          if (config.rebornSource === 'github') await dispatch({ action: 'sync-source' })
          else { await connections.disconnect('reborn'); await connectReborn() }
          if (connections.snapshot().reborn.state !== 'connected') throw new Error(connections.snapshot().reborn.message || 'Reborn MCP 未连接')
          const count = (await catalog(join(sourceRoot() || builtin, 'knowledge'))).length
          const label = config.rebornSource === 'github' ? 'GitHub ' + (config.rebornRef || 'main') : config.rebornSource === 'local' ? '本地目录' : '内置'
          return label + ' · ' + count + ' 个组件 · Reborn MCP 已连接' + (config.rebornCommit ? ' · ' + config.rebornCommit.slice(0, 7) : '')
        })
      } else {
        result = await runTest('project', async () => {
          if (!selected) throw new Error('还没有打开项目会话：在 dsh 左侧工作区打开项目后再测试')
          const project = await inspectProject(selected.root)
          if (project.framework === '未知') throw new Error(project.name + '：只支持 Vue / Nuxt / React 与 uni-app 项目（识别为 ' + project.framework + '）')
          return project.name + ' · ' + (project.platform === 'uniapp' ? 'uni-app' : project.framework) + ' · ' + project.packageManager + ' · ' + project.components.length + ' 个已有组件'
        })
      }
      tests.set(target, result)
    } else if (input.action === 'connect') {
      if (input.target !== 'reborn') throw new Error('MasterGo 会在当前会话发起设计任务时自动连接')
      await connections.disconnect('reborn'); await connectReborn()
    } else if (input.action === 'save-workspace') {
      const selected = context(input.sessionId)
      if (!selected) throw new Error('请先在 dsh 工作区打开项目会话')
      const project = await inspectProject(selected.root)
      await store.saveWorkspace(project.root, input.workspace)
    } else if (input.action !== 'snapshot' && input.action !== 'refresh') throw new Error('未知工作室操作')
    return snapshot(input.sessionId)
  }
  // 批注调整（面板）：截取页面、增删批注。截图要起浏览器、可能还要先把预览跑起来，所以不进配置队列；同一个项目同时只截一次。
  const capturing = new Map<string, Promise<unknown>>()
  const boardManifest = async (root: string): Promise<Manifest | undefined> => { try { return await readManifestForCompare(root) } catch (error) { return undefined } }
  /** 页面地址的默认值：上次截图用的 → 最近一次比对用的 → 实现清单里登记的。 */
  const suggestedUrl = async (root: string): Promise<string> => {
    const board = await readBoard(root)
    if (board?.capture?.url) return board.capture.url
    try { const report = JSON.parse((await readOptional(root, COMPARE_REPORT_PATH, 8_000_000)) ?? '{}') as { url?: unknown }; if (typeof report.url === 'string' && report.url) return report.url } catch (error) { /* 没有比对报告 */ }
    return checklistPreviewUrl(await readOptional(root, 'docs/design/implementation-checklist.md')) ?? ''
  }
  const annotate = async (input: Record<string, unknown>) => {
    const selected = context(input.sessionId)
    if (!selected) throw new Error('请先在 dsh 工作区打开项目会话')
    const project = await inspectProject(selected.root)
    const manifest = await boardManifest(project.root), rootId = manifest?.root.nodeId ?? ''
    if (input.action === 'capture') {
      const module = await playwrightFor(project.root)
      if (!module) throw new Error('未找到 Playwright，截不了页面：在目标项目或 dsh 目录里安装 playwright，或设置 DSH_PLAYWRIGHT_MODULE 指向 playwright 的 index.js 后重试')
      if (capturing.has(project.root)) throw new Error('这个项目正在截取页面，请等它完成')
      const typed = typeof input.url === 'string' ? input.url.trim() : '', fallback = await suggestedUrl(project.root)
      if (!typed && !fallback) throw new Error('请填写页面的预览地址（本机地址，例如 http://localhost:3000/activity）')
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(170_000)])
      const task = (async () => {
        const builtUrl = await refreshBuiltPreview(project, selected.sessionId, signal)
        const url = await reachablePreview(project.root, typed || fallback, { ...(builtUrl ? { builtUrl } : {}), startPreview: () => startPreview(project, selected.sessionId, signal) })
        // 节点在设计稿里的图层名：面板上显示「活动规则按钮」比显示节点 ID 好认。
        const names = new Map<string, string>()
        if (manifest) { names.set(manifest.root.nodeId, manifest.root.name); for (const block of manifest.blocks) for (const spec of block.spec ?? []) if (spec.name && !names.has(spec.id)) names.set(spec.id, spec.name) }
        const board = await captureBoard(project.root, { rootId, url, width: manifest?.root.width ?? 1440, names, capture: job => capturePage({ module, url: job.url, width: job.width, signal }) })
        await appendJournal(project.root, 'step', '批注调整：截取页面', url + '，' + board.capture!.nodes.length + ' 个节点，页面高 ' + board.capture!.height + 'px')
      })()
      capturing.set(project.root, task)
      try { await task } finally { capturing.delete(project.root) }
    } else if (input.action === 'edit') {
      await editBoard(project.root, rootId, object(input.edit) as unknown as BoardEdit)
    } else if (input.action !== 'board') throw new Error('未知的批注操作')
    const view = await boardView(project.root, typeof input.known === 'string' ? input.known : undefined)
    const reference = manifest?.root.screenshot?.status === 'ok' && !!manifest.root.screenshot.path && /\.png$/i.test(manifest.root.screenshot.path)
    return { ...view, rootId, rootName: manifest?.root.name ?? '', reference, suggestedUrl: await suggestedUrl(project.root), capturing: capturing.has(project.root), task: '@' + STUDIO_PROJECT.name + ':' + ANNOTATION_TASK }
  }
  /** 面板里显示的图：页面截图、设计稿整页参考图、某条批注的对照图。只给这三类，路径都由工作室自己定。 */
  const boardImage = async (req: IncomingMessage, res: ServerResponse) => {
    const query = new URL(req.url ?? '', 'http://localhost').searchParams
    const selected = context(query.get('sessionId') ?? '')
    if (!selected) throw new Error('请先打开项目会话')
    const kind = query.get('kind')
    let path = ''
    if (kind === 'page') path = (await readBoard(selected.root))?.capture?.image ?? ''
    else if (kind === 'design') { const manifest = await boardManifest(selected.root); path = manifest?.root.screenshot?.status === 'ok' ? manifest.root.screenshot.path ?? '' : '' }
    else if (kind === 'note' && /^\d{1,6}$/.test(query.get('id') ?? '')) path = BOARD_DIR + '/note-' + query.get('id') + '.png'
    if (!path || !/\.png$/i.test(path)) { res.writeHead(404); res.end(); return }
    let file = ''
    try { file = await inside(selected.root, path); if (!(await stat(file)).isFile()) throw new Error('不是文件') }
    catch (error) { res.writeHead(404); res.end(); return }
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  }
  const send = (res: ServerResponse, status: number, value: object) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    res.end(JSON.stringify(value))
  }
  ctx.effect(() => ctx.studioProjects.register({ id: 'design', ...STUDIO_PROJECT, root: fileURLToPath(new URL('../static/', import.meta.url)), async handle(req: IncomingMessage, res, path) {
    if (path !== 'api' && path !== 'eng' && path !== 'annot' && path !== 'annot/image') return false
    try {
      if (path === 'annot/image') {
        if (req.method !== 'GET' || req.headers['sec-fetch-site'] === 'cross-site') { send(res, 403, { error: '请求来源或方法无效' }); return true }
        await boardImage(req, res)
        return true
      }
      if (path === 'api' && req.method === 'GET') { send(res, 200, await snapshot()); return true }
      if (req.method !== 'POST') { send(res, 405, { error: '仅支持 GET 与 POST' }); return true }
      if (req.headers['sec-fetch-site'] === 'cross-site' || req.headers['content-type']?.split(';')[0] !== 'application/json') { send(res, 403, { error: '请求来源或格式无效' }); return true }
      let size = 0
      const chunks: Buffer[] = []
      for await (const chunk of req) { size += chunk.length; if (size > 256_000) { send(res, 413, { error: '配置内容过大' }); return true }; chunks.push(chunk) }
      const input = object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      text(input.action, 64)
      // 研发接口不进配置队列：建图、体检可能持续几十秒，不能挡住设置页的请求。
      if (path === 'eng') {
        if (!engineering) throw new Error('研发工作台没有启动：' + engineeringIssue)
        send(res, 200, await engineering.dispatch(input))
        return true
      }
      // 批注接口同样不进配置队列：截取页面可能要先把预览跑起来。
      if (path === 'annot') { send(res, 200, await annotate(input)); return true }
      send(res, 200, await enqueue(() => dispatch(input)))
    } catch (error) { send(res, 400, { error: error instanceof Error ? error.message : '工作室操作失败，请查看 dsh 日志' }) }
    return true
  } }), '设计工作室：登记独立页面')
}
