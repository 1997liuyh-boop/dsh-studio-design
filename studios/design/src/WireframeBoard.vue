<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import type { Wireframe } from './wireframe.ts'

const props = defineProps<{ sheet: Wireframe; sessionId: string; busy: boolean }>()
const emit = defineEmits<{ decide: [approve: boolean, feedback: string] }>()
const preview = ref<HTMLIFrameElement>()
const feedback = ref(''), selected = ref(0), copyState = ref('')
const nodes = ref<string[]>([]), geometry = ref(''), css = ref(''), parentLayout = ref('')
const scale = ref(1), height = ref(1)
const frameStyle = computed(() => ({ width: props.sheet.width + 'px', height: height.value + 'px', transform: 'scale(' + scale.value + ')' }))
const message = computed(() => [
  '请调整「' + props.sheet.title + '」的' + nodes.value[selected.value] + '。',
  '白膜近似位置（设计稿像素） ' + geometry.value,
  '布局 CSS\n' + css.value, parentLayout.value, '布局评估 · ' + props.sheet.review,
  '坐标仅供定位。保留内容自适应，优先调整父容器的排布和间距。',
  feedback.value.trim() && '调整要求 · ' + feedback.value.trim(),
].filter(Boolean).join('\n'))
let elements: HTMLElement[] = []
let resize: ResizeObserver | undefined

function inspect(index: number) {
  const node = elements[index]
  if (!node) return
  elements[selected.value]?.removeAttribute('data-current')
  selected.value = index
  node.setAttribute('data-current', '')
  const rect = node.getBoundingClientRect()
  geometry.value = 'x=' + Math.round(rect.x) + '  y=' + Math.round(rect.y) + '  ' + Math.round(rect.width) + ' × ' + Math.round(rect.height)
  css.value = node.style.cssText.split('; ').join(';\n') || 'display: ' + getComputedStyle(node).display + ';'
  parentLayout.value = node.parentElement?.style.cssText ? '父容器 · ' + node.parentElement.style.cssText : ''
  copyState.value = ''
}
function loaded() {
  const frame = preview.value!, doc = frame.contentDocument!
  elements = Array.from(doc.querySelectorAll<HTMLElement>('[data-label]'))
  nodes.value = elements.map(node => node.dataset.label + (node.dataset.design ? ' · ' + node.dataset.design : ''))
  doc.addEventListener('click', event => {
    const target = (event.target as Element).closest<HTMLElement>('[data-label]')
    if (target) inspect(elements.indexOf(target))
  })
  const fit = () => {
    scale.value = frame.parentElement!.clientWidth / props.sheet.width
    height.value = Math.max(doc.body.scrollHeight, doc.body.offsetHeight, 1)
    inspect(selected.value)
  }
  resize?.disconnect()
  resize = new ResizeObserver(fit)
  resize.observe(frame.parentElement!)
  fit()
}
onUnmounted(() => resize?.disconnect())

async function copy() {
  try { await navigator.clipboard.writeText(message.value); copyState.value = '已复制' }
  catch { copyState.value = '请选中下方消息复制' }
}
</script>

<template>
  <section aria-label="设计白膜" class="wire-board rounded-xl border border-line bg-panel p-4">
    <header class="flex flex-wrap items-center gap-2">
      <h2 class="text-lg font-medium">设计白膜</h2>
      <span class="text-muted">{{ sheet.title }}</span>
      <span class="ml-auto text-accent">{{ { pending: '待审批', approved: '已通过', rejected: '已退回' }[sheet.status] }}</span>
    </header>
    <p class="mt-2">{{ sheet.review }}</p>
    <details v-if="sheet.risks.length" class="mt-2 text-muted">
      <summary class="cursor-pointer">布局检查 · {{ sheet.risks.length }} 项</summary>
      <p v-for="risk in sheet.risks" :key="risk">{{ risk }}</p>
    </details>
    <div class="wire-layout">
      <div class="wire-compare">
        <figure>
          <figcaption>{{ sheet.references[0]?.label === '整页设计稿' ? '设计稿' : '区块参考' }}</figcaption>
          <img v-for="(image, index) in sheet.references" :key="index" :alt="image.label"
            :src="'/studio-projects/design/annot/image?kind=wireframe&sessionId=' + encodeURIComponent(sessionId) + '&id=' + sheet.id + '&index=' + index" class="w-full">
          <p v-if="!sheet.references.length" class="p-3 text-muted">未取得参考图。当前仅展示预读结构。</p>
        </figure>
        <figure>
          <figcaption>白膜 · 点击元素查看</figcaption>
          <div class="wire-canvas" :style="{ height: Math.ceil(height * scale) + 'px' }">
            <iframe ref="preview" title="布局白膜" sandbox="allow-same-origin" :srcdoc="sheet.html" :style="frameStyle" @load="loaded" />
          </div>
        </figure>
      </div>
      <aside class="space-y-3">
        <label class="block text-muted">所选元素
          <select class="wire-input" :value="selected" @change="inspect(Number(($event.target as HTMLSelectElement).value))">
            <option v-for="(label, index) in nodes" :key="index" :value="index">{{ label }}</option>
          </select>
        </label>
        <p class="font-mono text-xs">{{ geometry }} px</p>
        <div class="wire-decls"><pre>{{ css }}</pre><p v-if="parentLayout" class="mt-2 text-muted">{{ parentLayout }}</p></div>
        <textarea v-model="feedback" class="wire-input" aria-label="调整说明" placeholder="补充调整说明，复制或退回时一同带上" rows="2" maxlength="2000" />
        <button class="wire-button w-full" :disabled="!nodes.length" @click="copy">复制调整消息</button>
        <p v-if="copyState" role="status" class="text-accent">{{ copyState }}</p>
        <textarea v-if="copyState && copyState !== '已复制'" readonly class="wire-input" :value="message" @focus="($event.target as HTMLTextAreaElement).select()" />
        <div v-if="sheet.status === 'pending'" class="flex flex-wrap gap-2">
          <button class="wire-button flex-1" :disabled="busy" @click="emit('decide', false, feedback)">退回重评</button>
          <button class="wire-button wire-approve flex-1" :disabled="busy || !nodes.length" @click="emit('decide', true, feedback)">通过并继续</button>
        </div>
        <p v-else class="text-muted">{{ sheet.feedback }} 若会话已暂停，请在原会话发送「继续」。</p>
      </aside>
    </div>
  </section>
</template>
