<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { MAX_NOTE } from './annotationModel.ts'

/** 批注输入框的参数。 */
interface Props {
  /** 批注对着什么：节点的名字，或「页面上的一块区域」 */
  target: string
  /** 已有批注的序号；新批注不传 */
  index?: number
  /** 正在保存，按钮不可点 */
  busy?: boolean
  /** 这条批注模型已经处理过：保存即重新打开 */
  done?: boolean
}
const props = withDefaults(defineProps<Props>(), { index: undefined, busy: false, done: false })
/** 批注文字，双向绑定 */
const note = defineModel<string>({ required: true })
const emit = defineEmits<{
  /** 保存这条批注 */
  save: []
  /** 放弃这次编辑 */
  cancel: []
  /** 删除已有的批注 */
  remove: []
}>()
const input = ref<HTMLTextAreaElement | null>(null)

/** Ctrl / ⌘ + Enter 保存，Esc 取消。 */
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); emit('cancel') }
  else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && note.value.trim() && !props.busy) { event.preventDefault(); emit('save') }
}
onMounted(() => { void nextTick(() => input.value?.focus({ preventScroll: true })) })
</script>

<template>
  <form class="note-editor" @submit.prevent="emit('save')" @pointerdown.stop @keydown="onKey">
    <p class="flex items-center gap-2 text-xs text-muted"><span v-if="index !== undefined" class="note-pin" data-static="true">{{ index }}</span><span class="min-w-0 flex-1 truncate" :title="target">{{ target }}</span></p>
    <textarea ref="input" v-model="note" :maxlength="MAX_NOTE" rows="3" class="field mt-2 resize-y" :disabled="busy" aria-label="批注内容" placeholder="这里要怎么改？例如：间距再大一点、文字换成 #333、图片和左边对齐"></textarea>
    <div class="mt-2 flex items-center gap-2">
      <button type="submit" class="rounded-lg bg-accent px-3 py-1.5 text-xs text-white hover:brightness-110 disabled:opacity-40" :disabled="busy || !note.trim()">{{ done ? '保存并重新打开' : index === undefined ? '添加批注' : '保存' }}</button>
      <button type="button" class="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-canvas" :disabled="busy" @click="emit('cancel')">取消</button>
      <span class="flex-1 text-right text-[11px] text-faint">Ctrl + Enter 保存</span>
      <button v-if="index !== undefined" type="button" class="text-xs text-danger hover:underline disabled:opacity-40" :disabled="busy" @click="emit('remove')">删除</button>
    </div>
  </form>
</template>
