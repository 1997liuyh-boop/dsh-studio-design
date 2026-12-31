<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { DshSelectOption, SetupTarget, SetupTest, Snapshot } from './types.ts'
import { pickDirectory, workspaceContext } from './picker.ts'
import { mastergoAdapter, mastergoForm, mastergoSpec } from './mastergo.ts'
import { builtInPrompts } from './prompt.ts'
import DshSelect from './DshSelect.vue'
import ProjectWorkbench from './engineering/page/ProjectWorkbench.vue'
import WireframeBoard from './WireframeBoard.vue'
import AnnotationBoard from './AnnotationBoard.vue'

/** GitHub 来源的默认地址：设计工作室每次发布都会把完整知识库同步到这个仓库的 knowledge 分支。 */
const PUBLISHED_REPOSITORY = 'https://github.com/1997liuyh-boop/dsh-studio-design'
const PUBLISHED_REF = 'knowledge'
const MAGIC_DOC = 'https://mastergo.com/help/ai-features/magic-mcp.html'

const state = ref<Snapshot | null>(null), selected = ref<{ sessionId: string; root: string } | null>(null)
const busy = ref(false), settingsOpen = ref(true), error = ref(''), status = ref('')
const testing = ref<SetupTarget | ''>('')
const promptsOpen = ref(false), promptId = ref('generate')
const prompts = builtInPrompts()
const selectedPrompt = computed(() => prompts.find(item => item.id === promptId.value) ?? prompts[0]!)
const promptOptions = computed<DshSelectOption[]>(() => prompts.map(item => ({ value: item.id, label: item.title })))
const rebornSource = ref('builtin'), rebornRoot = ref(''), repository = ref(''), sourceRef = ref('')
/** 读取方式：Vibe（本机画布）、Magic（远程团队文件）或自定义命令。 */
const readMethod = ref<'vibe' | 'magic' | 'custom'>('vibe'), mastergoToken = ref('')
const mastergoAddress = ref(''), mastergoVersion = ref('')
const mastergoCommand = ref(''), mastergoArgs = ref('[]'), rebornCommand = ref(''), rebornArgs = ref('[]')

const readOptions: DshSelectOption[] = [
  { value: 'vibe', label: 'Vibe MCP · 本机画布', description: '在 MasterGo 桌面端打开文件并开启文件内 MCP，无需令牌' },
  { value: 'magic', label: 'Magic MCP · 远程团队文件', description: '用个人访问令牌读取团队文件，需团队版及以上席位' },
  { value: 'custom', label: '自定义命令', description: '自己填写适配器的启动命令与参数' },
]
const sourceOptions: DshSelectOption[] = [
  { value: 'builtin', label: '内置 · 随插件发布', description: '离线可用，版本跟随当前安装的设计工作室' },
  { value: 'github', label: 'GitHub · 最新发布', description: '获取设计工作室最新发布的完整知识库，不用重装插件' },
  { value: 'local', label: '本地目录', description: '选择本机已生成的 Reborn 知识库' },
]
/** 自定义命令被识别成哪个官方适配器（直接用 node 启动 vibe-mcp 等写法）。 */
const detected = computed(() => {
  if (readMethod.value !== 'custom') return null
  try { return mastergoAdapter({ command: mastergoCommand.value, args: JSON.parse(mastergoArgs.value) }) } catch { return null }
})
const tests = computed(() => state.value?.tests ?? {})
/** 本项目的组件库模式：没有设置过时按默认使用 Reborn。在第 2 步「组件知识库」里选择。 */
const libraryOptions: DshSelectOption[] = [
  { value: 'reborn', label: '使用 Reborn UI', description: '按映射表与知识库选组件，缺失的组件由工作室安装' },
  { value: 'none', label: '不使用组件库', description: '语义化原生标签 + Tailwind，复用项目已有组件' },
]
const library = ref('reborn')
/** 本项目是否不使用组件库。 */
const plain = computed(() => library.value === 'none')
/** 流程图上的三个步骤；配置一次，之后在项目会话里用 @设计工作室 发起任务。 */
const steps = computed(() => [
  { id: 'mastergo' as const, title: '设计稿读取', summary: readOptions.find(item => item.value === readMethod.value)?.label ?? '' },
  { id: 'reborn' as const, title: '组件知识库', summary: plain.value ? '不使用组件库' : sourceOptions.find(item => item.value === rebornSource.value)?.label ?? '' },
  { id: 'project' as const, title: '项目工作区', summary: state.value?.project?.name || selected.value?.root.split(/[\\/]/).pop() || '未打开项目会话' },
])
function badge(test: SetupTest | undefined, target: SetupTarget) {
  // 本项目不使用组件库时，组件知识库这一步不用配置也不用测试
  if (target === 'reborn' && plain.value) return { tone: 'idle', text: '不使用' }
  if (testing.value === target) return { tone: 'running', text: '测试中' }
  if (!test) return { tone: 'idle', text: '未测试' }
  return test.ok ? { tone: 'ok', text: '成功' } : { tone: 'fail', text: '失败' }
}
const lifetime = new AbortController()
let mounted = false, polling = false, initialized = false, timer: ReturnType<typeof setInterval> | undefined
let refreshedAt = 0

async function api(input: object = { action: 'snapshot' }, sessionId = selected.value?.sessionId): Promise<Snapshot> {
  const response = await fetch('/studio-projects/design/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...input, sessionId }), signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(180_000)]) })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error ?? '工作室请求失败，请重试')
  return value
}
function receive(value: Snapshot, settings = false) {
  if (!mounted || (value.context?.sessionId ?? '') !== (selected.value?.sessionId ?? '')) return
  state.value = value
  if (settings || !initialized) {
    const config = value.settings, form = mastergoForm(config.mastergo)
    rebornSource.value = config.rebornSource ?? 'builtin'; rebornRoot.value = config.rebornRoot
    repository.value = config.rebornRepository ?? ''; sourceRef.value = config.rebornRef ?? 'main'
    if (rebornSource.value === 'github') usePublishedWhenUnbuilt()
    readMethod.value = form.mode === 'custom' ? 'custom' : form.service; mastergoToken.value = ''; mastergoAddress.value = form.address; mastergoVersion.value = form.version
    mastergoCommand.value = config.mastergo.command; mastergoArgs.value = JSON.stringify(config.mastergo.args)
    rebornCommand.value = config.reborn.command; rebornArgs.value = JSON.stringify(config.reborn.args)
    initialized = true
  }
}
async function refresh(force = true) {
  const context = await workspaceContext(lifetime.signal)
  if (!mounted) return
  if (context?.sessionId !== selected.value?.sessionId || context?.root !== selected.value?.root) {
    selected.value = context; state.value = null; error.value = ''; status.value = ''
    refreshedAt = 0
  }
  if (!force && Date.now() - refreshedAt < 10_000) return
  receive(await api())
  refreshedAt = Date.now()
}
async function perform(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true; error.value = ''; status.value = ''
  const owner = selected.value?.sessionId
  try { await action() }
  catch (cause) { if (mounted && owner === selected.value?.sessionId) error.value = cause instanceof Error ? cause.message : '操作未完成，请重试' }
  finally { busy.value = false }
}
/** Reborn-UI 源码仓库没有生成后的知识库，GitHub 来源默认改成设计工作室发布的 knowledge 分支。 */
function usePublishedWhenUnbuilt() {
  if (!repository.value.trim() || /\/Reborn-UI\/?$/i.test(repository.value.trim())) { repository.value = PUBLISHED_REPOSITORY; sourceRef.value = PUBLISHED_REF }
}
function changeSource(value: string) { if (value === 'github') usePublishedWhenUnbuilt() }
function changeReadMethod(value: string) {
  if (value === 'custom') {
    // 从当前表单生成一份可编辑的命令，便于在官方写法上改动。
    try { const spec = mastergoSpec(mastergoAddress.value || 'http://127.0.0.1:30678', mastergoVersion.value || 'latest', 'vibe'); if (!mastergoCommand.value || mastergoCommand.value === 'npx') { mastergoCommand.value = spec.command; mastergoArgs.value = JSON.stringify(spec.args) } } catch { /* 地址无效时保留原命令 */ }
    return
  }
  mastergoAddress.value = value === 'magic' ? 'https://mastergo.com' : 'http://127.0.0.1:30678'
  mastergoVersion.value = 'latest'
}
function parseArgs(raw: string, label: string): string[] {
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new Error(label + '需要 JSON 数组，例如 ["-y", "@mastergo/vibe-mcp@latest"]') }
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error(label + '需要字符串数组')
  return value
}
async function saveSettings() {
  if (!state.value) return
  const mastergo = readMethod.value === 'custom' ? { command: mastergoCommand.value.trim(), args: parseArgs(mastergoArgs.value, 'MasterGo 参数') } : mastergoSpec(mastergoAddress.value, mastergoVersion.value || 'latest', readMethod.value)
  const next = { ...state.value.settings, rebornSource: rebornSource.value, rebornRoot: rebornRoot.value, rebornRepository: repository.value, rebornRef: sourceRef.value,
    mastergo, mastergoToken: mastergoToken.value, reborn: { command: rebornCommand.value, args: parseArgs(rebornArgs.value, 'Reborn 参数') } }
  receive(await api({ action: 'configure', settings: next }), true)
  mastergoToken.value = ''
}
/** 保存当前表单后测试某一步，结果显示在该步骤卡片与流程图节点上。 */
function testStep(target: SetupTarget) {
  void perform(async () => {
    testing.value = target
    try {
      if (target !== 'project') await saveSettings()
      receive(await api({ action: 'test', target }), true)
      const result = state.value?.tests?.[target]
      status.value = result ? (result.ok ? '测试通过：' : '测试失败：') + result.message : ''
    } finally { testing.value = '' }
  })
}
function chooseKnowledge() { void perform(async () => { const path = await pickDirectory(); if (path) rebornRoot.value = path }) }
function decideWireframe(approve: boolean, feedback: string) {
  const id = state.value?.wireframe?.id
  if (!id) return
  void perform(async () => {
    receive(await api({ action: approve ? 'wireframe-approve' : 'wireframe-reject', id, feedback }))
    status.value = approve ? '白膜已通过。若会话已暂停，请发送「继续」。' : '已退回，等待重新评估。'
  })
}
function copyPrompt() { void perform(async () => { await navigator.clipboard.writeText(selectedPrompt.value.content); status.value = '内置提示词已复制' }) }
watch(() => state.value?.workspace?.library, value => { library.value = value || 'reborn' }, { immediate: true })
function saveLibrary(value: string) { void perform(async () => { if (!state.value?.workspace) throw new Error('请先打开项目会话'); receive(await api({ action: 'save-workspace', workspace: { ...state.value.workspace, library: value } })); status.value = value === 'none' ? '本项目已设为不使用组件库' : '本项目已设为使用 Reborn UI' }) }
function focusStep(id: string) { if (!settingsOpen.value) settingsOpen.value = true; requestAnimationFrame(() => document.getElementById('step-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })) }
onMounted(() => {
  mounted = true
  void perform(refresh)
  timer = setInterval(async () => {
    if (polling || busy.value) return
    polling = true
    try { await refresh(false) } catch (cause) { if (mounted) error.value = cause instanceof Error ? cause.message : '工作区暂不可用，请刷新' }
    finally { polling = false }
  }, 2000)
})
onUnmounted(() => { mounted = false; clearInterval(timer); lifetime.abort() })
</script>

<template>
  <main class="min-h-screen bg-canvas px-4 py-6 font-sans text-sm text-ink sm:px-8">
    <div class="mx-auto max-w-5xl space-y-5">
      <header class="flex items-start justify-between gap-4 border-b border-line pb-5">
        <div><h1 class="text-2xl font-medium tracking-tight">设计工作室</h1><p class="mt-2 text-muted">按流程配置一次，之后在项目会话里输入 <code class="rounded bg-panel px-1">@设计工作室:实现设计稿 链接或需求</code> 即可开始。</p></div>
        <div class="flex shrink-0 flex-wrap justify-end gap-2"><button class="rounded-lg border border-line bg-panel px-3 py-2 hover:border-accent" :aria-expanded="promptsOpen" aria-controls="built-in-prompts" @click="promptsOpen = !promptsOpen">内置提示词</button><button class="rounded-lg border border-line bg-panel px-3 py-2 hover:border-accent" :aria-expanded="settingsOpen" aria-controls="setup-steps" @click="settingsOpen = !settingsOpen">{{ settingsOpen ? '收起配置' : '展开配置' }}</button></div>
      </header>
      <p v-if="busy" role="status" class="text-accent">{{ testing ? '正在测试连接…' : '正在处理…' }}</p>
      <p v-if="error" role="alert" class="rounded-lg border border-[#f3c4c4] bg-[#fff5f5] p-3 text-[#b42318]">{{ error }}</p>
      <p v-if="status" role="status" class="text-muted">{{ status }}</p>

      <WireframeBoard v-if="state?.wireframe && state.context" :key="state.wireframe.id"
        :sheet="state.wireframe" :session-id="state.context.sessionId" :busy="busy" @decide="decideWireframe" />

      <!-- 流程图总览：三个配置步骤，节点上显示最近一次测试结果，点击跳到对应步骤 -->
      <nav aria-label="配置流程" class="rounded-xl border border-line bg-panel p-4">
        <ol class="flex flex-wrap items-stretch gap-2">
          <template v-for="(step, index) in steps" :key="step.id">
            <li class="min-w-[150px] flex-1">
              <button type="button" class="flow-node" :data-tone="badge(tests[step.id], step.id).tone" @click="focusStep(step.id)">
                <span class="flow-index">{{ index + 1 }}</span>
                <span class="min-w-0 flex-1 text-left"><span class="block font-medium">{{ step.title }}</span><span class="block truncate text-xs text-muted">{{ step.summary }}</span></span>
                <span class="flow-badge" :data-tone="badge(tests[step.id], step.id).tone">{{ badge(tests[step.id], step.id).text }}</span>
              </button>
            </li>
            <li v-if="index < steps.length - 1" aria-hidden="true" class="flow-arrow">→</li>
          </template>
        </ol>
      </nav>

      <!-- 批注调整：页面还原出来之后，对着页面截图提批注，让模型逐条微调 -->
      <AnnotationBoard :session-id="selected?.sessionId ?? ''" />

      <section v-if="settingsOpen" id="setup-steps" aria-label="配置步骤" class="flow-steps">
        <!-- 第 1 步：设计稿读取 -->
        <article id="step-mastergo" class="flow-step" :data-tone="badge(tests.mastergo, 'mastergo').tone">
          <span class="flow-index flow-step-index">1</span>
          <div class="flow-card">
            <div class="flex flex-wrap items-center justify-between gap-2"><h2 class="text-base font-medium">设计稿读取 · MasterGo</h2><span class="flow-badge" :data-tone="badge(tests.mastergo, 'mastergo').tone">{{ badge(tests.mastergo, 'mastergo').text }}</span></div>
            <div class="mt-4 space-y-3">
              <div class="flex flex-wrap items-center gap-3"><span id="read-method-label" class="w-20 shrink-0 text-muted">读取方式</span><DshSelect v-model="readMethod" :options="readOptions" :disabled="busy" aria-label="读取方式" @change="changeReadMethod" /></div>
              <template v-if="readMethod === 'vibe'">
                <p class="text-xs text-muted">在 MasterGo 桌面端打开目标文件，并在文件内开启 MCP；无需令牌。</p>
                <label class="block">服务地址<input v-model="mastergoAddress" :disabled="busy" class="field" placeholder="http://127.0.0.1:30678"></label>
                <label class="block">适配器版本<input v-model="mastergoVersion" :disabled="busy" class="field" placeholder="latest"></label>
                <label class="block">个人访问令牌（可选）<input v-model="mastergoToken" type="password" autocomplete="off" :placeholder="state?.mastergoTokenSet ? '已保存，留空保留原令牌' : '填写后预读会校正节点位置'" :disabled="busy" class="field">
                  <span class="mt-2 block text-xs leading-5 text-muted">本机画布的导出不带组件实例的坐标，翻转、旋转的图形位置也会写偏。填了令牌后，预读会另外向 MasterGo 取一次各区块的坐标来校正；不填时这些位置在数据异常清单里列为待补。获取：登录 mastergo.com → 个人设置 → 安全设置 → 个人访问令牌 → 生成令牌。令牌只保存在本机。</span></label>
              </template>
              <template v-else-if="readMethod === 'magic'">
                <p class="text-xs leading-5 text-muted">读取有权限的团队文件，不需要打开桌面端。需要 MasterGo 团队版及以上的编辑或研发席位。<a :href="MAGIC_DOC" target="_blank" rel="noreferrer" class="text-accent underline">Magic MCP 说明</a></p>
                <p class="text-xs leading-5 text-muted">这种方式读不到「当前选区」：在 MasterGo 里对要还原的图层点「复制链接」，把链接写进需求。工作室会按链接直接读取设计数据并预读（结构、矢量图与图片原图）；账号没有开通图层渲染时没有截图，实现后的图片对比不可用，只做尺寸与样式核对。</p>
                <label class="block">服务地址<input v-model="mastergoAddress" :disabled="busy" class="field" placeholder="https://mastergo.com"></label>
                <label class="block">个人访问令牌<input v-model="mastergoToken" type="password" autocomplete="off" :placeholder="state?.mastergoTokenSet ? '已保存，留空保留原令牌' : '粘贴个人访问令牌'" :disabled="busy" class="field">
                  <span class="mt-2 block text-xs leading-5 text-muted">获取：登录 mastergo.com → 个人设置 → 安全设置 → 个人访问令牌 → 生成令牌。令牌只保存在本机，以环境变量传给适配器，不进入会话或命令参数。</span></label>
              </template>
              <template v-else>
                <p class="text-xs text-muted">{{ detected ? '已识别为 ' + (detected.service === 'vibe' ? 'Vibe 本机适配器' : 'Magic 远程适配器') + '（' + detected.address + '），画布探测与预读照常可用。' : '自定义命令不做画布探测，测试时会在当前项目会话里启动它并核对读取工具。' }}</p>
                <label class="block">命令<input v-model="mastergoCommand" :disabled="busy" class="field" placeholder="npx"></label>
                <label class="block">参数（JSON 数组）<input v-model="mastergoArgs" :disabled="busy" class="field"></label>
                <label v-if="detected?.service === 'magic'" class="block">个人访问令牌<input v-model="mastergoToken" type="password" autocomplete="off" :placeholder="state?.mastergoTokenSet ? '已保存，留空保留原令牌' : '粘贴个人访问令牌'" :disabled="busy" class="field"></label>
              </template>
              <div class="flex flex-wrap items-center gap-3"><button :disabled="busy" class="rounded-lg bg-accent px-4 py-2 text-white hover:brightness-110 disabled:opacity-40" @click="testStep('mastergo')">保存并测试连接</button><span v-if="state?.mastergoCanvas?.message && readMethod !== 'magic'" class="text-xs text-muted">{{ state.mastergoCanvas.message }}<template v-if="state.mastergoCanvas.documentId"> · 文件 {{ state.mastergoCanvas.documentId }}</template></span></div>
              <p v-if="tests.mastergo" class="flow-result" :data-tone="tests.mastergo.ok ? 'ok' : 'fail'">{{ tests.mastergo.ok ? '✓' : '✕' }} {{ tests.mastergo.message }}</p>
            </div>
          </div>
        </article>

        <!-- 第 2 步：组件知识库 -->
        <article id="step-reborn" class="flow-step" :data-tone="badge(tests.reborn, 'reborn').tone">
          <span class="flow-index flow-step-index">2</span>
          <div class="flow-card">
            <div class="flex flex-wrap items-center justify-between gap-2"><h2 class="text-base font-medium">组件知识库 · Reborn UI</h2><span class="flow-badge" :data-tone="badge(tests.reborn, 'reborn').tone">{{ badge(tests.reborn, 'reborn').text }}</span></div>
            <div class="mt-4 space-y-3">
              <!-- 用不用组件库按项目保存，所以要先打开项目会话才能选 -->
              <div class="flex flex-wrap items-center gap-3"><span class="w-20 shrink-0 text-muted">组件库</span><DshSelect v-model="library" :options="libraryOptions" :disabled="busy || !state?.workspace" aria-label="本项目使用的组件库" @change="saveLibrary" /></div>
              <p class="text-xs text-muted">{{ !state?.workspace ? '用不用组件库按项目保存：先在 dsh 左侧工作区打开项目会话，再在这里选择。不需要组件库的项目可以选「不使用组件库」，这一步就不用配置了。' : plain ? '本项目的设计任务不调用 Reborn，也不往项目里安装组件：按稿面用原生标签与 Tailwind 实现，审计照常核对尺寸、样式与位置。这一步不用配置，也不用测试。' : '只对本项目生效。单次任务想换做法，在需求里写「不使用组件库」或「使用 Reborn 组件库」即可。' }}</p>
              <template v-if="!plain">
              <div class="flex flex-wrap items-center gap-3"><span class="w-20 shrink-0 text-muted">来源</span><DshSelect v-model="rebornSource" :options="sourceOptions" :disabled="busy" aria-label="知识库来源" @change="changeSource" /></div>
              <p class="text-xs text-muted">当前 {{ state?.components.length ?? 0 }} 个组件 · {{ state?.connections.reborn.state === 'connected' ? 'Reborn MCP 已连接' : state?.connections.reborn.message || '正在读取组件资料' }}</p>
              <div v-if="rebornSource === 'github'" class="space-y-3">
                <p class="text-xs leading-5 text-muted">默认从设计工作室仓库的 knowledge 分支获取：每次发布都会把最新的 Reborn 知识库同步过去，测试时自动拉取并固定版本。Reborn-UI 源码仓库本身不含生成后的知识库，不能直接使用。</p>
                <label class="block">仓库链接<input v-model="repository" :disabled="busy" class="field"></label>
                <label class="block">分支或版本<input v-model="sourceRef" :disabled="busy" class="field"></label>
                <button type="button" :disabled="busy" class="text-xs text-accent underline" @click="repository = PUBLISHED_REPOSITORY; sourceRef = PUBLISHED_REF">恢复默认地址</button>
              </div>
              <div v-if="rebornSource === 'local'" class="flex flex-wrap gap-2"><input v-model="rebornRoot" aria-label="本地知识库目录" :disabled="busy" placeholder="知识库文件夹" class="field mt-0 min-w-0 flex-1"><button :disabled="busy" class="rounded-lg border border-line px-3 py-2" @click="chooseKnowledge">选择文件夹</button></div>
              <details class="text-xs text-muted"><summary class="cursor-pointer">版本与高级设置</summary>
                <dl class="mt-3 space-y-2 break-all"><dt>资料来源</dt><dd>{{ state?.source?.repository || '插件内置' }}</dd><dt>缓存版本</dt><dd>{{ state?.source?.commit || '随插件发布' }}</dd><dt>Reborn 源码版本</dt><dd>{{ state?.source?.contentCommit || '随插件发布' }}</dd></dl>
                <label class="mt-3 block">Reborn 命令（留空使用内置服务）<input v-model="rebornCommand" :disabled="busy" class="field"></label>
                <label v-if="rebornCommand.trim()" class="block">Reborn 参数（JSON 数组）<input v-model="rebornArgs" :disabled="busy" class="field"></label>
                <p class="mt-2">--kb-dir 指定 knowledge 目录，--spec-dir 指定规范目录。内置服务自动设置，无需 Token 或端口。</p>
              </details>
              <button :disabled="busy" class="rounded-lg bg-accent px-4 py-2 text-white hover:brightness-110 disabled:opacity-40" @click="testStep('reborn')">{{ rebornSource === 'github' ? '保存、拉取并测试' : '保存并测试连接' }}</button>
              <p v-if="tests.reborn" class="flow-result" :data-tone="tests.reborn.ok ? 'ok' : 'fail'">{{ tests.reborn.ok ? '✓' : '✕' }} {{ tests.reborn.message }}</p>
              </template>
            </div>
          </div>
        </article>

        <!-- 第 3 步：项目工作区 -->
        <article id="step-project" class="flow-step" :data-tone="badge(tests.project, 'project').tone">
          <span class="flow-index flow-step-index">3</span>
          <div class="flow-card">
            <div class="flex flex-wrap items-center justify-between gap-2"><h2 class="text-base font-medium">项目工作区</h2><span class="flow-badge" :data-tone="badge(tests.project, 'project').tone">{{ badge(tests.project, 'project').text }}</span></div>
            <div class="mt-4 space-y-3">
              <template v-if="selected"><p class="font-medium">{{ state?.project?.name || selected.root.split(/[\\/]/).pop() }}</p><p class="break-all text-xs text-muted">{{ state?.context?.root || selected.root }}</p><p v-if="state?.projectError" class="text-[#b42318]">{{ state.projectError }}</p><p class="text-xs text-muted">跟随当前 dsh 会话。切换工作区后自动更新，已提交任务仍在原会话执行。</p>
                <p v-if="state?.workspace" class="text-xs text-muted">组件库：{{ plain ? '不使用组件库' : '使用 Reborn UI' }}（在第 2 步「组件知识库」里修改）</p></template>
              <p v-else class="text-muted">先在 dsh 左侧工作区打开项目会话。</p>
              <button :disabled="busy" class="rounded-lg bg-accent px-4 py-2 text-white hover:brightness-110 disabled:opacity-40" @click="testStep('project')">检测项目</button>
              <p v-if="tests.project" class="flow-result" :data-tone="tests.project.ok ? 'ok' : 'fail'">{{ tests.project.ok ? '✓' : '✕' }} {{ tests.project.message }}</p>
            </div>
            <!-- 研发工作台：当前项目的总览、代码探索、改动分析、迭代方案与编码准则 -->
            <ProjectWorkbench class="mt-5 border-t border-line pt-5" :root="state?.context?.root ?? ''" :project-name="state?.project?.name ?? ''" />
          </div>
        </article>
      </section>

      <section v-if="promptsOpen" id="built-in-prompts" class="min-w-0 space-y-4 rounded-xl border border-line bg-panel p-5" aria-label="内置提示词">
        <div class="flex flex-wrap items-center justify-between gap-3"><h2 class="text-base font-medium">内置提示词</h2><button :disabled="busy" class="rounded-lg border border-line px-3 py-2 hover:bg-canvas disabled:opacity-40" @click="copyPrompt">复制提示词</button></div>
        <p class="text-xs leading-5 text-muted">这里展示工作室实际使用的模板。任务执行时会填入当前项目、设计节点和模型能力；本页只读。</p>
        <div class="flex flex-wrap items-center gap-3"><span class="text-xs text-muted">任务类型</span><DshSelect v-model="promptId" :options="promptOptions" aria-label="任务类型" /></div>
        <pre tabindex="0" aria-label="提示词内容" class="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-canvas p-4 font-mono text-xs leading-6">{{ selectedPrompt.content }}</pre>
      </section>

    </div>
  </main>
</template>
