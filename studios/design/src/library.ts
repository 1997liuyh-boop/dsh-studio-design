/**
 * 组件库模式：项目用 Reborn 组件库实现，还是不使用组件库（语义化原生标签 + Tailwind，复用项目已有组件）。
 * 纯数据与判断逻辑，提示词查看页也会打包它，不能引入 node 模块。
 */
import type { DesignSignal, SignalKind } from './signals.ts'

/** reborn = 用 Reborn 组件库；none = 不使用组件库。 */
export type ComponentLibrary = 'reborn' | 'none'

/** 模式的来源：工具参数、需求原文、项目设置，或都没有说明时的默认值。 */
export type LibrarySource = 'argument' | 'request' | 'project' | 'default'

export interface LibraryChoice { library: ComponentLibrary; source: LibrarySource }

/** 需求里明确说不用组件库的写法：「不使用组件库」「不用 Reborn」「无组件库」「纯原生实现」「原生标签实现」等。 */
const withoutLibrary = [
  /(?:不|别|勿|无需|不需要)(?:要|再)?(?:使用|采用|引入|接入|依赖|用)\s*(?:任何\s*|第三方\s*)?(?:Reborn(?:\s*UI)?\s*)?(?:的\s*)?(?:组件库|組件庫|UI\s*库|UI\s*組件|Reborn(?:\s*UI)?(?:\s*组件)?(?!\s*的\s*[A-Za-z]))/i,
  /(?:无|無|没有|零)\s*组件库/,
  /(?:纯|純)\s*(?:原生|手写|手寫)/,
  /原生\s*(?:标签|標籤|HTML|元素)\s*(?:\+\s*\w+\s*)?(?:实现|實現|还原|還原|开发)/i,
  /without\s+(?:a\s+|any\s+)?(?:component|ui)\s+librar/i,
  /no\s+(?:component|ui)\s+librar/i,
]
/** 需求里明确要用组件库的写法；项目设置为不使用时，可以用它在单次任务里改回来。 */
const withLibrary = [
  // 前面是否定词（不要用、不能用、别用）时不算；「不要用 Reborn 的 Button 仿造」这种针对某个组件的话也不算。
  /(?<![不别勿使]|不要|不能|不得|不再|不必|无需)(?:使用|采用|改用|用回|用)\s*Reborn(?:\s*UI)?(?:\s*组件库|\s*组件)?(?!\s*的\s*[A-Za-z])/i,
  /(?<![不别勿无無]|不要|不能|不得|不再|不必|无需)(?:使用|采用|改用|用回)\s*组件库/,
]

/** 需求原文里对组件库的明确要求；没有提到时返回 undefined。否定写法优先（「不使用 Reborn」里也含「使用 Reborn」）。 */
export function requestedLibrary(request: string): ComponentLibrary | undefined {
  if (withoutLibrary.some(pattern => pattern.test(request))) return 'none'
  if (withLibrary.some(pattern => pattern.test(request))) return 'reborn'
  return undefined
}

/** 校验并归一工具参数 / 设置里的取值；空值返回 undefined。 */
export function libraryValue(value: unknown): ComponentLibrary | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value !== 'reborn' && value !== 'none') throw new Error('组件库取值只能是 reborn 或 none')
  return value
}

/** 按优先级决定本次任务的模式：工具参数 → 需求原文 → 项目设置 → 默认使用 Reborn。 */
export function resolveLibrary(options: { explicit?: unknown; request?: string; project?: ComponentLibrary | '' }): LibraryChoice {
  const explicit = libraryValue(options.explicit)
  if (explicit) return { library: explicit, source: 'argument' }
  const requested = requestedLibrary(options.request ?? '')
  if (requested) return { library: requested, source: 'request' }
  if (options.project) return { library: options.project, source: 'project' }
  return { library: 'reborn', source: 'default' }
}

/** 项目依赖里常见的组件库与交互基础库：不使用 Reborn 时提示模型沿用项目已有的做法，不另起一套。 */
const knownUiPackages: readonly (readonly [string, string])[] = [
  ['element-plus', 'Element Plus'], ['ant-design-vue', 'Ant Design Vue'], ['naive-ui', 'Naive UI'], ['vant', 'Vant'], ['@arco-design/web-vue', 'Arco Design'],
  ['tdesign-vue-next', 'TDesign'], ['vuetify', 'Vuetify'], ['primevue', 'PrimeVue'], ['@nuxt/ui', 'Nuxt UI'], ['radix-vue', 'Radix Vue'], ['reka-ui', 'Reka UI'],
  ['@headlessui/vue', 'Headless UI'], ['shadcn-vue', 'shadcn-vue'], ['swiper', 'Swiper'], ['embla-carousel-vue', 'Embla Carousel'], ['@vueuse/core', 'VueUse'], ['@floating-ui/vue', 'Floating UI'],
]

/** 项目 package.json 里已经依赖的组件库与交互基础库（显示名）。 */
export function projectUiPackages(dependencies: Readonly<Record<string, string>>): string[] {
  return knownUiPackages.filter(([name]) => Object.hasOwn(dependencies, name)).map(([name, label]) => label + '（' + name + '）')
}

/** 结构信号在不使用组件库时的原生写法：标签、状态属性与要点。 */
const plainRecipes: Record<SignalKind, string> = {
  'underline-field': '<input> 只留底边（border-0 border-b + 稿面颜色与线宽），聚焦态只改底边颜色；占位符文案与颜色按规格表，不另画一条线充当底边',
  'corner-badge': '宿主元素 relative，角标用 absolute 的 <span>（min-w、px、rounded-full、leading-none 按规格表），数量为 0 时不渲染；角标不是独立按钮',
  'selection-list': '整组一个 <nav> 或 <ul>，每项是 <button type="button"> 或 <a>，用一个响应式变量记当前项，当前项加 aria-current="true"；选中与未选中两态的底色、文字颜色按「状态样式表」取值，不逐项写死',
  accordion: '每行标题是 <button type="button" :aria-expanded>，内容区用 v-show 并以 aria-controls 关联（或直接用 <details> / <summary>）；展开收起图标按状态切换导出的两张原图，不旋转单张图标',
  'select-trigger': '触发器是 <button type="button" aria-haspopup="listbox" :aria-expanded>，选项层是 <ul role="listbox"> + <li role="option">，点击外部与 Esc 关闭，选中后回填触发器文字',
}
const plainLabels: Record<SignalKind, string> = { 'underline-field': '下划线输入', 'corner-badge': '角标', 'selection-list': '互斥选择组', accordion: '展开收起列表', 'select-trigger': '下拉触发器' }

/** 不使用组件库时，把预读识别出的结构信号翻译成原生实现提示（同一种结构的做法只写一次）。 */
export function plainStructureHints(signals: readonly DesignSignal[]): string[] {
  const groups = new Map<SignalKind, DesignSignal[]>()
  for (const signal of signals) groups.set(signal.kind, [...(groups.get(signal.kind) ?? []), signal])
  return [...groups].map(([kind, items]) => plainLabels[kind] + '（' + items.slice(0, 6).map(item => '「' + item.name + '」' + item.nodeId).join('、') + (items.length > 6 ? ' 等 ' + items.length + ' 处' : '') + '；依据：' + items[0]!.evidence + '）→ ' + plainRecipes[kind])
}
