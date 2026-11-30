/**
 * 状态样式表：MasterGo 的读取接口一次只返回选中的那一个节点，但一张稿面里往往已经同时摆着同一个组件的几种状态——
 * 页签一个选中其余未选中、同一个按钮实例用了不同的属性值、问答列表一行展开其余收起。
 * 这里把这些「同款不同态」的节点两两对照，只留下真正不同的样式字段，实现时按它写各个状态，不靠猜。
 * 同时列出「稿面只给了一种状态」的组件：其余状态没有设计依据，不能臆造配色。
 * 纯计算，输入是预读清单里已有的实例、规格表与结构信号，不发任何画布请求。
 */
import type { NodeSpec } from './spec.ts'
import type { DesignSignal } from './signals.ts'

/** 判定状态所需的清单字段。 */
export interface StateSource {
  blocks: readonly { nodeId?: string; components?: readonly { nodeId: string; name: string; props?: Record<string, string | number | boolean> }[]; spec?: readonly NodeSpec[] }[]
  signals?: readonly DesignSignal[]
}

/** 一种状态：标签、出现它的节点，以及实例属性（来自属性对照时）。 */
export interface StateVariant { label: string; nodeIds: string[] }
/** 一项差异：哪个部位的哪个字段，在各状态下分别是什么；某状态没有这个部位或字段时为「—」。 */
export interface StateDifference { target: string; field: string; values: Record<string, string> }
/** 一个组件（或一组同款项）的状态对照。 */
export interface StateTable {
  /** props = 同名实例的属性值不同；selection = 一组同款项里只有一项被选中；accordion = 一行展开其余收起。 */
  source: 'props' | 'selection' | 'accordion'
  name: string
  /** 承载这组状态的节点：选择组 / 问答列表的容器；属性对照时没有。 */
  nodeId?: string
  /** 区分状态的属性及其出现过的取值。 */
  axes: Record<string, string[]>
  variants: StateVariant[]
  differences: StateDifference[]
}
/** 只出现了一种状态的组件：名字、带状态含义的属性与它唯一的取值。 */
export interface SingleState { name: string; nodeIds: string[]; axis: string; value: string }
export interface StateSummary { tables: StateTable[]; single: SingleState[] }

/** 一张表最多列的差异项与一次最多返回的表数：超过说明稿面状态很多，细节看清单里的规格表。 */
export const MAX_STATE_DIFFERENCES = 14
export const MAX_STATE_TABLES = 24

/** 属性名带状态含义：状态、选中、禁用、悬停、激活、展开、加载等；布尔属性也算。 */
const stateAxis = /状态|狀態|state|status|选中|選中|selected|checked|禁用|disabled|悬停|懸停|hover|按下|pressed|激活|active|聚焦|focus|展开|展開|expanded|open|加载|加載|loading|错误|錯誤|error/i

/** 参与对照的样式字段及其显示名：只有外观，不含位置。 */
const styleFields: readonly (readonly [keyof NodeSpec, string])[] = [
  ['background', '底色'], ['gradient', '渐变'], ['color', '文字颜色'], ['border', '描边'], ['radius', '圆角'], ['shadow', '阴影'], ['opacity', '不透明度'],
  ['fontWeight', '字重'], ['fontSize', '字号'], ['width', '宽'], ['height', '高'], ['padding', '内边距'],
]

function show(value: unknown): string {
  if (value === undefined || value === null) return '—'
  if (Array.isArray(value)) return value.every(item => item === value[0]) ? String(value[0]) : value.join(' ')
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if ('stops' in record) return [record.direction, ...(record.stops as string[])].filter(Boolean).join(' → ')
    if ('width' in record) return record.width + 'px' + (record.color ? ' ' + record.color : '')
    return JSON.stringify(value)
  }
  return String(value)
}

/** 规格索引：按 ID 取节点，按父节点取子树（旧清单没有 parent 时退回「实例ID/内部ID」的前缀）。 */
class SpecIndex {
  private readonly byId = new Map<string, NodeSpec>()
  private readonly children = new Map<string, NodeSpec[]>()
  private readonly all: NodeSpec[] = []
  constructor(source: StateSource) {
    for (const block of source.blocks) for (const spec of block.spec ?? []) {
      if (this.byId.has(spec.id)) continue
      this.byId.set(spec.id, spec); this.all.push(spec)
      if (spec.parent) this.children.set(spec.parent, [...(this.children.get(spec.parent) ?? []), spec])
    }
  }
  get(id: string): NodeSpec | undefined { return this.byId.get(id) }
  /** 子树里的节点（不含自身），先序。 */
  descendants(id: string): NodeSpec[] {
    const linked: NodeSpec[] = []
    const visit = (parent: string) => { for (const child of this.children.get(parent) ?? []) { linked.push(child); visit(child.id) } }
    visit(id)
    return linked.length ? linked : this.all.filter(spec => spec.id.startsWith(id + '/'))
  }
  /**
   * 一个节点的外观签名：「部位|字段」→ 取值。部位是「自身」或子节点名；同名子节点第二个起带序号，
   * 这样两个状态里各自的「文字」「图标」能对上，而不依赖节点 ID（不同变体的内部节点 ID 不同）。
   */
  signature(id: string): Map<string, string> {
    const result = new Map<string, string>()
    const add = (target: string, spec: NodeSpec) => { for (const [field, label] of styleFields) if (spec[field] !== undefined) result.set(target + '|' + label, show(spec[field])) }
    const own = this.get(id)
    if (own) add('自身', own)
    const counts = new Map<string, number>()
    for (const child of this.descendants(id).slice(0, 40)) {
      const base = child.text !== undefined ? '文字' : child.tag === 'img' ? '图标' : child.name ?? child.tag
      const count = (counts.get(base) ?? 0) + 1
      counts.set(base, count)
      const target = count === 1 ? base : base + '#' + count
      result.set(target + '|有无', '有')
      add(target, child)
    }
    return result
  }
}

/** 各状态签名里取值不一致的项；全都一样的不列。 */
function differencesOf(signatures: readonly (readonly [string, Map<string, string>])[]): StateDifference[] {
  const keys = new Set<string>()
  for (const [, signature] of signatures) for (const key of signature.keys()) keys.add(key)
  const result: StateDifference[] = []
  for (const key of keys) {
    const values = Object.fromEntries(signatures.map(([label, signature]) => [label, signature.get(key) ?? '—']))
    if (new Set(Object.values(values)).size < 2) continue
    const [target, field] = key.split('|') as [string, string]
    // 宽高随文字长短变化，只有自身是定宽定高且不同才值得列；子节点的尺寸差异多半是文案不同。
    if ((field === '宽' || field === '高') && target !== '自身') continue
    result.push({ target, field, values })
  }
  // 「有无」排在该部位的其它字段前，底色与文字颜色优先。
  const order = ['有无', '底色', '渐变', '文字颜色', '描边', '字重', '阴影', '不透明度', '圆角', '字号', '内边距', '宽', '高']
  return result.sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field)).slice(0, MAX_STATE_DIFFERENCES)
}

/**
 * 汇总稿面里已经给出的状态。
 * @returns tables 是有样式差异的状态对照；single 是只出现一种状态的组件（其余状态没有设计依据）。
 */
export function collectStates(source: StateSource): StateSummary {
  const index = new SpecIndex(source)
  const tables: StateTable[] = [], single: SingleState[] = []
  // 一、同名实例的属性值不同：按不同的属性分组，每组取一个代表节点比外观。
  const groups = new Map<string, { nodeId: string; props: Record<string, string | number | boolean> }[]>()
  const seen = new Set<string>()
  for (const block of source.blocks) for (const instance of block.components ?? []) {
    if (seen.has(instance.nodeId)) continue
    seen.add(instance.nodeId)
    groups.set(instance.name, [...(groups.get(instance.name) ?? []), { nodeId: instance.nodeId, props: instance.props ?? {} }])
  }
  for (const [name, instances] of groups) {
    const keys = [...new Set(instances.flatMap(instance => Object.keys(instance.props)))]
    const varying = keys.filter(key => new Set(instances.map(instance => String(instance.props[key] ?? ''))).size > 1)
    if (!varying.length) {
      // 只有一种取值：带状态含义的属性才值得提醒「其余状态稿面没有给」。
      for (const key of keys) {
        const value = instances[0]!.props[key]
        if (typeof value === 'boolean' || stateAxis.test(key)) single.push({ name, nodeIds: instances.map(instance => instance.nodeId).slice(0, 8), axis: key, value: String(value) })
      }
      continue
    }
    const variants = new Map<string, string[]>()
    for (const instance of instances) {
      const label = varying.map(key => (varying.length > 1 ? key + '=' : '') + String(instance.props[key] ?? '未设置')).join('，')
      variants.set(label, [...(variants.get(label) ?? []), instance.nodeId])
    }
    if (variants.size < 2 || variants.size > 12) continue
    const differences = differencesOf([...variants].map(([label, ids]) => [label, index.signature(ids[0]!)] as const))
    if (!differences.length) continue
    tables.push({ source: 'props', name, axes: Object.fromEntries(varying.map(key => [key, [...new Set(instances.map(instance => String(instance.props[key] ?? '未设置')))]])), variants: [...variants].map(([label, nodeIds]) => ({ label, nodeIds })), differences })
  }
  // 二、结构上认出的状态：互斥选择组（一项选中）、问答列表（一行展开）。
  for (const signal of source.signals ?? []) {
    const members = signal.members ?? []
    if (signal.kind === 'selection-list' && typeof signal.facts?.selected === 'string') {
      const selected = signal.facts.selected, others = members.filter(id => id !== selected)
      if (!others.length) continue
      const differences = differencesOf([['选中', index.signature(selected)], ['未选中', index.signature(others[0]!)]])
      if (differences.length) tables.push({ source: 'selection', name: signal.name, nodeId: signal.nodeId, axes: { 选中: ['选中', '未选中'] }, variants: [{ label: '选中', nodeIds: [selected] }, { label: '未选中', nodeIds: others }], differences })
    }
    if (signal.kind === 'accordion' && typeof signal.facts?.expanded === 'string' && signal.facts.expanded) {
      const expanded = signal.facts.expanded, others = members.filter(id => id !== expanded)
      if (!others.length) continue
      const differences = differencesOf([['展开', index.signature(expanded)], ['收起', index.signature(others[0]!)]])
      // 展开与收起最主要的差别是图标换了一张：规格表不记图片地址，从信号的事实里补上。
      if (signal.facts.expandedIcon && signal.facts.collapsedIcon) differences.unshift({ target: '图标', field: '素材', values: { 展开: String(signal.facts.expandedIcon), 收起: String(signal.facts.collapsedIcon) } })
      if (differences.length) tables.push({ source: 'accordion', name: signal.name, nodeId: signal.nodeId, axes: { 展开: ['展开', '收起'] }, variants: [{ label: '展开', nodeIds: [expanded] }, { label: '收起', nodeIds: others }], differences: differences.slice(0, MAX_STATE_DIFFERENCES) })
    }
  }
  return { tables: tables.slice(0, MAX_STATE_TABLES), single: single.slice(0, 40) }
}

/** 一张状态表的一行文字，给提示词与实现清单用。 */
export function stateTableText(table: StateTable): string {
  const labels = table.variants.map(variant => variant.label)
  const head = '「' + table.name + '」' + (table.nodeId ? '（' + table.nodeId + '）' : '') + '：' + table.variants.map(variant => variant.label + '（' + variant.nodeIds.slice(0, 3).join('、') + (variant.nodeIds.length > 3 ? ' 等 ' + variant.nodeIds.length + ' 处' : '') + '）').join(' ｜ ')
  const body = table.differences.map(item => item.target + item.field + ' ' + labels.map(label => label + ' ' + (item.values[label] ?? '—')).join(' / ')).join('；')
  return head + ' —— ' + body
}

/** 实现清单里的「状态样式表」段落正文；没有可列的内容时返回空串。 */
export function stateSection(summary: StateSummary): string {
  if (!summary.tables.length && !summary.single.length) return ''
  const lines: string[] = []
  if (summary.tables.length) {
    lines.push('稿面里已经给出的状态（同款节点之间真正不同的样式，实现时按它写各状态）：', '')
    for (const table of summary.tables) lines.push('- ' + stateTableText(table))
  }
  if (summary.single.length) {
    lines.push('', '稿面只给了一种状态的组件（其余状态没有设计依据，不臆造配色；需要时请补充对应状态的画板或组件变体链接）：', '')
    for (const item of summary.single) lines.push('- 「' + item.name + '」只有 ' + item.axis + '=' + item.value + '（' + item.nodeIds.slice(0, 3).join('、') + '）')
  }
  return lines.join('\n')
}
