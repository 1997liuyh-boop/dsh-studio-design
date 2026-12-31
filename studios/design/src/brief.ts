/**
 * 还原方案：动手之前给用户确认一次的三件事——
 *   一、布局怎么排（来自布局方案）；
 *   二、哪些部分用切图（节点整图、导出的位图与图形，以及还缺的）；
 *   三、框架与样式怎么写、用什么单位。
 * 以前这些分散在几十千字节的清单与规则里，模型一开工就被塞满，用户也没有机会在写代码之前说「不对」。
 * 这里把它们压成一页，由模型原样转给用户，用户点头后才进入还原。
 * 纯计算，不依赖浏览器；文件由调用方写。
 */
import type { Manifest } from './reader.ts'
import type { Stack } from './skeletonStack.ts'
import { describeSelfCheck } from './skeletonCheck.ts'
import type { Project } from './types.ts'

export const SLICES_PATH = 'docs/design/slices.md'

export interface SliceRow {
  nodeId: string
  name: string
  /** whole = 工作室按节点导出的整图；bitmap = 位图；vector = 图形（SVG）。 */
  kind: 'whole' | 'bitmap' | 'vector' | 'background'
  file: string
  size: string
  /** 为什么用图：蒙版 / 合成效果、专用字体的标题、稿面本来就是图片等。 */
  why: string
}
/** 还原方案与切图清单里的一条外部切图：给人看的一句话。 */
export function externalSliceLine(slice: NonNullable<Manifest['externalSlices']>[number]): string {
  const name = '「' + (slice.alias ?? slice.name ?? slice.target) + '」' + (slice.nodeId !== slice.target || /^\d+:\d+$/.test(slice.nodeId) ? '（' + slice.nodeId + '）' : '')
  if (slice.status !== 'ok') return '- ' + name + ' 没用上：' + (slice.note ?? '切图没有取到')
  const files = slice.images.map(image => '`' + image.path + '`').join('、'), from = slice.images.map(image => image.source.length > 48 ? '…' + image.source.slice(-40) : image.source).join('、')
  const tail = (slice.applied === false ? '；页面骨架没有用上，实现时照这一条手写' : '') + (slice.note ? '。注意：' + slice.note : '')
  if (slice.mode === 'replace') return '- ' + name + ' 整个换成切图 ' + files + '（来源 ' + from + '），里面的图层不再画' + tail
  const layers = slice.layers?.length ? '；不再画垫在下面的图层：' + slice.layers.slice(0, 5).join('、') + (slice.layers.length > 5 ? ' 等 ' + slice.layers.length + ' 层' : '') : ''
  return '- ' + name + ' 的背景用' + (slice.images.length === 3 ? (slice.axis === 'x' ? '左、中、右' : '上、中、下') + '三段切图 ' + files + '（来源 ' + from + '）：' + (slice.axis === 'x' ? '左右' : '上下') + '两段固定，中间一段随内容拉伸' : '切图 ' + files + '（来源 ' + from + '），铺满容器') + '；容器里的内容照常排' + layers + tail
}

export interface SliceList {
  rows: SliceRow[]
  /** 应当用整图但没有导出成功的节点：需要用户补图，或换读取方式重读。 */
  pending: { nodeId: string; name: string; reason: string }[]
  /** 稿面用到、项目里没有的字体：用这些字体的标题要么补字体，要么用整图。 */
  fonts: string[]
  /** 用户指定的设计稿外切图：一条一句（用上的与没用上的都在）。 */
  external: string[]
}

/** 从预读清单整理切图清单：一个节点一行，整图优先（它里面的碎片素材不再单列）。 */
export function sliceList(manifest: Manifest): SliceList {
  const alias = (id: string, fallback: string) => manifest.aliases?.[id]?.alias ?? fallback
  const rows: SliceRow[] = [], pending: SliceList['pending'] = [], covered = new Set<string>()
  // 外部切图当背景的：各张图单列一行；被它代替的垫底图层的素材不再列。
  const replacedLayers = new Set((manifest.externalSlices ?? []).filter(slice => slice.status === 'ok').flatMap(slice => slice.dropped ?? []))
  for (const slice of manifest.externalSlices ?? []) {
    if (slice.status !== 'ok' || slice.mode !== 'background') continue
    for (const image of slice.images) if (image.path) rows.push({ nodeId: slice.nodeId, name: alias(slice.nodeId, slice.name ?? slice.target), kind: 'background', file: image.path, size: slice.width && slice.height ? Math.round(slice.width) + '×' + Math.round(slice.height) : '', why: '用户指定的设计稿外切图，当容器的背景' })
  }
  for (const whole of manifest.wholeImages ?? []) {
    if (whole.status === 'ok' && whole.image) {
      rows.push({ nodeId: whole.nodeId, name: alias(whole.nodeId, whole.name ?? whole.nodeId), kind: 'whole', file: whole.image, size: whole.width && whole.height ? Math.round(whole.width) + '×' + Math.round(whole.height) : '', why: whole.external ? '用户指定的设计稿外切图，整个节点用它' : whole.reason === 'recommended' ? '蒙版或合成效果，CSS 还原不出来' : '专用字体的标题、图形与文字的组合' })
      for (const path of whole.covers ?? []) covered.add(path)
    } else if (whole.reason === 'recommended') pending.push({ nodeId: whole.nodeId, name: alias(whole.nodeId, whole.name ?? whole.nodeId), reason: whole.note ?? '整图没有导出成功' })
  }
  const seen = new Set<string>()
  for (const block of manifest.blocks) for (const asset of block.assets) {
    if (!asset.usedBy || covered.has(asset.path) || seen.has(asset.usedBy) || replacedLayers.has(asset.usedBy) || !['image', 'icon', 'shape'].includes(asset.kind)) continue
    seen.add(asset.usedBy)
    const file = (asset as { fullImage?: string }).fullImage ?? asset.path
    rows.push({ nodeId: asset.usedBy, name: alias(asset.usedBy, file.split('/').pop() ?? asset.usedBy), kind: asset.kind === 'image' ? 'bitmap' : 'vector', file, size: asset.width && asset.height ? Math.round(asset.width) + '×' + Math.round(asset.height) : '', why: asset.kind === 'image' ? '稿面里是图片' : '稿面里是图形' })
  }
  const fonts = [...new Set((manifest.anomalies ?? []).filter(anomaly => anomaly.kind === 'custom-font' && anomaly.nodeId === manifest.root.nodeId).map(anomaly => anomaly.name ?? '').filter(Boolean))]
  return { rows, pending, fonts, external: (manifest.externalSlices ?? []).map(externalSliceLine) }
}

/** 切图清单文件。 */
export function sliceMarkdown(list: SliceList): string {
  const label = { whole: '节点整图', bitmap: '位图', vector: '图形', background: '背景切图' } as const
  return [
    '# 切图清单', '',
    '还原时哪些节点直接用图。图片复制进项目的素材目录后引用；清单之外的内容用标签与样式实现，不要自己从截图里裁。', '',
    '| 节点 | 名称 | 类型 | 尺寸 | 文件 | 原因 |', '| --- | --- | --- | --- | --- | --- |',
    ...list.rows.map(row => '| ' + [row.nodeId, row.name.replace(/\|/g, '/'), label[row.kind], row.size, '`' + row.file + '`', row.why].join(' | ') + ' |'),
    ...(list.external.length ? ['', '## 设计稿外的切图', '', '需求里指定的对应关系：', '', ...list.external] : []),
    ...(list.pending.length ? ['', '## 还缺的图', '', ...list.pending.map(item => '- ' + item.name + '（' + item.nodeId + '）：' + item.reason)] : []),
    ...(list.fonts.length ? ['', '## 字体', '', '稿面用到、项目里没有的字体：' + list.fonts.join('、') + '。用这些字体的固定标题已按整图处理；会随数据变化的文字保留为文字，字体回落。'] : []),
    '',
  ].join('\n')
}

export interface RestoreBrief {
  layout: { plan?: string; preview?: string; skeleton?: string; outline: string[]; census?: { flex: number; stack: number; row: number; grid: number; overlay: number } }
  slices: { path?: string; whole: number; bitmap: number; vector: number; pending: SliceList['pending']; fonts: string[]; /** 用户指定的设计稿外切图：用上的条数、没用上的条数，以及各条的说明。 */ external?: { used: number; failed: number; lines: string[] } }
  conventions: { framework: string; components: string; styles: string; unit: string; unitProposed: boolean; rules?: string; /** 这次的技术栈（不使用组件库、或用户点名了技术栈时有）。 */ stack?: Stack; /** 还能换成哪些。 */ stackChoices?: string[] }
  /** 给用户看的一页说明：模型原样转述。 */
  markdown: string
}

/**
 * 组装还原方案。
 * @param input.unit 本次的单位；proposed 为真表示是工作室按设计稿宽度建议的，等用户确认。
 * @param input.rules 项目设计规则文件的路径（存在时）。
 * @param input.previous 这张稿上一次还原留在项目里的文件：方案里交代这次整页重做，旧文件备份后让位。
 * @param input.stack 这次的技术栈；不给时按项目依赖描述写法（用组件库还原、没点名技术栈时就是这样）。input.stackChoices 是可以换成的技术栈。
 */
export function restoreBrief(input: { manifest: Manifest; project: Pick<Project, 'framework' | 'dependencies'>; unit: { unit: string; factor?: number; designWidth?: number; proposed: boolean }; plain: boolean; rules?: string; stack?: Stack; stackChoices?: readonly Stack[]; previous?: { page?: string; parts: readonly string[]; shared?: readonly string[] } }): RestoreBrief {
  const { manifest } = input, plan = manifest.layoutPlan, list = sliceList(manifest)
  const count = (kind: SliceRow['kind']) => list.rows.filter(row => row.kind === kind).length
  const { stack } = input, kind = stack?.framework ?? 'vue'
  const tailwind = stack ? stack.styles === 'tailwind' : Object.keys(input.project.dependencies ?? {}).some(name => name === 'tailwindcss' || name.startsWith('@tailwindcss/') || name === '@nuxtjs/tailwindcss')
  const others = stack ? (input.stackChoices ?? []).filter(item => item.id !== stack.id).map(item => item.label) : []
  // 项目自己是什么框架就照它的叫法写；选的技术栈和项目对不上（Vue 项目里要一份 React 组件）时按技术栈写。
  const vueName = /^(?:Nuxt|Vue)$/.test(input.project.framework) || !stack ? input.project.framework : 'Vue', reactName = /^(?:React|Next\.js)$/.test(input.project.framework) ? input.project.framework : 'React'
  const narrow = !!input.unit.designWidth && input.unit.designWidth <= 800
  const blocks = (plan?.outline ?? []).filter(line => /^ {2}- 〔流式/.test(line)).length
  const conventions: RestoreBrief['conventions'] = {
    framework: kind === 'react' ? reactName + ' 函数组件（TSX）' : kind === 'html' ? '单页 HTML（一份独立的 .html 文件，不依赖框架与构建）' : kind === 'uniapp' ? 'uni-app 单文件组件（<script setup lang="ts">；容器用 view、文字用 text、图片用 image）' : vueName + ' 单文件组件（<script setup lang="ts">）',
    components: kind === 'html' ? '一份 HTML 文件，不拆组件' : '一个页面文件' + (blocks > 1 ? '，按布局方案的 ' + blocks + ' 个一级区块各拆一个组件' : '') + '；组件放进项目现有的组件目录',
    styles: (tailwind ? kind === 'html' ? '样式写 Tailwind 类（页面里用 Play CDN 即时生成，只适合开发与预览，上线前换成构建出来的样式表）' : '样式写 Tailwind 类（任意值里直接写本次的单位）' : kind === 'react' ? '样式写在页面同名的 .module.css 里（CSS Modules）' : kind === 'html' ? '样式写在页面的 <style> 里' : '样式写在 <style scoped> 里') + '，不写行内 style；排布用 flex / grid / 文档流，只有装饰图层、悬浮件与真正重叠的元素才定位；文字不写宽高，随内容的容器不写高度' + (input.plain ? '' : '；有对应 Reborn 组件的控件用组件'),
    unit: kind === 'html' ? 'px（单页 HTML 不经过构建，按稿面像素原样写' + (narrow ? '；视口宽度定成设计稿的 ' + input.unit.designWidth + 'px，手机上整页等比缩放' : '，不做整页缩放') + '）' : input.unit.unit === 'rpx' ? 'rpx（移动端稿，随屏幕宽度等比缩放' + (input.unit.designWidth ? '；设计稿宽 ' + input.unit.designWidth + 'px' + (input.unit.factor && input.unit.factor !== 1 ? '，稿面 1px = ' + input.unit.factor + 'rpx' : '') : '') + '）' : 'px（按稿面像素原样写，不做整页缩放）',
    unitProposed: input.unit.proposed && kind !== 'html',
    ...(stack ? { stack, ...(others.length ? { stackChoices: others } : {}) } : {}),
    ...(input.rules ? { rules: input.rules } : {}),
  }
  const lines: string[] = ['## 还原方案（请确认）', '', '### 一、布局']
  const visual = manifest.visualPlan
  if (visual) {
    lines.push('', '首图识别出 ' + visual.bands + ' 个横向区域，与节点边界吻合 ' + visual.matched + ' 处。主色 ' + visual.palette.slice(0, 5).join('、') + '。')
    lines.push('白模 `' + visual.white + '`，基本样式稿 `' + visual.style + '`，Tailwind 框架 `' + visual.framework + '`，交叉核对 `' + visual.report + '`。')
    lines.push(...visual.decisions.slice(0, 4).map(decision => '- ' + decision))
    if (manifest.root.screenshot?.scale !== 1) lines.push('首图为缩略图，仅供检查结构与趋势。像素验收需要重新获取原尺寸截图。')
  }
  if (plan?.outline?.length) {
    lines.push('', ...plan.outline.map(line => line.replace(/^ {2}/, '')), '', '完整方案 `' + plan.path + '`，线框预览 `' + plan.preview + '`' + (plan.skeleton ? '，页面骨架 `' + plan.skeleton + '`' : '') + '。')
    if (plan.selfCheck) lines.push(...describeSelfCheck(plan.selfCheck).map(line => line + '。'))
    if (plan.skeletonCensus) lines.push('骨架里共 ' + plan.skeletonCensus.elements + ' 个元素，其中 ' + plan.skeletonCensus.absolute + ' 个定位（装饰图层、悬浮件、叠放的图形），' + plan.skeletonCensus.fixedHeight + ' 个非图片元素写了高度。')
  } else lines.push('', '这次没有读到整份设计数据（需要在设计工作室设置里填 MasterGo 个人访问令牌），所以没有布局方案与页面骨架：排布由实现时按规格表自行判断，默认用文档流。')
  lines.push('', '### 二、切图', '', '直接用图的节点共 ' + new Set(list.rows.map(row => row.nodeId)).size + ' 个：节点整图 ' + count('whole') + '、位图 ' + count('bitmap') + '、图形 ' + count('vector') + (count('background') ? '、背景切图 ' + count('background') + ' 张' : '') + (manifest.slices?.path ? '，清单在 `' + manifest.slices.path + '`。' : '。'))
  if (list.pending.length) lines.push('还缺 ' + list.pending.length + ' 张：' + list.pending.slice(0, 6).map(item => item.name + '（' + item.nodeId + '）').join('、') + (list.pending.length > 6 ? ' 等' : '') + '——需要补图，或说明用 CSS 近似。')
  if (list.fonts.length) lines.push('稿面字体 ' + list.fonts.join('、') + ' 项目里没有：固定标题按整图处理，其余文字字体回落。')
  if (plan?.skeleton && input.plain) lines.push('确认后工作室会把用到的切图复制进项目的静态资源目录（' + ('@dcloudio/uni-app' in input.project.dependencies ? 'static' : 'public') + '/design/' + manifest.root.nodeId.replace(/[^A-Za-z0-9]+/g, '-') + '/），并把骨架里的图片地址改好。')
  const external = manifest.externalSlices ?? []
  if (external.length) lines.push('', '设计稿外的切图（按需求里写的对应关系）：', ...list.external, '对应错了直接说，或把那一行改了重发。')
  lines.push('', (external.length ? '还有别的' : '设计稿之外另有') + '切图（摆在画板外面的，或单独发的文件）时，一行一条告诉我它对应稿面的哪个节点：', '- `切图 <稿面节点名或节点 ID>：<来源>`——整个节点换成这张图；', '- `切图 <稿面节点> 背景：<来源>`——只当背景，里面的内容照常排；上、中、下三段的背景依次写三个来源（中间一段会随内容拉伸）。', '来源写切图图层的 MasterGo 链接、同一页里的节点 ID，或项目里的图片路径。')
  lines.push('', '### 三、框架与写法', '', ...(stack ? ['- 技术栈：' + stack.label + (others.length ? '——可以改成 ' + others.join('、') + '（回复里说一声，如「技术栈用 ' + others[0] + '」）' : '')] : []), '- 框架：' + conventions.framework, '- 组件：' + conventions.components, '- 样式：' + conventions.styles, '- 单位：' + conventions.unit + (conventions.unitProposed ? '——这是按设计稿宽度给的建议，请确认或改成 ' + (input.unit.unit === 'rpx' ? 'px' : 'rpx') : ''))
  if (stack && stack.styles === 'css' && kind !== 'html') lines.push('- 类名：骨架里的类名是按元素种类起的（box 容器、text 文字、pic 图片加序号），拆组件时可以换成有意义的名字')
  if (kind === 'uniapp') lines.push('- 小程序：样式表里的本地背景图只有 40KB 以内的会被 uni-app 转成 base64，更大的背景切图在小程序端显示不出来，要放到服务器上改用网络地址（只发 H5 不受影响）')
  if (conventions.rules) lines.push('- 项目规则：遵守 `' + conventions.rules + '`')
  if (input.previous?.page) {
    const { page, parts, shared = [] } = input.previous
    lines.push('', '### 四、已有页面', '', '这张稿以前还原过：页面 `' + page + '`' + (parts.length ? '，另有 ' + parts.length + ' 个从它拆出去的文件（' + parts.slice(0, 3).map(file => '`' + file + '`').join('、') + (parts.length > 3 ? ' 等' : '') + '）' : '') + '。',
      '这次按**整页重做**处理：确认后，工作室把这' + (parts.length ? ' ' + (parts.length + 1) + ' 个' : '份') + '旧文件备份到 `docs/design/backup/` 下（按时间建目录，原样保留）' + (parts.length ? '，拆出去的那些从原处移走' : '') + '，再把新的页面骨架写成 `' + page + '`。不在旧页面上修补——新旧两套写法混在一起，就会出现文字压在已经带字的切图上、旧的定位图层和新的排布互相重叠。旧页面里手写的业务逻辑（接口、状态、跳转）需要的话从备份里搬。',
      ...(shared.length ? ['有 ' + shared.length + ' 个带这张稿节点标记的文件还被别的文件引用着（' + shared.slice(0, 3).map(file => '`' + file + '`').join('、') + (shared.length > 3 ? ' 等' : '') + '）：不动它们。'] : []),
      '想保留旧页面、只在它上面修改，回复「保留旧页面」。')
  }
  lines.push('', '以上没有问题请回复「确认」；要调整哪一项直接说（例如「单位用 px」「奖品区不要拆组件」「标题用文字不用整图」' + (others.length ? '「技术栈用 ' + others[0] + '」' : '') + '）。')
  return {
    layout: { ...(plan ? { plan: plan.path, preview: plan.preview, skeleton: plan.skeleton, census: plan.census } : {}), outline: plan?.outline ?? [] },
    slices: { ...(manifest.slices?.path ? { path: manifest.slices.path } : {}), whole: count('whole'), bitmap: count('bitmap'), vector: count('vector'), pending: list.pending, fonts: list.fonts, ...(external.length ? { external: { used: external.filter(slice => slice.status === 'ok').length, failed: external.filter(slice => slice.status !== 'ok').length, lines: list.external } } : {}) },
    conventions, markdown: lines.join('\n'),
  }
}
