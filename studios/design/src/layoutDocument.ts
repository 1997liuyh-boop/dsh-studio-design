/**
 * 布局方案：把设计树的布局（稿面的自动布局 + layoutPlan.ts 的几何推断）整理成两份给人看的产物，
 * 让「怎么排」在写代码之前就定下来，而不是写完才发现满页都是 left / top。
 *   1. 布局方案（Markdown）：逐个容器写明排布方式与关键数值，实现者照它搭结构；
 *   2. 线框预览（HTML）：按同一份方案用真实的文档流 / flex / grid 搭出来的线框页，每个节点一个定尺寸的盒子。
 *      浏览器打开就能看到方案排出来的样子；各盒子的位置与设计稿一致，说明这套布局是成立的。
 * 纯计算，不依赖浏览器与文件系统。
 */
import type { DesignTreeNode } from './designDsl.ts'
import { distorted, edgeAnchor, floatingInFlex, gridOfFlex, inferLayout, type EdgeFrame, type LayoutHint, type LayoutPile, type LayoutRow } from './layoutPlan.ts'

type Mode = 'flex' | 'stack' | 'row' | 'grid' | 'overlay' | 'leaf'
type Names = ReadonlyMap<string, string>
const round1 = (value: number) => Math.round(value * 10) / 10
const px = (value: number) => round1(value) + 'px'
const leafKinds = new Set(['text', 'image', 'shape', 'vector'])
export const textual = (node: DesignTreeNode): boolean => node.kind === 'text' || (node.children ?? []).some(textual)
const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 一个节点按哪种方式排它的子节点。没有推断结果的容器（只有一个子节点、或整组都是图形）按叠放处理。 */
export function planOf(node: DesignTreeNode): { mode: Mode; hint?: LayoutHint } {
  // 整组没有文字的图形组、缩放过的实例：整体是一幅图，不往里排版。
  if (leafKinds.has(node.kind) || !node.children?.length || distorted(node) || !textual(node)) return { mode: 'leaf' }
  if (node.flex) return { mode: 'flex' }
  const hint = inferLayout(node)
  return hint ? { mode: hint.mode, hint } : { mode: 'overlay' }
}

/**
 * 盒子信不过的节点。组件实例改过文字、隐藏过子项之后，设计数据里常常留着组件原来的盒子，没有按自动布局重新排过：
 * 子项排出了「随内容」的容器（真正的自动布局里不可能出现），或者比容器还宽、里面的内容却都在容器范围内。
 * 照这些旧盒子去推内边距、写宽度，页面就会多出一截高度、整列偏到一边。认出来之后只信自动布局的声明，让内容自己撑。
 *   · loose：子项对不上的容器——不按子项位置推内边距；
 *   · unsettled：伸出父容器的子项——它自己的主轴尺寸是旧的，同样不推内边距；
 *   · overwide / overtall：交叉轴比父容器大、内容却没超出——纵向容器里是宽度不可信（按撑满处理），横向容器里是高度不可信（不写高度）。
 */
const loose = new WeakSet<DesignTreeNode>(), unsettled = new WeakSet<DesignTreeNode>(), overwide = new WeakSet<DesignTreeNode>(), overtall = new WeakSet<DesignTreeNode>(), settled = new WeakSet<DesignTreeNode>()
const leaves = (node: DesignTreeNode): DesignTreeNode[] => node.children?.length ? node.children.flatMap(leaves) : [node]
export function settle(node: DesignTreeNode): void {
  if (settled.has(node)) return
  settled.add(node)
  const info = node.flex
  if (!info || !node.children?.length || node.rotate || node.approximate || info.flexWrap) return
  const column = info.flexDirection === 'column', flow = node.children.filter(child => !floatingInFlex(node.children ?? [], item => item.box, node.box).has(child))
  const start = (target: DesignTreeNode, main: boolean) => main === column ? target.box.y : target.box.x, size = (target: DesignTreeNode, main: boolean) => main === column ? target.box.height : target.box.width
  const end = (target: DesignTreeNode, main: boolean) => start(target, main) + size(target, main)
  // 主轴：容器随内容，子项却排到了它外面。
  if (info.mainSizing !== 'fixed' && flow.some(child => end(child, true) > end(node, true) + 1.5)) {
    loose.add(node)
    for (const child of flow) if (end(child, true) > end(node, true) + 1.5 && child.children?.length) unsettled.add(child)
  }
  // 交叉轴：子项比容器大，但它里面真正画出来的内容都在容器范围内。
  for (const child of flow) {
    if (!child.children?.length || size(child, false) <= size(node, false) + 1.5) continue
    if (leaves(child).every(leaf => start(leaf, false) >= start(node, false) - 4 && end(leaf, false) <= end(node, false) + 4)) (column ? overwide : overtall).add(child)
  }
}
/** 这个节点的盒子是没重新排过的旧数据：宽度不可信，按撑满父容器处理。要先对它的父容器调用过 settle。 */
export const boxOverwide = (node: DesignTreeNode) => overwide.has(node)
/** 同上，高度不可信：不写高度，随内容。 */
export const boxOvertall = (node: DesignTreeNode) => overtall.has(node)
/** 这个节点或它的子项盒子对不上自动布局：位置、尺寸都只能参考。 */
export const boxLoose = (node: DesignTreeNode) => loose.has(node) || unsettled.has(node) || overwide.has(node) || overtall.has(node)

export const flexOf = (node: DesignTreeNode) => {
  settle(node)
  const info = node.flex ?? {}, text = (key: string) => typeof info[key] === 'string' || typeof info[key] === 'number' ? String(info[key]) : undefined
  const direction = text('flexDirection') === 'column' ? 'column' : 'row'
  // 设计数据里常常不写交叉轴对齐：子项实际都居中（或都靠后）时按几何关系补上，否则照写出来会贴到起始边。
  let align = text('alignItems'), padding = text('padding')
  const children = node.children ?? []
  // 内边距比盒子还大（定宽 200 的按钮，左右内边距却各写着 143）：实例改小之后留下的组件原来的内边距，照写出来盒子会被撑大。
  // 只看稿面定了尺寸的那个方向——随内容的方向上，盒子才是旧的那个。这个方向的内边距不要，内容靠对齐方式摆。
  let staleInset = false
  if (padding && !node.rotate && !node.approximate) {
    const [top = 0, right = top, bottom = top, left = right] = padding.trim().split(/\s+/).filter(Boolean).map(part => parseFloat(part) || 0)
    const fixed = (main: boolean) => text(main ? 'mainSizing' : 'crossSizing') === 'fixed'
    const wide = left + right > node.box.width + 1.5 && fixed(direction === 'row'), high = top + bottom > node.box.height + 1.5 && fixed(direction === 'column')
    if (wide || high) {
      staleInset = true
      const kept = [high ? 0 : top, wide ? 0 : right, high ? 0 : bottom, wide ? 0 : left]
      padding = kept.some(value => value > 0) ? kept.map(px).join(' ') : undefined
    }
  }
  if (!align && children.length) {
    const start = (child: DesignTreeNode) => direction === 'column' ? child.box.x - node.box.x : child.box.y - node.box.y
    const size = (target: DesignTreeNode) => direction === 'column' ? target.box.width : target.box.height
    // 「没贴着起始边」要从内边距里面算：容器左右各留 16、子项撑满中间时，它到两边的距离当然相等，那是内边距，不是居中。
    const sides = (padding ?? '').trim().split(/\s+/).filter(Boolean).map(part => parseFloat(part) || 0)
    const inset = sides.length ? (direction === 'column' ? sides[3] ?? sides[1] ?? sides[0]! : sides[0]!) : 0
    if (children.some(child => start(child) - inset > 1.5)) {
      if (children.every(child => Math.abs(start(child) + size(child) / 2 - size(node) / 2) <= 1.5)) align = 'center'
      else if (children.every(child => Math.abs(start(child) + size(child) - size(node)) <= 1.5)) align = 'flex-end'
    }
  }
  // 同样，padding 没写、子项却没贴着容器的边：主轴两端的留白按几何关系补成内边距（容器高度随内容时，它只可能是内边距）。
  if (!padding && !staleInset && children.length && !text('justifyContent') && !loose.has(node) && !unsettled.has(node)) {
    const column = direction === 'column'
    const before = Math.min(...children.map(child => column ? child.box.y - node.box.y : child.box.x - node.box.x))
    // 横向定宽的容器，末尾空着的那段只是没排满，不是内边距——写成内边距，内容一长就被挤换行。（纵向定高的容器不写高度，底部留白仍要靠内边距撑出来。）
    const after = text('mainSizing') === 'fixed' && !column ? 0 : Math.min(...children.map(child => column ? node.box.y + node.box.height - child.box.y - child.box.height : node.box.x + node.box.width - child.box.x - child.box.width))
    if (before > 1.5 || after > 1.5) padding = column ? px(Math.max(0, before)) + ' 0px ' + px(Math.max(0, after)) + ' 0px' : '0px ' + px(Math.max(0, after)) + ' 0px ' + px(Math.max(0, before))
  }
  // 设计数据里 gap 写两个值时是「主轴间距 交叉轴间距」；CSS 的 gap 是「行距 列距」，横向排布时要对调。
  let gap = text('gap')
  const pair = gap?.trim().split(/\s+/)
  if (pair?.length === 2 && direction === 'row') gap = pair[1] + ' ' + pair[0]
  // 声明的间距在定宽（定高）的容器里根本排不下，子项实际却等距排在容器里面：以实际间距为准。
  // 组件实例改过尺寸后，设计数据里常留着组件原来的 gap（两栏各占一半、gap 却写着 48）；照写出来不是换行就是把子项挤窄。
  // 只在子项都不是文字时才改：文字盒子的宽度随字体变，拿它推不出可靠的间距。
  if (gap && text('mainSizing') === 'fixed' && !node.rotate && !node.approximate) {
    const column = direction === 'column', floating = floatingInFlex(children, child => child.box, node.box)
    const start = (target: DesignTreeNode) => column ? target.box.y : target.box.x, size = (target: DesignTreeNode) => column ? target.box.height : target.box.width
    const flow = children.filter(child => !floating.has(child)).sort((a, b) => start(a) - start(b))
    // 这里的 gap 已经是 CSS 的写法（「行距 列距」）：主轴间距在纵向排布里是第一个值，横向是最后一个。
    const parts = gap.trim().split(/\s+/), mainIndex = parts.length === 2 && !column ? 1 : 0, declared = parseFloat(parts[mainIndex] ?? '')
    if (flow.length >= 2 && declared > 0 && flow.every(child => child.kind !== 'text')) {
      const sides = (padding ?? '').trim().split(/\s+/).filter(Boolean).map(part => parseFloat(part) || 0)
      const [top = 0, right = top, bottom = top, left = right] = sides
      const room = size(node) - (column ? top + bottom : left + right), sum = flow.reduce((total, child) => total + size(child), 0)
      const actual = flow.slice(1).map((child, order) => start(child) - start(flow[order]!) - size(flow[order]!))
      const even = actual.every(value => Math.abs(value - actual[0]!) <= 1.5) && actual[0]! >= -1.5
      const inside = start(flow[0]!) >= start(node) - 1.5 && start(flow.at(-1)!) + size(flow.at(-1)!) <= start(node) + size(node) + 1.5
      if (even && inside && sum + declared * (flow.length - 1) > room + 1.5 && sum + actual[0]! * (flow.length - 1) <= room + 1.5) {
        parts[mainIndex] = px(Math.max(0, actual[0]!))
        gap = parts.every(part => parseFloat(part) === 0) ? undefined : parts.join(' ')
      }
    }
  }
  return { direction, gap, padding, justify: text('justifyContent'), align, wrap: text('flexWrap'), mainFixed: text('mainSizing') === 'fixed', crossFixed: text('crossSizing') === 'fixed' }
}
/** 自动布局的子项按主轴方向的位置排（图层顺序不一定是排布顺序）。 */
/** 自动布局里压在别的子项上的悬浮件（稿面里忽略自动布局）。 */
export const flexFloating = (node: DesignTreeNode) => floatingInFlex(node.children ?? [], child => child.box, node.rotate || node.approximate ? undefined : node.box)
export const flexChildren = (node: DesignTreeNode) => { const column = flexOf(node).direction === 'column', floating = flexFloating(node); return (node.children ?? []).filter(child => !floating.has(child)).sort((a, b) => column ? a.box.y - b.box.y : a.box.x - b.box.x) }
const label = (node: DesignTreeNode, names: Names) => (names.get(node.id) ?? (node.kind === 'text' ? '文字「' + (node.text ?? '').replace(/\s+/g, ' ').slice(0, 18) + '」' : node.name)) + '（' + node.id + '）'
const sizeOf = (node: DesignTreeNode) => round1(node.box.width) + '×' + round1(node.box.height)

/**
 * 布局方案（Markdown）。一行一个节点：容器写明排布方式与数值，子节点按书写顺序缩进列出。
 * 数值是设计稿像素；同一个组件的第二个实例起只写「同上」。
 */
export function layoutOutline(root: DesignTreeNode, names: Names = new Map()): string {
  const lines: string[] = [], expanded = new Map<string, string>(), byId = new Map<string, DesignTreeNode>()
  const index = (node: DesignTreeNode) => { byId.set(node.id, node); for (const child of node.children ?? []) index(child) }
  index(root)
  const describe = (node: DesignTreeNode, depth: number, placement: string) => {
    const pad = '  '.repeat(depth), plan = planOf(node), head = pad + '- ' + (placement ? placement + ' ' : '') + label(node, names) + ' ' + sizeOf(node)
    if (plan.mode === 'leaf') { lines.push(head + (node.kind === 'text' ? '' : ' · ' + (node.kind === 'vector' ? '图形' : node.kind === 'image' ? '位图' : !node.children?.length ? '色块' : textual(node) ? '缩放过的实例（内部坐标与外框不成比例）：整体当一幅图，用节点整图' : '图形组（' + node.children.length + ' 层，不含文字：整组当一幅图摆放）'))); return }
    if (node.kind === 'instance' && node.component?.id) {
      const first = expanded.get(node.component.id)
      if (first && first !== node.id) { lines.push(head + ' · 结构同 ' + first + '，只有文字不同'); return }
      expanded.set(node.component.id, node.id)
    }
    const children = node.children ?? []
    // 与骨架同一条规矩：贴着容器右边（下边）的写 right（bottom）。
    const absolute = (child: DesignTreeNode, frame: EdgeFrame = node.box) => { const edge = edgeAnchor(child.box, frame); return '〔绝对定位 ' + (edge.byRight ? 'right ' + round1(edge.right) : 'left ' + round1(edge.left)) + ' ' + (edge.byBottom ? 'bottom ' + round1(edge.bottom) : 'top ' + round1(edge.top)) + '〕' }
    // 盒子信不过的自动布局容器（设计数据里它的宽高和子项对不上）：那个方向不按右边、下边写。
    const trusted: EdgeFrame = boxLoose(node) ? { ...node.box, width: 0, height: 0 } : boxOvertall(node) ? { ...node.box, height: 0 } : node.box
    if (plan.mode === 'flex') {
      const flex = flexOf(node)
      const grid = gridOfFlex(node)
      if (grid) {
        // 稿面是「纵向 flex 套几行横向 flex」，各行等列对齐：直接写成 grid，少一层行容器。
        lines.push(head + ' → **grid ' + grid.columns + ' 列**，列距 ' + grid.columnGap + '，行距 ' + grid.rowGap + (flex.padding ? '，padding ' + flex.padding : '') + '（稿面是纵向 flex 套 ' + (node.children?.length ?? 0) + ' 行横向 flex，各行等列对齐：写成 grid，子项平铺，不需要行容器）')
        for (const id of grid.items) describe(byId.get(id)!, depth + 1, '〔网格项〕')
        return
      }
      lines.push(head + ' → **flex ' + (flex.direction === 'column' ? '纵向' : '横向') + '**' + (flex.gap ? '，gap ' + flex.gap : '') + (flex.padding ? '，padding ' + flex.padding : '') + (flex.justify ? '，主轴 ' + flex.justify : '') + (flex.align ? '，交叉轴 ' + flex.align : '') + (flex.wrap ? '，' + flex.wrap : '') + '（稿面的自动布局，照写）')
      for (const child of flexChildren(node)) describe(child, depth + 1, '')
      for (const child of flexFloating(node)) describe(child, depth + 1, '〔悬浮·' + absolute(child, trusted).slice(1).replace('〕', '，压在别的子项上，不参与排布〕'))
      return
    }
    const backgroundLine = (ids: readonly string[] | undefined, indent: string, owner: string) => { if (ids?.length) lines.push(indent + '- 〔背景〕' + ids.map(id => label(byId.get(id)!, names)).join('、') + '：写成' + owner + '自己的 background（底色或底图，多层按这个顺序叠成多重背景），不另起元素、不写定位') }
    if (plan.mode === 'overlay' || !plan.hint) {
      lines.push(head + ' → **叠放**：容器 relative 并按尺寸定宽高，子项绝对定位')
      backgroundLine(plan.hint?.backgrounds, pad + '  ', '这个容器')
      for (const child of children) if (!plan.hint?.backgrounds?.includes(child.id)) describe(child, depth + 1, absolute(child))
      return
    }
    const hint = plan.hint
    lines.push(head + ' → **' + (plan.mode === 'grid' ? 'grid ' + hint.columns + ' 列，列距 ' + hint.columnGap + '，行距 ' + hint.rowGap : plan.mode === 'row' ? '一行（flex 横向）' : '文档流（自上而下）') + '**，高度由内容撑开' + (hint.bottom ? '，下内边距 ' + hint.bottom : ''))
    backgroundLine(hint.backgrounds, pad + '  ', '这个容器')
    for (const id of hint.layers ?? []) describe(byId.get(id)!, depth + 1, '〔图层·' + absolute(byId.get(id)!).slice(1))
    /** 自上而下的一列内容：单项、一行或一组叠放；push 是从第几项起贴底。 */
    const flowLines = (flow: LayoutHint['flow'], gaps: readonly number[] | undefined, centred: boolean, level: number, push?: number) => {
      const indent = '  '.repeat(level)
      for (const [order, item] of (flow ?? []).entries()) {
        const gap = push === order ? '贴底（margin-top: auto，从这一项起沿底部往上排）' : '上间距 ' + (gaps?.[order] ?? 0)
        if (typeof item === 'string') { const child = byId.get(item)!; describe(child, level, '〔流式，' + gap + '，' + (centred ? '水平居中' : '左 ' + round1(child.box.x - node.box.x)) + '〕'); continue }
        if ('row' in item) {
          lines.push(indent + '- 〔一行〕flex 横向，' + gap + '，左 ' + item.left + '，项间距 ' + (Array.isArray(item.gap) ? item.gap.join(' / ') : item.gap))
          for (const id of item.row) describe(byId.get(id)!, level + 1, '')
          continue
        }
        const top = Math.min(...item.overlay.map(id => byId.get(id)!.box.y))
        lines.push(indent + '- 〔叠放组〕relative、高 ' + item.height + '，' + gap + '：这几项互相重叠，在组里绝对定位')
        for (const id of item.overlay) { const child = byId.get(id)!; describe(child, level + 1, '〔绝对定位 left ' + round1(child.box.x - node.box.x) + ' top ' + round1(child.box.y - top) + '〕') }
      }
    }
    if (hint.stage) {
      const stage = hint.stage
      lines.push(pad + '  - 〔主视觉〕定高盒子：高 ' + stage.height + '，**flex 纵向**' + (stage.bottom ? '，下内边距 ' + stage.bottom : '') + '；内容照常自上而下排，' + (stage.push !== undefined ? '中间隔着画面的那一组贴底，' : '') + '只有贴边的悬浮件绝对定位')
      backgroundLine(stage.backgrounds, pad + '    ', '这个盒子')
      for (const id of stage.layers ?? []) describe(byId.get(id)!, depth + 2, '〔图层·' + absolute(byId.get(id)!).slice(1))
      flowLines(stage.flow, stage.gap, stage.align === 'center', depth + 2, stage.push)
      for (const id of stage.items) { const child = byId.get(id)!, right = round1(node.box.x + node.box.width - child.box.x - child.box.width); describe(child, depth + 2, '〔悬浮·绝对定位 ' + (right <= child.box.x - node.box.x ? 'right ' + right : 'left ' + round1(child.box.x - node.box.x)) + ' top ' + round1(child.box.y - node.box.y) + '〕') }
    }
    const pinnedLines = () => { for (const id of hint.pinned ?? []) describe(byId.get(id)!, depth + 1, '〔钉住·' + absolute(byId.get(id)!).slice(1)) }
    if (plan.mode === 'grid') { for (const [order, id] of (hint.flow as string[]).entries()) describe(byId.get(id)!, depth + 1, order === 0 ? '〔网格项，整个网格上间距 ' + (hint.gap?.[0] ?? 0) + '、左 ' + hint.left + '〕' : '〔网格项〕'); pinnedLines(); return }
    flowLines(hint.flow, hint.gap, hint.align === 'center', depth + 1)
    pinnedLines()
  }
  describe(root, 0, '')
  return [
    '# 布局方案', '',
    '工作室读完设计稿后给出的排布方式。先按它把页面结构搭出来，再往里填内容与样式；数值是设计稿像素，写进代码时按本次任务的单位换算。', '',
    '- **flex**：稿面自己开了自动布局，方向、gap、padding、对齐照写。',
    '- **文档流 / 一行 / grid**：稿面没开自动布局，工作室按几何关系推断：各项互不重叠地排开，「上间距」写成 margin-top 或容器的 gap / padding-top，「左」写成 padding-left / margin-left，「水平居中」用居中对齐。',
    '- **〔背景〕**：铺满容器的底色、底图、与容器同大的边框图，写成容器自己的 background，不另起元素、不写定位。',
    '- **〔图层〕**：没有铺满容器的装饰（角花、彩带、星星），绝对定位压在内容下面；**〔主视觉〕**：整幅插画做背景的定高盒子，里面仍然是 flex 纵向——标题在上、操作区贴底，只有贴着左右边缘的**〔悬浮〕**件绝对定位；**〔钉住〕**：搭在主体内容边上的小件（面板上沿的标题条、卡片边上的标签），绝对定位、写在内容后面；**叠放**：互相重叠的元素。只有这几类用绝对定位。',
    '- 线框预览 `docs/design/layout-plan.html` 是照这份方案用文档流搭出来的，浏览器打开可以看到每一块落在哪里。', '',
    ...lines, '',
  ].join('\n')
}

/** 线框预览里各类盒子的配色：一眼分出哪些是流式内容、哪些是绝对定位。 */
const palette = { flow: '#2f9e6b', flex: '#1f78c8', layer: '#9aa3ad', stage: '#b46bd6', overlay: '#d98324', text: '#33373d' }

/**
 * 线框预览（HTML）：照布局方案用真实的文档流、flex、grid 搭出来，每个节点一个带 data-design 的盒子。
 * 叶子节点按稿面尺寸定宽高，所以在设计稿宽度下渲染时，各盒子的位置应当与设计稿一致——这就是方案是否成立的验证。
 */
export function layoutWireframe(root: DesignTreeNode, names: Names = new Map()): string {
  const byId = new Map<string, DesignTreeNode>()
  const index = (node: DesignTreeNode) => { byId.set(node.id, node); for (const child of node.children ?? []) index(child) }
  index(root)
  const tag = (node: DesignTreeNode, style: string, kind: keyof typeof palette, inner: string) => '<div data-design="' + escapeHtml(node.id) + '" class="k-' + kind + '" title="' + escapeHtml(label(node, names) + ' ' + sizeOf(node)) + '" style="' + style + '">' + (inner || '<span>' + escapeHtml((names.get(node.id) ?? node.text ?? node.name).replace(/\s+/g, ' ').slice(0, 24)) + '</span>') + '</div>'
  /** 有背景图层的容器：线框里用斜纹底示意「这里是容器自己的背景」。 */
  const backdrop = 'background-image:repeating-linear-gradient(135deg,rgba(120,130,140,.10) 0 6px,transparent 6px 12px);'
  const absoluteAt = (child: DesignTreeNode, originX: number, originY: number) => 'position:absolute;left:' + px(child.box.x - originX) + ';top:' + px(child.box.y - originY) + ';'
  /** @param placement 这个节点在父容器里的摆放方式（定位或外边距）；@param kind 它在父容器里的角色。 */
  const render = (node: DesignTreeNode, placement: string, kind: keyof typeof palette): string => {
    const plan = planOf(node), width = 'width:' + px(node.box.width) + ';'
    if (plan.mode === 'leaf') return tag(node, placement + width + 'height:' + px(node.box.height) + ';flex:none;', node.kind === 'text' && kind !== 'layer' ? 'text' : kind, '')
    const children = node.children ?? []
    if (plan.mode === 'flex') {
      const flex = flexOf(node), column = flex.direction === 'column'
      const fixedHeight = column ? flex.mainFixed : flex.crossFixed
      const grid = gridOfFlex(node)
      if (grid) {
        const cells = grid.items.map(id => byId.get(id)!)
        return tag(node, placement + width + 'flex:none;display:grid;grid-template-columns:' + cells.slice(0, grid.columns).map(cell => px(cell.box.width)).join(' ') + ';column-gap:' + px(grid.columnGap) + ';row-gap:' + px(grid.rowGap) + ';align-items:start;' + (flex.padding ? 'padding:' + flex.padding + ';' : ''), kind === 'layer' || kind === 'stage' || kind === 'overlay' ? kind : 'flow', cells.map(cell => render(cell, '', 'flow')).join(''))
      }
      const style = placement + width + (fixedHeight ? 'height:' + px(node.box.height) + ';' : '') + 'flex:none;display:flex;flex-direction:' + flex.direction + ';' + (flex.gap ? 'gap:' + flex.gap + ';' : '') + (flex.padding ? 'padding:' + flex.padding + ';' : '') + (flex.justify ? 'justify-content:' + flex.justify + ';' : '') + (flex.align ? 'align-items:' + flex.align + ';' : '') + (flex.wrap ? 'flex-wrap:' + flex.wrap + ';' : '')
      const floating = [...flexFloating(node)]
      return tag(node, (floating.length && !style.includes('position:') ? 'position:relative;' : '') + style, kind === 'layer' || kind === 'stage' || kind === 'overlay' ? kind : 'flex', flexChildren(node).map(child => render(child, '', 'flex')).join('') + floating.map(child => render(child, absoluteAt(child, node.box.x, node.box.y), 'stage')).join(''))
    }
    // 背景图层不出元素：它是容器自己的 background（线框里只用斜纹底示意）。
    if (plan.mode === 'overlay' || !plan.hint) return tag(node, placement + (placement.includes('position:absolute') ? '' : 'position:relative;') + width + 'height:' + px(node.box.height) + ';flex:none;' + (plan.hint?.backgrounds?.length ? backdrop : ''), kind, children.filter(child => !plan.hint?.backgrounds?.includes(child.id)).map(child => render(child, absoluteAt(child, node.box.x, node.box.y), 'overlay')).join('') || '<span></span>')
    const hint = plan.hint, parts: string[] = []
    for (const id of hint.layers ?? []) parts.push(render(byId.get(id)!, absoluteAt(byId.get(id)!, node.box.x, node.box.y), 'layer'))
    /** 自上而下的一列内容；push 那一项写 margin-top:auto（贴底）。 */
    const flowHtml = (flow: LayoutHint['flow'], gaps: readonly number[] | undefined, centred: boolean, push?: number) => (flow ?? []).map((item, order) => {
      const gap = 'margin-top:' + (push === order ? 'auto' : px(gaps?.[order] ?? 0)) + ';'
      if (typeof item === 'string') { const child = byId.get(item)!; return render(child, gap + (centred ? 'margin-left:auto;margin-right:auto;' : 'margin-left:' + px(child.box.x - node.box.x) + ';'), 'flow') }
      return 'row' in item ? rowHtml(item, gap, node) : pileHtml(item, gap, node)
    }).join('')
    if (hint.stage) {
      const stage = hint.stage
      // 主视觉：定高的 flex 纵向盒子；图层与悬浮件定位，其余内容照常排，贴底的那组用 margin-top:auto。
      parts.push('<div class="k-stage" style="position:relative;display:flex;flex-direction:column;height:' + px(stage.height) + ';padding-bottom:' + px(stage.bottom ?? 0) + ';' + (stage.backgrounds?.length ? backdrop : '') + '">'
        + (stage.layers ?? []).map(id => render(byId.get(id)!, absoluteAt(byId.get(id)!, node.box.x, node.box.y), 'layer')).join('')
        + flowHtml(stage.flow, stage.gap, stage.align === 'center', stage.push)
        + stage.items.map(id => render(byId.get(id)!, absoluteAt(byId.get(id)!, node.box.x, node.box.y), 'stage')).join('') + '</div>')
    }
    if (plan.mode === 'grid') {
      const items = (hint.flow as string[]).map(id => byId.get(id)!), columns = items.slice(0, hint.columns)
      parts.push('<div style="display:grid;grid-template-columns:' + columns.map(item => px(item.box.width)).join(' ') + ';column-gap:' + px(hint.columnGap ?? 0) + ';row-gap:' + px(hint.rowGap ?? 0) + ';align-items:start;justify-items:start;width:max-content;margin-top:' + px(hint.gap?.[0] ?? 0) + ';margin-left:' + px(Number(hint.left ?? 0)) + ';">' + items.map(item => render(item, '', 'flow')).join('') + '</div>')
    } else parts.push(flowHtml(hint.flow, hint.gap, hint.align === 'center'))
    for (const id of hint.pinned ?? []) parts.push(render(byId.get(id)!, absoluteAt(byId.get(id)!, node.box.x, node.box.y), 'overlay'))
    // flow-root：第一项的上外边距不与容器合并；容器不写死高度，下内边距取方案里的 bottom。
    // 只有里面有定位子项（图层、悬浮件、钉住的小件）的容器才需要 relative。
    const anchors = !!(hint.layers?.length || hint.pinned?.length)
    return tag(node, placement + (placement.includes('position:') || !anchors ? '' : 'position:relative;') + width + 'flex:none;display:flow-root;box-sizing:border-box;padding-bottom:' + px(Math.max(0, hint.bottom ?? 0)) + ';' + (hint.backgrounds?.length ? backdrop : ''), kind, parts.join(''))
  }
  const rowHtml = (item: LayoutRow, gap: string, container: DesignTreeNode) => {
    const nodes = item.row.map(id => byId.get(id)!), top = Math.min(...nodes.map(child => child.box.y))
    return '<div style="display:flex;align-items:flex-start;width:max-content;flex:none;' + gap + 'margin-left:' + px(item.left) + ';">' + nodes.map((child, order) => render(child, 'margin-top:' + px(child.box.y - top) + ';' + (order ? 'margin-left:' + px(child.box.x - (nodes[order - 1]!.box.x + nodes[order - 1]!.box.width)) + ';' : ''), 'flow')).join('') + '</div>'
  }
  const pileHtml = (item: LayoutPile, gap: string, container: DesignTreeNode) => {
    const nodes = item.overlay.map(id => byId.get(id)!), top = Math.min(...nodes.map(child => child.box.y))
    return '<div class="k-overlay" style="position:relative;flex:none;height:' + px(item.height) + ';' + gap + '">' + nodes.map(child => render(child, absoluteAt(child, container.box.x, top), 'overlay')).join('') + '</div>'
  }
  const legend = [['flow', '流式内容（文档流 / 一行 / grid）'], ['flex', '稿面的自动布局（flex）'], ['layer', '图层（绝对定位，压在内容下面）'], ['stage', '主视觉里贴边的悬浮件（绝对定位）'], ['overlay', '叠放（绝对定位）'], ['text', '文字']] as const
  return '<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=' + Math.round(root.box.width) + '"><title>布局方案 · 线框预览</title><style>'
    + '*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0;background:#f4f5f7;font:12px/1.2 system-ui,sans-serif}'
    + '#legend{position:fixed;right:8px;top:8px;z-index:9999;background:#fff;border:1px solid #d0d4da;border-radius:6px;padding:8px 10px;opacity:.94}#legend i{display:inline-block;width:10px;height:10px;margin-right:6px;border-radius:2px}#legend div{margin:2px 0;white-space:nowrap}'
    + '[data-design]{outline:1px solid var(--c);outline-offset:-1px;background:color-mix(in srgb,var(--c) 9%,transparent)}[data-design]>span{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--c);font-size:11px;padding:1px 3px;pointer-events:none}'
    + Object.entries(palette).map(([kind, color]) => '.k-' + kind + '{--c:' + color + '}').join('') + '.k-layer{background:color-mix(in srgb,var(--c) 4%,transparent);outline-style:dashed}.k-text{background:color-mix(in srgb,var(--c) 14%,transparent)}'
    + '</style></head><body><div id="legend">' + legend.map(([kind, text]) => '<div><i style="background:' + palette[kind] + '"></i>' + text + '</div>').join('') + '</div>'
    + render(root, 'margin:0 auto;', 'flow') + '</body></html>'
}
