import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyEngineering, type Engineering } from '../studios/design/src/engineering/index.ts'
import { studioTasks, taskMethods, workspaceInstructions } from '../studios/design/src/engineering/prompt.ts'
import { loadSkills, skillProvider } from '../studios/design/src/engineering/skills.ts'
import { designTasks } from '../studios/design/src/prompt.ts'
import { createProject } from './eng-fixture.ts'

const skillsDir = fileURLToPath(new URL('../studios/design/skills/', import.meta.url))
type Tool = { name: string; execute(args: unknown, execution: object): Promise<string>; presentCall(args: unknown): { title: string } }
type Provider = ReturnType<typeof skillProvider>

let root = '', home = ''
const tools = new Map<string, Tool>()
const prompts = new Map<string, string>()
const providers: Provider[] = []
const disposers: (() => void | Promise<void>)[] = []
let engineering: Engineering

/** 假宿主：登记工具、提示词与技能提供方；preset 里的工具名视为别的插件已经注册。 */
function host(preset: string[] = []) {
  const effect = (callback: () => () => void | Promise<void>) => { disposers.push(callback()) }
  return {
    effect, get: () => undefined,
    plugin(sub: { name: string; inject: string[]; apply(ctx: object): void }) { assert.deepEqual(sub.inject, ['skills']); assert.equal(sub.name, 'dsh-studio-design-skills'); sub.apply({ effect, skills: { registerProvider(create: () => Provider) { providers.push(create()); return () => {} } } }) },
    tools: { get: (name: string) => preset.includes(name) ? {} : tools.get(name), register(tool: Tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    systemPrompt: { section(section: { name: string; text: string }) { prompts.set(section.name, section.text); return () => prompts.delete(section.name) } },
  }
}
/** 以会话身份调用工具并解析返回的 JSON。 */
const invoke = async (name: string, args: object, cwd: string | undefined = root) => JSON.parse(await tools.get(name)!.execute(args, { agent: { session: { id: 's1', header: { cwd } } }, signal: new AbortController().signal }))

before(async () => {
  root = await createProject()
  home = await mkdtemp(join(tmpdir(), 'design-eng-home-'))
  process.env.DSH_HOME = home
  engineering = await applyEngineering(host() as never, { skillsDir, tasks: studioTasks() })
})
after(async () => {
  for (const dispose of disposers) await dispose()
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true }); await rm(home, { recursive: true, force: true })
})

test('并入设计工作室后：三个研发工具、提示词与十个技能照常登记，名称指向设计工作室', async () => {
  assert.equal(engineering.standalone, false)
  assert.deepEqual([...tools.keys()].sort(), ['eng_graph', 'eng_plan', 'eng_workspace'])
  const prompt = prompts.get('studio-design-engineering') ?? ''
  assert.ok(prompt.includes('@设计工作室') && prompt.includes('eng-coding-principles'))
  assert.doesNotMatch(prompt + workspaceInstructions, /研发工作室|工作室:engineering/)
  assert.equal(tools.get('eng_graph')!.presentCall({ action: 'health' }).title, '项目工作区 · 项目体检')
  assert.equal(providers.length, 1); assert.equal(providers[0]!.name, 'dsh-studio-design')
  assert.equal((await providers[0]!.list({})).length, 10)
  const names = new Set((await loadSkills(skillsDir)).map(skill => skill.name))
  for (const method of Object.values(taskMethods).flat()) assert.ok(names.has(method), method)
  await assert.rejects(invoke('eng_graph', { action: 'overview' }, ''), /请先在 dsh 工作区打开项目会话，再 @设计工作室/)
})

test('快捷任务：设计任务与研发任务合在同一份 studio.json 里，标识不重复', async () => {
  const combined = [...designTasks(), ...studioTasks()]
  assert.equal(new Set(combined.map(task => task.id)).size, combined.length)
  assert.equal(new Set(combined.map(task => task.label)).size, combined.length)
  const studio = JSON.parse(await readFile(new URL('../studios/design/studio.json', import.meta.url), 'utf8'))
  assert.deepEqual(studio.tasks, combined)
  assert.ok(!studio.capabilities.includes('sandbox-preview') && studio.capabilities.includes('code-graph'))
})

test('页面接口：按当前会话的项目目录查图谱状态，建图后可查体检、画布、改动与编码准则', async () => {
  const before = await engineering.dispatch({ action: 'status', root }) as { root: string; graph: object | null }
  assert.equal(before.root, root); assert.equal(before.graph, null)
  await assert.rejects(engineering.dispatch({ action: 'health', root }), /这个项目还没有建过图谱/)
  await assert.rejects(engineering.dispatch({ action: 'status', root: join(root, 'missing') }), /项目目录不存在或无法访问/)
  const built = await engineering.dispatch({ action: 'build', root }) as { overview: { root: string; stats: { files: number } } }
  assert.equal(built.overview.root, root); assert.ok(built.overview.stats.files > 3)
  const status = await engineering.dispatch({ action: 'status', root }) as { graph: { stats: { files: number } } | null }
  assert.equal(status.graph?.stats.files, built.overview.stats.files)
  // 目录写法不同（大小写、分隔符）也能对上同一份图谱。
  const variant = process.platform === 'win32' ? root.replaceAll('\\', '/').replace(/^[A-Z]/, letter => letter.toLowerCase()) : root + '/'
  assert.equal((await engineering.dispatch({ action: 'status', root: variant }) as { root: string }).root, root)
  const health = await engineering.dispatch({ action: 'health', root }) as { quality: { grade: string }; scale: { files: number } }
  assert.match(health.quality.grade, /^[A-D]$/); assert.equal(health.scale.files, built.overview.stats.files)
  assert.ok((await engineering.dispatch({ action: 'canvas', root }) as { nodes: object[] }).nodes.length > 0)
  assert.equal((await engineering.dispatch({ action: 'changes', root }) as { available: boolean }).available, true)
  const snapshot = await engineering.dispatch({ action: 'snapshot' }) as { graphs: object[]; skills: object[]; tasks: object[]; standalone: boolean }
  assert.deepEqual([snapshot.graphs.length, snapshot.skills.length, snapshot.tasks.length, snapshot.standalone], [1, 10, studioTasks().length, false])
  // 会话里的工具与页面用的是同一份图谱。
  assert.equal((await invoke('eng_graph', { action: 'overview' })).stats.files, built.overview.stats.files)
  // 关闭常驻准则后，系统提示词只保留调用指引。
  await engineering.dispatch({ action: 'configure', settings: { principles: false } })
  assert.equal(prompts.get('studio-design-engineering')!.includes('eng-coding-principles'), false)
  assert.equal((await engineering.dispatch({ action: 'remove', root }) as { graphs: object[] }).graphs.length, 0)
})

test('独立的研发工作室还装着时：不重复注册工具、提示词与技能，页面接口照常可用并标明状态', async () => {
  const registered = tools.size, sections = prompts.size, provided = providers.length
  const second = await applyEngineering(host(['eng_workspace']) as never, { skillsDir, tasks: [] })
  assert.equal(second.standalone, true)
  assert.deepEqual([tools.size, prompts.size, providers.length], [registered, sections, provided])
  assert.equal((await second.dispatch({ action: 'snapshot' }) as { standalone: boolean }).standalone, true)
})
