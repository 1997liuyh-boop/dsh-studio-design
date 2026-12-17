<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import AnnotationEditor from './AnnotationEditor.vue'
import { nodeAt, nodeLabel, nodesIn, type Annotation, type BoardEdit, type BoardNode, type BoardView, type Box } from './annotationModel.ts'

/** 批注板的参数。 */
interface Props {
  /** 当前项目会话的 ID；还没有打开项目会话时为空串 */
  sessionId: string
}
const props = defineProps<Props>()

/** 正在写的一条批注：新的没有 id；done 表示模型处理过，保存即重新打开。 */
interface Draft { id?: number; kind: 'node' | 'region'; box: Box; nodeId?: string; done?: boolean }

const view = ref<BoardView | null>(null)
/** 当前这张截图上的节点。接口在截图没换时不重复下发，所以单独留着。 */
const nodes = ref<BoardNode[]>([])
const url = ref(''), urlTouched = ref(false)
const capturing = ref(false), saving = ref(false), error = ref(''), status = ref('')
/** 并排对照设计稿、按原始大小显示。 */
const compare = ref(false), actual = ref(false)
const stage = ref<HTMLElement | null>(null), editorHost = ref<HTMLElement | null>(null)
/** 截图在面板上缩放的比例：显示宽度 ÷ 截图宽度。 */
const scale = ref(1)
const hover = ref<BoardNode | null>(null)
const drag = ref<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
const draft = ref<Draft | null>(null), draftNote = ref('')
/** 列表里鼠标停着或正在编辑的那一条。 */
const focused = ref<number | null>(null)

const board = computed(() => view.value?.board ?? null)
const capture = computed(() => board.value?.capture)
const items = computed(() => board.value?.items ?? [])
const openCount = computed(() => items.value.filter(item => item.status === 'open').length)
const doneCount = computed(() => items.value.filter(item => item.status === 'done').length)
const byId = computed(() => { const map = new Map<string, BoardNode>(); for (const node of nodes.value) if (!map.has(node.id)) map.set(node.id, node); return map })
/** 模型处理批注是在这张截图之后：画面已经变了。 */
const outdated = computed(() => !!capture.value && items.value.some(item => !!item.doneAt && item.doneAt > capture.value!.at))
const image = (kind: 'page' | 'design') => '/studio-projects/design/annot/image?sessionId=' + encodeURIComponent(props.sessionId) + '&kind=' + kind + '&t=' + encodeURIComponent(capture.value?.at ?? '')
/** 页面根在截图里的位置：设计稿一侧的坐标要减掉它。 */
const origin = computed(() => byId.value.get(view.value?.rootId ?? '')?.box ?? { x: 0, y: 0, width: capture.value?.width ?? 1, height: capture.value?.height ?? 1 })

const lifetime = new AbortController()
let timer: ReturnType<typeof setInterval> | undefined, polling = false, observer: ResizeObserver | undefined

/** 请求批注接口；known 告诉工作室面板手里已经有哪张截图的节点。 */
async function call(body: Record<string, unknown>, timeout = 30_000): Promise<BoardView> {
  const response = await fetch('/studio-projects/design/annot', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, sessionId: props.sessionId, known: nodes.value.length ? capture.value?.at : undefined }), signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]) })
  let value: BoardView & { error?: string }
  try { value = await response.json() } catch (cause) { throw new Error('工作室返回了无效响应，请刷新重试') }
  if (!response.ok) throw new Error(value.error ?? '请求失败，请重试')
  return value
}
/** 收下接口返回的批注板；会话已经换了的旧响应丢掉。 */
function receive(value: BoardView, owner: string) {
  if (owner !== props.sessionId) return
  if (!value.board?.capture) nodes.value = []
  else if (value.fresh) nodes.value = value.board.capture.nodes
  view.value = value
  if (!urlTouched.value) url.value = value.suggestedUrl
  if (draft.value?.id !== undefined && !value.board?.items.some(item => item.id === draft.value!.id)) draft.value = null
}
async function load() {
  if (!props.sessionId) { view.value = null; nodes.value = []; return }
  const owner = props.sessionId
  try { receive(await call({ action: 'board' }), owner); if (owner === props.sessionId) error.value = '' }
  catch (cause) { if (owner === props.sessionId && !lifetime.signal.aborted) error.value = cause instanceof Error ? cause.message : '批注读取失败，请重试' }
}
/** 截取（或重新截取）页面：预览没起来时工作室会先启动它，所以可能要等一两分钟。 */
async function shoot() {
  if (capturing.value || !props.sessionId) return
  const owner = props.sessionId
  capturing.value = true; error.value = ''; status.value = '正在截取页面：预览没起来时工作室会先启动它，可能要等一两分钟…'
  try {
    receive(await call({ action: 'capture', url: url.value.trim() }, 175_000), owner)
    if (owner === props.sessionId) { draft.value = null; status.value = '页面已截取：点选一个元素，或拖动框选一块区域，写下要怎么改。' }
  } catch (cause) { if (owner === props.sessionId) { status.value = ''; error.value = cause instanceof Error ? cause.message : '截取失败，请重试' } }
  finally { capturing.value = false }
}
/** 在批注板上做一次操作。 */
async function apply(edit: BoardEdit): Promise<boolean> {
  if (saving.value) return false
  const owner = props.sessionId
  saving.value = true; error.value = ''
  try { receive(await call({ action: 'edit', edit }), owner); return true }
  catch (cause) { if (owner === props.sessionId) error.value = cause instanceof Error ? cause.message : '保存失败，请重试'; return false }
  finally { saving.value = false }
}
async function saveDraft() {
  const current = draft.value
  if (!current) return
  const saved = await apply(current.id === undefined ? { op: 'add', box: current.box, kind: current.kind, nodeId: current.nodeId, note: draftNote.value }
    : current.done ? { op: 'reopen', id: current.id, note: draftNote.value } : { op: 'edit', id: current.id, note: draftNote.value })
  if (saved) { draft.value = null; status.value = current.id === undefined ? '已添加。写完所有批注后，在会话里发送「' + (view.value?.task ?? '') + '」。' : '已保存。' }
}
async function removeItem(id: number) { if (await apply({ op: 'remove', id })) { if (draft.value?.id === id) draft.value = null; status.value = '已删除 #' + id + '。' } }
async function clearDone() { if (await apply({ op: 'clear-done' })) status.value = '已处理的批注已清除。' }
async function copyTask() {
  const task = view.value?.task ?? ''
  try { await navigator.clipboard.writeText(task); status.value = '指令已复制：在项目会话里粘贴发送，模型会按批注逐条调整。' }
  catch (cause) { status.value = '复制没有成功，请在会话里手动输入：' + task }
}

/** 批注对着什么，用来显示。 */
function targetOf(item: { kind: 'node' | 'region'; nodeId?: string }): string {
  const node = item.nodeId ? byId.value.get(item.nodeId) : undefined
  if (item.kind === 'region') return node ? '框选区域 · 在 ' + nodeLabel(node) + ' 里' : '框选区域'
  return node ? nodeLabel(node) : item.nodeId ? '节点 ' + item.nodeId + '（这张截图上没有）' : '页面上的一块区域'
}
const px = (value: number) => Math.round(value * 10) / 10 + 'px'
/** 页面坐标的盒子 → 截图上的位置。 */
const boxStyle = (box: Box) => ({ left: px(box.x * scale.value), top: px(box.y * scale.value), width: px(box.width * scale.value), height: px(box.height * scale.value) })
/** 同一个盒子在设计稿那一侧的位置：减掉页面根的偏移，再按设计稿图片的显示比例放。 */
const designStyle = (box: Box) => { const ratio = scale.value * (capture.value?.width ?? 1) / Math.max(1, origin.value.width); return { left: px((box.x - origin.value.x) * ratio), top: px((box.y - origin.value.y) * ratio), width: px(box.width * ratio), height: px(box.height * ratio) } }
const dragBox = computed<Box | null>(() => drag.value ? { x: Math.min(drag.value.x0, drag.value.x1), y: Math.min(drag.value.y0, drag.value.y1), width: Math.abs(drag.value.x1 - drag.value.x0), height: Math.abs(drag.value.y1 - drag.value.y0) } : null)
/** 输入框贴着批注的框：默认在下面，贴近页面底部时放到上面。 */
const editorStyle = computed(() => {
  const current = draft.value, element = stage.value, shot = capture.value
  if (!current || !element || !shot) return {}
  const width = Math.min(320, element.clientWidth), left = Math.max(0, Math.min(current.box.x * scale.value, element.clientWidth - width))
  const below = (shot.height - current.box.y - current.box.height) * scale.value >= 190 || current.box.y * scale.value < 190
  return below ? { left: px(left), top: px((current.box.y + current.box.height) * scale.value + 8), width: px(width) } : { left: px(left), bottom: px((shot.height - current.box.y) * scale.value + 8), width: px(width) }
})

/** 指针位置 → 页面坐标。 */
function point(event: PointerEvent) {
  const rect = stage.value!.getBoundingClientRect(), shot = capture.value!
  return { x: Math.max(0, Math.min(shot.width, (event.clientX - rect.left) / scale.value)), y: Math.max(0, Math.min(shot.height, (event.clientY - rect.top) / scale.value)) }
}
let pressed: { x: number; y: number; clientX: number; clientY: number } | null = null
/** 正在写的批注已经有内容时不换目标，免得一次误点把字丢了。 */
const guarded = () => !!draft.value && !!draftNote.value.trim() && (draft.value.id === undefined || draftNote.value.trim() !== items.value.find(item => item.id === draft.value!.id)?.note)
function onDown(event: PointerEvent) {
  if (event.button !== 0 || !capture.value || (event.target as Element).closest('[data-pin], .note-editor')) return
  if (guarded()) { status.value = '先保存或取消正在写的这条批注。'; return }
  pressed = { ...point(event), clientX: event.clientX, clientY: event.clientY }
  stage.value?.setPointerCapture(event.pointerId)
}
function onMove(event: PointerEvent) {
  if (!capture.value) return
  const at = point(event)
  if (pressed) {
    // 拖出一小段距离才算框选，否则按点选。
    if (drag.value || Math.hypot(event.clientX - pressed.clientX, event.clientY - pressed.clientY) > 6) { drag.value = { x0: pressed.x, y0: pressed.y, x1: at.x, y1: at.y }; hover.value = null }
    return
  }
  hover.value = draft.value || (event.target as Element).closest('[data-pin], .note-editor') ? null : nodeAt(nodes.value, at.x, at.y) ?? null
}
function onUp(event: PointerEvent) {
  if (!pressed) return
  const start = pressed, region = dragBox.value
  pressed = null; drag.value = null
  stage.value?.releasePointerCapture(event.pointerId)
  if (region) {
    if (region.width < 8 || region.height < 8) return
    const anchor = nodesIn(nodes.value, region).anchor
    open({ kind: 'region', box: region, ...(anchor ? { nodeId: anchor.id } : {}) }, '')
    return
  }
  const node = nodeAt(nodes.value, start.x, start.y)
  if (node) open({ kind: 'node', box: { ...node.box }, nodeId: node.id }, '')
  else status.value = '这里没有可以点选的元素：拖动框选一块区域试试。'
}
function open(next: Draft, note: string) {
  draft.value = next; draftNote.value = note; hover.value = null; status.value = ''
  void nextTick(() => editorHost.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
}
/** 把截图滚到某条批注的位置。 */
function locate(id: number) {
  focused.value = id
  stage.value?.querySelector('[data-note="' + id + '"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}
/** 编辑已有的批注；处理过的那条保存时会重新打开。 */
function openItem(item: Annotation) {
  if (guarded() && draft.value?.id !== item.id) { status.value = '先保存或取消正在写的这条批注。'; return }
  focused.value = item.id
  open({ id: item.id, kind: item.kind, box: item.box, ...(item.nodeId ? { nodeId: item.nodeId } : {}), done: item.status === 'done' }, item.note)
}
function measure() { const element = stage.value, shot = capture.value; if (element && shot) scale.value = element.clientWidth / shot.width }
watch([stage, capture, compare, actual], () => {
  observer?.disconnect()
  if (!stage.value) return
  observer = new ResizeObserver(measure)
  observer.observe(stage.value)
  void nextTick(measure)
}, { flush: 'post' })
watch(() => props.sessionId, () => { view.value = null; nodes.value = []; draft.value = null; error.value = ''; status.value = ''; url.value = ''; urlTouched.value = false; void load() })
onMounted(() => {
  void load()
  // 模型登记处理结果后面板要跟上：定时读一遍，正在截取或保存时不读。
  timer = setInterval(async () => {
    if (polling || capturing.value || saving.value || !props.sessionId) return
    polling = true
    try { await load() } finally { polling = false }
  }, 4000)
})
onUnmounted(() => { clearInterval(timer); observer?.disconnect(); lifetime.abort() })
</script>

<template>
  <section class="min-w-0 rounded-xl border border-line bg-panel p-5" aria-label="批注调整">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0"><h2 class="text-base font-medium">批注调整</h2><p class="mt-1 text-xs leading-5 text-muted">页面还原出来之后，对着页面截图点选元素或框选一块，写下要怎么改，再让模型按批注逐条微调。</p></div>
      <div v-if="items.length" class="flex shrink-0 items-center gap-2 text-xs"><span class="flow-badge" :data-tone="openCount ? 'running' : 'idle'">待处理 {{ openCount }}</span><span class="flow-badge" :data-tone="doneCount ? 'ok' : 'idle'">已处理 {{ doneCount }}</span></div>
    </div>

    <p v-if="!sessionId" class="mt-4 text-muted">先在 dsh 左侧工作区打开项目会话。</p>
    <template v-else>
      <div class="mt-4 flex flex-wrap items-center gap-2">
        <input v-model="url" class="field mt-0 min-w-0 flex-1 basis-64" aria-label="页面的预览地址" placeholder="页面的预览地址，例如 http://localhost:3000/activity" :disabled="capturing" @input="urlTouched = true" @keydown.enter.prevent="shoot">
        <button class="rounded-lg bg-accent px-4 py-2 text-white hover:brightness-110 disabled:opacity-40" :disabled="capturing" @click="shoot">{{ capturing ? '正在截取…' : capture ? '重新截取页面' : '截取页面' }}</button>
        <button class="rounded-lg border border-line px-3 py-2 hover:border-accent disabled:opacity-40" :disabled="!openCount" :title="view?.task" @click="copyTask">复制调整指令</button>
      </div>
      <p v-if="error" role="alert" class="mt-3 rounded-lg border border-[#f3c4c4] bg-[#fff5f5] p-3 text-xs leading-5 text-danger">{{ error }}</p>
      <p v-else-if="status" role="status" class="mt-3 text-xs leading-5 text-muted">{{ status }}</p>
      <p v-if="outdated && !capturing" class="mt-3 rounded-lg border border-[#b8c6ef] bg-[#f4f6fd] p-3 text-xs leading-5 text-[#3651a3]">模型已经按批注改过页面，这张截图是改之前的。<button class="underline" @click="shoot">重新截取页面</button>查看效果，不满意的可以重新打开或继续批注。</p>
      <p v-for="warning in capture?.warnings ?? []" :key="warning" class="mt-2 text-xs text-amber">{{ warning }}</p>

      <div v-if="capture" class="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div class="min-w-0">
          <div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <label v-if="view?.reference" class="inline-flex cursor-pointer items-center gap-1.5"><input v-model="compare" type="checkbox" class="accent-[#4465bf]">对照设计稿</label>
            <label class="inline-flex cursor-pointer items-center gap-1.5"><input v-model="actual" type="checkbox" class="accent-[#4465bf]">原始大小</label>
            <span class="min-w-0 flex-1 truncate text-right" :title="capture.url">{{ capture.width }} × {{ capture.height }} · {{ new Date(capture.at).toLocaleTimeString() }} 截取</span>
          </div>
          <div class="note-scroll">
            <div class="flex items-start gap-3" :style="actual ? { width: 'max-content' } : {}">
              <!-- 设计稿一侧：只用来对照，批注的框同步画在上面 -->
              <figure v-if="compare && view?.reference" class="m-0 min-w-0" :style="actual ? { width: capture.width + 'px', flex: 'none' } : { flex: '1 1 0', maxWidth: capture.width + 'px' }">
                <figcaption class="mb-1 text-[11px] text-faint">设计稿</figcaption>
                <div class="note-stage" data-readonly="true">
                  <img :src="image('design')" alt="设计稿整页参考图" draggable="false">
                  <div v-if="hover" class="note-hover" :style="designStyle(hover.box)"></div>
                  <div v-for="item in items" :key="item.id" class="note-box" :data-status="item.status" :data-on="focused === item.id || draft?.id === item.id" :style="designStyle(item.box)"></div>
                  <div v-if="draft && draft.id === undefined" class="note-box" data-status="draft" :style="designStyle(draft.box)"></div>
                </div>
              </figure>
              <figure class="m-0 min-w-0" :style="actual ? { width: capture.width + 'px', flex: 'none' } : { flex: '1 1 0', maxWidth: capture.width + 'px' }">
                <figcaption v-if="compare && view?.reference" class="mb-1 text-[11px] text-faint">页面</figcaption>
                <div ref="stage" class="note-stage" :data-busy="saving" aria-label="页面截图：点选元素或拖动框选" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointercancel="onUp" @pointerleave="hover = null">
                  <img :src="image('page')" alt="页面截图" draggable="false" @load="measure">
                  <div v-if="hover" class="note-hover" :style="boxStyle(hover.box)"><span class="note-tip">{{ nodeLabel(hover) }}</span></div>
                  <div v-if="dragBox" class="note-box" data-status="draft" :style="boxStyle(dragBox)"></div>
                  <button v-for="item in items" :key="item.id" type="button" data-pin :data-note="item.id" class="note-box" :data-status="item.status" :data-on="focused === item.id || draft?.id === item.id" :style="boxStyle(item.box)" :aria-label="'批注 ' + item.id + '：' + item.note" @click="openItem(item)" @pointerenter="focused = item.id" @pointerleave="focused = null"><span class="note-pin">{{ item.id }}</span></button>
                  <div v-if="draft && draft.id === undefined" class="note-box" data-status="draft" :style="boxStyle(draft.box)"></div>
                  <div v-if="draft" ref="editorHost" class="note-editor-host" :style="editorStyle">
                    <AnnotationEditor v-model="draftNote" :target="targetOf(draft)" :index="draft.id" :busy="saving" :done="draft.done" @save="saveDraft" @cancel="draft = null" @remove="draft.id !== undefined && removeItem(draft.id)" />
                  </div>
                </div>
              </figure>
            </div>
          </div>
        </div>

        <aside class="min-w-0" aria-label="批注列表">
          <div class="mb-2 flex items-center justify-between gap-2"><h3 class="text-sm font-medium">批注 {{ items.length }} 条</h3><button v-if="doneCount" class="text-xs text-muted underline hover:text-ink disabled:opacity-40" :disabled="saving" @click="clearDone">清除已处理</button></div>
          <ol v-if="items.length" class="note-list">
            <li v-for="item in items" :key="item.id" class="note-card" :data-status="item.status" :data-on="focused === item.id || draft?.id === item.id" @pointerenter="focused = item.id" @pointerleave="focused = null">
              <div class="flex cursor-pointer items-center gap-2" title="点一下，在截图上找到这条批注" @click="locate(item.id)"><span class="note-pin" data-static="true" :data-status="item.status">{{ item.id }}</span><span class="min-w-0 flex-1 truncate text-xs text-muted" :title="targetOf(item)">{{ targetOf(item) }}</span><span class="flow-badge" :data-tone="item.status === 'done' ? 'ok' : 'running'">{{ item.status === 'done' ? '已处理' : item.reopened ? '重新打开' : '待处理' }}</span></div>
              <p class="mt-2 whitespace-pre-wrap break-words text-[13px] leading-5">{{ item.note }}</p>
              <p v-if="item.reply" class="mt-2 rounded-md bg-canvas px-2 py-1.5 text-xs leading-5 text-muted"><span class="text-faint">{{ item.status === 'done' ? '模型：' : '上次的处理：' }}</span>{{ item.reply }}</p>
              <p v-if="item.carried" class="mt-2 text-xs leading-5 text-amber">整页重做之前提的批注，新页面上还没有处理。</p>
              <div class="mt-2 flex gap-3 text-xs"><button class="text-accent hover:underline" @click="openItem(item)">{{ item.status === 'done' ? '不满意，重新打开' : '编辑' }}</button><button class="text-muted hover:text-danger hover:underline disabled:opacity-40" :disabled="saving" @click="removeItem(item.id)">删除</button></div>
            </li>
          </ol>
          <p v-else class="rounded-lg border border-dashed border-line p-4 text-xs leading-6 text-muted">还没有批注。在左边的截图上<strong class="font-medium text-ink">点一下元素</strong>，或<strong class="font-medium text-ink">拖动框选</strong>一块区域，写下要怎么改。</p>
          <div v-if="openCount" class="mt-3 rounded-lg bg-canvas p-3 text-xs leading-5 text-muted">写完后在项目会话里发送<code class="mx-1 select-all rounded bg-panel px-1 text-ink">{{ view?.task }}</code>，模型会按批注逐条调整并登记处理结果。</div>
        </aside>
      </div>

      <!-- 还没截图：说明三步怎么用；整页重做后留下来的批注也在这里列出 -->
      <div v-else class="mt-4 rounded-lg border border-dashed border-line p-4 text-xs leading-6 text-muted">
        <ol class="list-decimal space-y-1 pl-4">
          <li>填上这张页面的预览地址，点「截取页面」——工作室按设计稿宽度截一张整页图。预览没起来时它会自己启动。</li>
          <li>在截图上点选元素，或拖动框选一块区域，写下要怎么改（可以勾「对照设计稿」并排看）。</li>
          <li>在项目会话里发送<code class="mx-1 rounded bg-canvas px-1 text-ink">{{ view?.task ?? '@设计工作室:按批注调整' }}</code>，模型按批注逐条定点修改；改完回到这里重新截取查看效果。</li>
        </ol>
        <p v-if="items.length" class="mt-3 text-amber">这个项目里还留着 {{ items.length }} 条批注（{{ openCount }} 条待处理）：重新截取页面后会显示在截图上。</p>
      </div>
    </template>
  </section>
</template>
