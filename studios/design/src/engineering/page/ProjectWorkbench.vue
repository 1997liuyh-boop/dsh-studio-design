<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { call, type ProjectStatus, type Snapshot } from './api.ts'
import { useRequest } from './use-request.ts'
import GlobalView from './GlobalView.vue'
import CodeExplorer from './CodeExplorer.vue'
import ChangesPanel from './ChangesPanel.vue'
import PlansPanel from './PlansPanel.vue'
import PrinciplesPanel from './PrinciplesPanel.vue'

/**
 * 「项目工作区」里的研发工作台：跟随当前 dsh 会话的项目，
 * 提供项目总览（体检）、代码探索（图谱）、改动分析、迭代方案与编码准则。
 * 原来是独立的研发工作室页面，那里要手动填项目路径；这里直接用当前会话的项目。
 */
interface Props {
  /** 当前会话的项目目录；没有打开项目会话时为空串 */
  root: string
  /** 项目名称，显示在说明里 */
  projectName?: string
}
const props = withDefaults(defineProps<Props>(), { projectName: '' })

type Page = 'overview' | 'explore' | 'changes' | 'plans' | 'principles'
const pages: { id: Page; label: string; description: string }[] = [
  { id: 'overview', label: '项目总览', description: '从质量依据和改动热点，找到最值得先做的事。' },
  { id: 'explore', label: '代码探索', description: '沿着文件、符号与执行流程，理解代码如何协作。' },
  { id: 'changes', label: '改动分析', description: '把当前 Git 改动映射到符号，确认影响范围与回归重点。' },
  { id: 'plans', label: '迭代方案', description: '阅读真实方案，并对照当前代码核对实施情况。' },
  { id: 'principles', label: '编码准则', description: '管理工程方法与全局附加规则，查看模型实际收到的要求。' },
]
/** 记住上次停留的页签；浏览器禁止存储时只在本次打开期间保留。 */
function remembered(): string {
  try { return localStorage.getItem('design.workbench.page') ?? '' }
  catch (error) { return '' }
}
const page = ref<Page>(pages.find(item => item.id === remembered())?.id ?? 'overview')
const current = computed(() => pages.find(item => item.id === page.value)!)
const rulesDirty = ref(false), pendingPage = ref<Page | null>(null)
/** 图谱重建或移除后加一，让各面板重新读取。 */
const revision = ref(0)
const target = ref(''), exploreMode = ref<'graph' | 'structure'>('graph'), removing = ref(false)
const { data: snapshot, error: snapshotError, run: runSnapshot } = useRequest<Snapshot>()
const { data: status, loading: statusLoading, error: statusError, run: runStatus, reset: resetStatus } = useRequest<ProjectStatus>()
/** 建图、同步与移除共用一个进行中标记：这些操作可能持续几秒到几十秒。 */
const working = ref(''), workError = ref('')

/** 规范化后的项目目录：图谱按它记录，之后的查询都用它。 */
const graphRoot = computed(() => status.value?.root ?? '')
const graph = computed(() => status.value?.graph ?? null)
const builtAt = computed(() => graph.value ? new Date(graph.value.builtAt).toLocaleString('zh-CN') : '')
const name = computed(() => props.projectName || props.root.split(/[\\/]/).filter(Boolean).pop() || '')

function navigate(next: Page) {
  if (page.value === 'principles' && rulesDirty.value && next !== page.value) pendingPage.value = next
  else page.value = next
}
function discardAndNavigate() {
  if (!pendingPage.value) return
  page.value = pendingPage.value; pendingPage.value = null; rulesDirty.value = false
}
async function refreshSnapshot() { await runSnapshot(signal => call({ action: 'snapshot' }, signal)) }
async function refreshStatus() {
  if (!props.root) { resetStatus(); return }
  await runStatus(signal => call({ action: 'status', root: props.root }, signal))
}
/** 建立或同步图谱；force 为真时丢弃缓存全量重建。 */
async function build(force = false) {
  if (working.value || !props.root) return
  working.value = force ? '正在同步图谱…' : '正在建立图谱…'; workError.value = ''
  const owner = props.root
  try {
    await call(force ? { action: 'rebuild', root: graphRoot.value || owner } : { action: 'build', root: owner })
    if (owner !== props.root) return
    await refreshStatus()
    revision.value += 1
  } catch (cause) { if (owner === props.root) workError.value = cause instanceof Error ? cause.message : '图谱没有建成，请重试' }
  finally { working.value = '' }
}
/** 只移除图谱缓存，项目源码与迭代文档不动。 */
async function remove() {
  if (working.value || !graphRoot.value) return
  working.value = '正在移除图谱…'; workError.value = ''
  try { await call({ action: 'remove', root: graphRoot.value }); removing.value = false; await refreshStatus(); revision.value += 1 }
  catch (cause) { workError.value = cause instanceof Error ? cause.message : '图谱没有移除，请重试' }
  finally { working.value = '' }
}
/** 从改动分析跳到代码探索里的某个节点。 */
function inspect(id: string) { target.value = id; exploreMode.value = 'graph'; page.value = 'explore' }

watch(() => props.root, () => { target.value = ''; removing.value = false; workError.value = ''; void refreshStatus() })
watch(page, value => {
  try { localStorage.setItem('design.workbench.page', value) }
  catch (error) { /* 存储受限时保留内存中的选择 */ }
})
onMounted(() => { void refreshSnapshot(); void refreshStatus() })
</script>

<template>
  <section class="workbench" aria-label="研发工作台">
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="mr-auto text-base font-medium">研发工作台</h3>
      <template v-if="graph && page !== 'principles'">
        <span class="text-xs text-muted" :title="'图谱更新于 ' + builtAt">{{ graph.stats.files }} 个文件 · {{ graph.commit.slice(0, 8) || '非 Git 项目' }}</span>
        <button type="button" class="ghost" :disabled="!!working" @click="build(true)">{{ working || '同步图谱' }}</button>
        <button type="button" class="ghost" :disabled="!!working" :aria-expanded="removing" @click="removing = !removing">管理</button>
      </template>
    </div>
    <p class="mt-1 text-xs leading-5 text-muted">当前项目的代码知识图谱、体检、改动分析、迭代方案与编码准则；会话里用 <code class="rounded bg-canvas px-1">@设计工作室:建立知识图谱</code> 等指令，或直接问项目代码的问题。</p>

    <p v-if="snapshot?.standalone" role="alert" class="notice mt-4">独立的「研发工作室」插件还装着，会话里的研发工具（eng_workspace 等）仍由它提供。它的功能已经并入这里：在工作室控制台卸载「研发工作室」并重启 dsh 后，由设计工作室接管。</p>
    <p v-if="snapshotError" role="alert" class="notice mt-4">{{ snapshotError }} <button type="button" class="link ml-2" @click="refreshSnapshot">重新读取</button></p>

    <nav aria-label="研发工作台导航" class="studio-nav mt-4">
      <button v-for="item in pages" :key="item.id" type="button" class="nav-item" :aria-current="page === item.id ? 'page' : undefined" @click="navigate(item.id)">{{ item.label }}</button>
    </nav>
    <p class="mt-3 text-xs leading-5 text-muted">{{ current.description }}</p>

    <div v-if="pendingPage" role="alert" class="notice mt-4">编码准则有未保存的修改。请先保存，或放弃修改后切换。<button type="button" class="link ml-3" @click="discardAndNavigate">放弃并切换</button><button type="button" class="link ml-3" @click="pendingPage = null">继续编辑</button></div>
    <div v-if="removing" class="card mt-4 flex flex-wrap items-center gap-3 p-4">
      <p class="min-w-0 flex-1 text-xs leading-5 text-muted">移除「{{ name }}」的图谱缓存。项目源码、迭代文档与项目档案都会保留，之后可以重新建立。</p>
      <button type="button" class="ghost" :disabled="!!working" @click="remove">确认移除图谱</button><button type="button" class="ghost" @click="removing = false">取消</button>
    </div>
    <p v-if="workError" role="alert" class="notice mt-4">{{ workError }}</p>

    <div class="mt-5">
      <!-- 编码准则是全局设置，不依赖项目与图谱 -->
      <PrinciplesPanel v-if="page === 'principles' && snapshot" :snapshot="snapshot" @saved="refreshSnapshot" @dirty="rulesDirty = $event" />
      <p v-else-if="page === 'principles'" class="text-xs text-muted">正在读取编码准则…</p>
      <p v-else-if="!root" class="empty-state">先在 dsh 左侧工作区打开项目会话，这里会跟着显示该项目。</p>
      <p v-else-if="statusError" role="alert" class="notice">{{ statusError }} <button type="button" class="link ml-2" @click="refreshStatus">重新读取</button></p>
      <template v-else-if="graph">
        <GlobalView v-if="page === 'overview'" :key="graphRoot + revision" :root="graphRoot" mode="health" />
        <section v-else-if="page === 'explore'">
          <div class="mb-4 flex gap-2"><button type="button" class="chip" :data-on="exploreMode === 'graph'" @click="exploreMode = 'graph'">文件与符号</button><button type="button" class="chip" :data-on="exploreMode === 'structure'" @click="exploreMode = 'structure'">架构与流程</button></div>
          <CodeExplorer v-if="exploreMode === 'graph'" :key="graphRoot + revision" :root="graphRoot" :target="target" />
          <GlobalView v-else :key="graphRoot + revision" :root="graphRoot" mode="structure" />
        </section>
        <ChangesPanel v-else-if="page === 'changes'" :key="graphRoot + revision" :root="graphRoot" @select="inspect" />
        <PlansPanel v-else-if="page === 'plans'" :key="graphRoot + revision" :root="graphRoot" />
      </template>
      <p v-else-if="statusLoading && !status" class="text-xs text-muted">正在读取图谱状态…</p>
      <div v-else class="empty-state">
        <h4 class="text-sm font-medium">还没有为「{{ name }}」建立代码知识图谱</h4>
        <p class="mt-2 max-w-md text-xs leading-6 text-muted">建立后可以查看项目体检、代码图谱、改动影响与迭代方案。图谱保存在工作室数据目录，不会向项目写入文件；会话里调用研发工具时也会自动建立。</p>
        <button type="button" class="primary mt-4" :disabled="!!working" @click="build()">{{ working || '建立图谱' }}</button>
      </div>
    </div>
    <p class="mt-6 border-t border-line pt-3 text-[11px] leading-5 text-muted">静态分析覆盖 TypeScript / JavaScript / Vue；推断出的关系需要结合源码核实。</p>
  </section>
</template>
