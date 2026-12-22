/**
 * 数据异常：导出结构里「照着写一定会错」的地方。
 * MasterGo 的 HTML 导出对活动页是有损的——组件实例没有坐标、翻转件只给变换原点、蒙版形状不导出、
 * 被裁切的位图与样式几何对不上、描边写成会占布局的 border、专用字体没有文件。以前这些缺口原样进了页面，
 * 审计的期望值又来自同一份数据，于是一起错。这里在预读时把它们逐条认出来，写进清单，
 * 由提示词要求逐条处理、由 plan 核对处理方式。纯计算，不依赖浏览器与文件系统。
 */
import type { BlockAsset, DesignNode } from './reader.ts'
import { paddingOf, pxValue, styleProperty } from './spec.ts'
import { placeTree, type Box, type Placed } from './geometry.ts'
import { maskOf, maskShape, type DesignTreeNode } from './designDsl.ts'

/** scaled-instance、vector-missing 不是从导出结构里认出来的：预读生成页面骨架时发现画不出来，才补上（见 reader.ts）。skeleton-mismatch 是骨架自检时发现画出来和稿面对不上、换成了节点整图的。 */
export type AnomalyKind = 'unpositioned' | 'misplaced' | 'flattened-bitmap' | 'mask-lost' | 'border-squeeze' | 'text-stroke' | 'custom-font' | 'occluded' | 'scaled-instance' | 'vector-missing' | 'skeleton-mismatch'

export interface Anomaly {
  kind: AnomalyKind
  nodeId: string
  name?: string
  /** 语义别名：图层名是自动生成的时，按内容与角色起的名字。 */
  alias?: string
  /** 同一条异常涉及多个节点时的全部节点 ID（最多 24 个）。 */
  nodes?: string[]
  /** 所在的预读区块（节点自己是区块时就是它）。 */
  block?: string
  /** 发生了什么，带具体数值。 */
  detail: string
  /** 该怎么处理。 */
  fix: string
  /**
   * 是否适合整体出图：recommended = 纯图形、用 CSS 表达不了（蒙版、合成位图），应当用工作室导出的节点整图；
   * optional = 含专用字体文字的装饰组合，固定文案用整图，内容会变的保留文字。
   */
  wholeImage?: 'recommended' | 'optional'
  /** 这个节点被整图代替或被完全遮住时，它子树里不必再单独使用的导出素材（项目相对路径）：登记计划时可以不逐个登记。 */
  covers?: string[]
  /** 另一条数据通道给出的正确位置（相对父节点）与尺寸；有它时实现与审计都按它，不按导出样式。 */
  placement?: { basis: string; left: number; top: number; width: number; height: number; source: 'magic' }
}

/** 一个节点在整页里的绝对盒子（另一条数据通道给出的几何真值）。 */
export type GeometryMap = ReadonlyMap<string, Box>

export interface AnomalyInput {
  /** 设计稿根结构（未展开实例）。 */
  root: DesignNode
  /** 各区块的导出结构与素材；区块导出失败时没有 tree。 */
  blocks: readonly { nodeId: string; tree?: DesignNode; assets: readonly BlockAsset[] }[]
  /** 整页绝对坐标（Magic 区块清单）；没有时只做导出结构自身能判断的检查。 */
  geometry?: GeometryMap
  /** 项目里已经用 @font-face 声明的字体族；没有传时所有非系统字体都算缺失。 */
  declaredFonts?: readonly string[]
  /** 设计数据的节点树（需要个人访问令牌）：有它时蒙版与文字描边按真实数据判断，不靠图层名猜。 */
  tree?: ReadonlyMap<string, DesignTreeNode>
  /**
   * 导出结构是工作室用设计数据合成的（读取方式是 Magic）：位置、蒙版、文字描边都已经照设计数据写进结构，
   * 不存在「导出里没有」的缺口，也没有另一份数据可以拿来对照；只查字体与被遮住的图层。
   */
  synthetic?: boolean
}

const round1 = (value: number) => Math.round(value * 10) / 10
/** 系统或浏览器通常自带的字体：用它们写的文字不需要字体文件。 */
const systemFont = /^(?:pingfang|苹方|microsoft|微软|helvetica|arial|sf\b|san francisco|-apple-system|system-ui|blinkmacsystemfont|segoe|roboto|noto sans|source han|思源|hiragino|heiti|stheiti|simsun|simhei|宋体|黑体|sans-serif|serif|monospace|tahoma|verdana|times)/i

/** 估算一行文字的宽度：全角字符按一个字号，其余按 0.55 个字号。只用来判断「差一点就放不下」。 */
export function textWidth(text: string, fontSize: number): number {
  let width = 0
  for (const char of text) width += /[⺀-鿿가-힯豈-﫿＀-￯　-〿]/.test(char) ? fontSize : fontSize * 0.55
  return width
}

function walk(node: DesignNode, visit: (node: DesignNode, parent: DesignNode | undefined, ancestors: DesignNode[]) => void, parent?: DesignNode, ancestors: DesignNode[] = []): void {
  visit(node, parent, ancestors)
  for (const child of node.children) walk(child, visit, node, [...ancestors, node])
}

/** 子树里的全部文字（含自身）。 */
function texts(node: DesignNode): { node: DesignNode; text: string; family?: string; size?: number }[] {
  const result: { node: DesignNode; text: string; family?: string; size?: number }[] = []
  walk(node, current => {
    if (!current.text) return
    const style = current.style ?? ''
    result.push({ node: current, text: current.text, family: styleProperty(style, 'font-family')?.replace(/["']/g, '').split(',')[0]?.trim(), size: pxValue(styleProperty(style, 'font-size')) })
  })
  return result
}

const isFlow = (node: DesignNode) => /(?:^|;)\s*display\s*:\s*(?:inline-)?(?:flex|grid)/.test(node.style ?? '')
const isAbsolute = (node: DesignNode) => styleProperty(node.style ?? '', 'position') === 'absolute'
const hasGraphic = (node: DesignNode): boolean => node.tag === 'img' || node.children.some(hasGraphic)

/**
 * 认出导出数据里的异常。
 * @returns 按「缺元素 → 位置错 → 图片 → 蒙版 → 文字」排序的清单。
 */
export function detectAnomalies(input: AnomalyInput): Anomaly[] {
  const anomalies: Anomaly[] = []
  const owner = new Map<string, string>()
  for (const block of input.blocks) if (block.tree) walk(block.tree, node => { if (node.id && !owner.has(node.id)) owner.set(node.id, block.nodeId) })
  const blockOf = (id: string) => owner.get(id) ?? owner.get(id.split('/')[0]!)
  const placedRoot = placeTree(input.root)
  const rootId = [...placedRoot.keys()][0]
  /** 另一条通道的绝对盒子换成相对父节点的摆放。 */
  const placement = (placed: Placed, box: Box): Anomaly['placement'] | undefined => {
    let basis = placed.parent
    while (basis && !(basis.node.id && basis.origin)) basis = basis.parent
    if (!basis?.origin || !basis.node.id) return undefined
    // 父节点自己的位置也以另一条通道为准（它可能同样被导出写偏）。
    const base = input.geometry?.get(basis.node.id) ?? { x: basis.origin.x, y: basis.origin.y }
    return { basis: basis.node.id, left: round1(box.x - base.x), top: round1(box.y - base.y), width: round1(box.width), height: round1(box.height), source: 'magic' }
  }

  // 一、没有坐标的节点：兄弟节点都是绝对定位，只有它什么位置都没写（导出对组件实例常这样）。
  if (!input.synthetic) walk(input.root, node => {
    const children = node.children.filter(child => child.id)
    if (children.length < 2 || isFlow(node)) return
    const positioned = children.filter(isAbsolute)
    if (positioned.length < Math.max(1, children.length * 0.6)) return
    for (const child of children) {
      if (isAbsolute(child) || child.left !== undefined || child.top !== undefined) continue
      const box = input.geometry?.get(child.id!), placed = placedRoot.get(child.id!)
      const fixed = box && placed ? placement(placed, box) : undefined
      anomalies.push({
        kind: 'unpositioned', nodeId: child.id!, name: child.name, block: blockOf(child.id!),
        detail: '「' + (child.name ?? child.tag) + '」在导出结构里没有任何位置（父节点「' + (node.name ?? node.tag) + '」的其它 ' + positioned.length + ' 个子节点都是绝对定位）。它在稿面上是显示的，不是备用件或隐藏层' + (fixed ? '；正确位置：相对 ' + fixed.basis + ' left ' + fixed.left + '、top ' + fixed.top + '，' + fixed.width + '×' + fixed.height : ''),
        fix: fixed ? '按给出的位置绝对定位，不得删除或隐藏' : '不得删除、隐藏或随手摆放：位置在这条数据通道里拿不到，在实现清单「素材待补」登记，并请用户在 MasterGo 里看一眼它的 X / Y（或配置 Magic 令牌后重新读取）',
        ...(fixed ? { placement: fixed } : {}),
      })
    }
  })

  // 二、位置写偏：导出的 left / top 是变换原点，翻转或旋转的矢量件会偏出一个自身宽高。只有另一条通道给了坐标才能判断。
  if (input.geometry && !input.synthetic) for (const [id, placed] of placedRoot) {
    const box = input.geometry.get(id)
    if (!box || !placed.origin || id === rootId || !placed.absolute) continue
    const actual = placed.box ?? { x: placed.origin.x, y: placed.origin.y, width: box.width, height: box.height }
    const dx = actual.x - box.x, dy = actual.y - box.y
    if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) continue
    // 父节点自己偏了的，子节点跟着偏：只报最上层的那个。
    const parentId = placed.parent?.node.id, parentBox = parentId ? input.geometry.get(parentId) : undefined
    if (parentBox && placed.parent?.origin && (Math.abs(placed.parent.origin.x - parentBox.x) > 2 || Math.abs(placed.parent.origin.y - parentBox.y) > 2) && Math.abs((actual.x - placed.parent.origin.x) - (box.x - parentBox.x)) <= 2 && Math.abs((actual.y - placed.parent.origin.y) - (box.y - parentBox.y)) <= 2) continue
    const fixed = placement(placed, box)
    if (!fixed) continue
    const mirrored = Math.abs(Math.abs(dx) - box.width) <= 2 && Math.abs(dy) <= 2 ? '水平翻转' : Math.abs(Math.abs(dy) - box.height) <= 2 && Math.abs(dx) <= 2 ? '垂直翻转' : '旋转或翻转'
    anomalies.push({
      kind: 'misplaced', nodeId: id, name: placed.node.name, block: blockOf(id),
      detail: '「' + (placed.node.name ?? placed.node.tag) + '」导出的位置比稿面偏了 ' + round1(dx) + ' / ' + round1(dy) + 'px：节点带' + mirrored + '，导出写的是变换原点而不是它实际占的盒子（导出的图形文件本身已经包含这个变换）。正确位置：相对 ' + fixed.basis + ' left ' + fixed.left + '、top ' + fixed.top + '，' + fixed.width + '×' + fixed.height,
      fix: '按给出的 left / top 与宽高摆放导出的原图，不再加 rotate 或镜像',
      placement: fixed,
    })
  }

  // 三、已裁切合成的位图：文件是裁好（转好）的可见区，样式却是原始几何。
  const clippers = new Set<string>()
  for (const block of input.blocks) for (const asset of block.assets) {
    const region = asset.flattened
    if (!region || !asset.usedBy) continue
    if (region.clippedBy !== rootId) clippers.add(region.clippedBy)
    anomalies.push({
      kind: 'flattened-bitmap', nodeId: asset.usedBy, block: block.nodeId,
      detail: asset.path.split('/').pop() + ' 已经是裁切' + (region.rotated ? '并旋转' : '') + '后的可见区 ' + asset.width + '×' + asset.height + '，导出样式却仍写原始几何 ' + asset.cssWidth + '×' + asset.cssHeight + (region.rotated ? ' 加 rotate' : '') + (region.opacityBaked ? '，不透明度也已画进文件' : ''),
      fix: '相对 ' + region.basis + ' 按 left ' + region.left + '、top ' + region.top + '、' + region.width + '×' + region.height + ' 摆放，不旋转、不用 cover 放大' + (region.opacityBaked ? '、不再写 opacity' : '') + '；规格表已改成这组值',
    })
  }

  // 四、蒙版：导出只有被蒙的内容，蒙版形状（连同它自己的填充）不在导出里，CSS 也还原不出不规则的形状。
  const masks = new Map<string, { node: DesignNode; block?: string }>()
  const considerMask = (node: DesignNode, block?: string) => {
    if (!node.id || node.id === rootId || masks.has(node.id)) return
    if (/蒙版|mask/i.test(node.name ?? '') || clippers.has(node.id)) masks.set(node.id, { node, block })
  }
  if (!input.tree) {
    walk(input.root, node => considerMask(node, node.id ? blockOf(node.id) : undefined))
    for (const block of input.blocks) if (block.tree) walk(block.tree, node => considerMask(node, block.nodeId))
  }
  // 有设计数据：蒙版是哪一个节点、什么形状、有没有自己的底色都是确定的。矩形与正圆用 CSS 就能裁，不必整图；只有不规则路径才需要。
  const treeTexts = (node: DesignTreeNode): string[] => node.kind === 'text' ? [node.text ?? ''] : (node.children ?? []).flatMap(treeTexts)
  for (const [id, group] of input.synthetic ? [] : input.tree ?? []) {
    if (group.id !== id || id === rootId) continue
    const mask = maskOf(group)
    if (!mask) continue
    const shape = maskShape(mask), inside = treeTexts(group).filter(Boolean)
    const size = mask.box.width + '×' + mask.box.height
    const css = shape !== 'path'
    anomalies.push({
      kind: 'mask-lost', nodeId: id, name: group.name, block: blockOf(id),
      detail: '「' + group.name + '」被蒙版「' + mask.name + '」裁切：蒙版是' + (shape === 'rect' ? '矩形' : shape === 'ellipse' ? '圆形' : '不规则路径') + '（' + size + (mask.radius ? '，圆角 ' + mask.radius : '') + (mask.fill ? '，自带底色 ' + mask.fill : '') + '），导出里没有它' + (inside.length ? '；组内有 ' + inside.length + ' 段文字' : '；组内没有文字'),
      fix: css ? '给这个组对应的元素写 ' + size + ' 的盒子加 overflow-hidden' + (shape === 'ellipse' ? ' 与 rounded-full' : mask.radius ? ' 与圆角 ' + mask.radius : '') + (mask.fill ? '，底色 ' + mask.fill : '') + '，内容按各自的位置放进去；不需要整图'
        : inside.length ? '形状不规则，CSS 裁不出来：图形部分用节点整图铺底，文字叠在上面' : '形状不规则，CSS 裁不出来：用工作室导出的节点整图整体实现',
      ...(!css && !inside.length ? { wholeImage: 'recommended' as const } : {}),
    })
  }
  // 文字描边：导出结构里完全没有。同一种描边的文字合成一条。
  const strokes = new Map<string, DesignTreeNode[]>()
  for (const [id, node] of input.synthetic ? [] : input.tree ?? []) {
    if (node.id !== id || node.kind !== 'text' || !node.stroke) continue
    const key = [node.stroke.width, node.stroke.align, node.stroke.color ?? ''].join('|')
    strokes.set(key, [...(strokes.get(key) ?? []), node])
  }
  for (const group of strokes.values()) {
    const stroke = group[0]!.stroke!
    const samples = [...new Set(group.map(node => (node.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 10)).filter(Boolean))].slice(0, 4)
    anomalies.push({
      kind: 'text-stroke', nodeId: group[0]!.id, name: group[0]!.name, block: blockOf(group[0]!.id), nodes: group.slice(0, 24).map(node => node.id),
      detail: group.length + ' 段文字带 ' + stroke.width + 'px ' + (stroke.align === 'outside' ? '外' : stroke.align === 'inside' ? '内' : '居中') + '描边' + (stroke.color ? '（' + stroke.color + '）' : '') + '，如「' + samples.join('」「') + '」；导出结构里没有描边，照导出写出来是没有描边的字',
      fix: (stroke.align === 'outside' ? '写 -webkit-text-stroke: ' + stroke.width * 2 + 'px ' + (stroke.color ?? '描边色') + ' 加 paint-order: stroke fill（外描边的线宽写两倍，填充盖住内侧一半）'
        : '写 -webkit-text-stroke: ' + stroke.width + 'px ' + (stroke.color ?? '描边色') + (stroke.align === 'inside' ? '（CSS 画不出纯内描边，按居中描边近似，并在实现清单注明）' : ''))
        // 渐变字的填充是透明的（渐变靠背景裁切显示），盖不住描边的内侧，照上面写字形会被吃掉一圈。
        + (group.some(node => node.runs?.some(run => /gradient\(/.test(run.color ?? ''))) ? '；其中渐变色的字不能这样写：用四个方向的 drop-shadow（filter: drop-shadow(' + stroke.width + 'px 0 0 色) drop-shadow(-' + stroke.width + 'px 0 0 色) drop-shadow(0 ' + stroke.width + 'px 0 色) drop-shadow(0 -' + stroke.width + 'px 0 色)），或在下面垫一层带描边的同文字' : '')
        + '；用节点整图实现的装饰文字不用再写',
    })
  }
  for (const [id, entry] of masks) {
    // 展开后的结构优先：区块导出里才有实例内部与完整子树。
    const expanded = input.blocks.map(block => block.tree && find(block.tree, id)).find(Boolean) ?? entry.node
    const inner = texts(expanded)
    // 只是一张独立的图形文件（导出成单个 SVG）时，蒙版已经画在文件里，不算异常。
    if (!expanded.children.some(child => child.id) && expanded.tag === 'img') continue
    if (!expanded.children.length) continue
    const single = expanded.children.length === 1 && expanded.children[0]!.tag === 'img' && !expanded.children[0]!.id
    if (single) continue
    anomalies.push({
      kind: 'mask-lost', nodeId: id, name: expanded.name, block: entry.block,
      detail: '「' + (expanded.name ?? id) + '」是蒙版组：导出里只有被蒙住的内容，蒙版形状与它自己的填充没有导出' + (inner.length ? '（组内还有 ' + inner.length + ' 段文字）' : '（组内没有文字，是纯图形）'),
      // 没有设计数据时看不出蒙版是什么形状，照导出拼出来的底图会从形状里漏出来（标题条、按钮、奖品卡最常见）：
      // 文字不多（三段以内）的也截一张整图备用；正文多的是内容块，不整体出图，文案固定的直接用它，文案要改的拿它当裁切形状与底色的对照。
      fix: inner.length > 3 ? '形状规则（矩形、圆角）时用 overflow-hidden 加圆角还原裁切，底色对照区块预览图补上；形状不规则时把图形部分用节点整图铺底，文字叠在上面' : inner.length ? '工作室已截了这个组的整图（图里带着文字）：文案固定的标题条、按钮、奖品卡直接用整图实现，文字写进 alt 或 aria-label，不要再用 div 把导出的底图拼一遍——蒙版形状没有导出，拼出来的底图会从形状外面漏出来；文案要可改或要换语言时，整图只当对照：形状规则（矩形、圆角）用 overflow-hidden 加圆角裁，底色照整图补，文字照设计稿原文写' : '用工作室导出的节点整图整体实现，不用 div 拼',
      ...(inner.length > 3 ? {} : { wholeImage: inner.length ? 'optional' as const : 'recommended' as const }),
    })
  }

  // 五、描边挤掉文字：稿面的描边不占布局，导出写成 border 后内容盒变窄，原本刚好放下的文字会换行、被裁掉。
  const squeezed = new Set<string>()
  const checkSqueeze = (node: DesignNode, block?: string) => {
    if (!node.id || squeezed.has(node.id) || node.width === undefined) return
    const style = node.style ?? ''
    const border = styleProperty(style, 'border-style') && styleProperty(style, 'border-style') !== 'none' ? pxValue(styleProperty(style, 'border-width')) ?? 0 : 0
    if (!border) return
    const padding = paddingOf(style) ?? [0, 0, 0, 0]
    const lines = node.children.filter(child => child.text)
    if (lines.length !== 1 || node.children.length !== 1) return
    const size = pxValue(styleProperty(lines[0]!.style ?? '', 'font-size'))
    if (!size) return
    const need = textWidth(lines[0]!.text!, size), outer = node.width - padding[1] - padding[3], inner = outer - border * 2
    if (need <= inner + 0.5 || need > outer + 0.5) return
    squeezed.add(node.id)
    anomalies.push({
      kind: 'border-squeeze', nodeId: node.id, name: node.name, block,
      detail: '「' + (node.name ?? node.id) + '」宽 ' + node.width + '、左右内边距 ' + padding[3] + ' / ' + padding[1] + '，文字「' + lines[0]!.text + '」需要约 ' + round1(need) + 'px：稿面的 ' + border + 'px 描边不占布局，导出写成 border 后内宽只剩 ' + round1(inner) + 'px，文字会换行并被裁掉',
      fix: '描边不要占内容宽度：用 outline 或 box-shadow（内描边写 inset）画这 ' + border + 'px，或保留 border 并把左右内边距各减 ' + border + 'px；文字写 whitespace-nowrap',
    })
  }
  walk(input.root, node => checkSqueeze(node, node.id ? blockOf(node.id) : undefined))
  for (const block of input.blocks) if (block.tree) walk(block.tree, node => checkSqueeze(node, block.nodeId))

  // 六、专用字体：没有字体文件，浏览器回落到系统字体，字形与字宽都变，和它对位的图形（缺字的 SVG、描边底）跟着错位。
  const declared = new Set((input.declaredFonts ?? []).map(family => family.toLowerCase()))
  const families = new Map<string, { count: number; samples: string[] }>()
  const seenText = new Set<string>()
  const candidates = new Map<string, { node: DesignNode; block?: string; family: string }>()
  const collectFonts = (tree: DesignNode, block?: string) => walk(tree, (node, _parent, ancestors) => {
    if (!node.text) return
    const family = styleProperty(node.style ?? '', 'font-family')?.replace(/["']/g, '').split(',')[0]?.trim()
    if (!family || systemFont.test(family) || declared.has(family.toLowerCase())) return
    // 同一段文字在根结构和区块导出里各出现一次，只数一次。
    const owned = [...ancestors].reverse().find(ancestor => ancestor.id)?.id ?? node.id ?? ''
    const key = owned + '|' + node.text
    if (seenText.has(key)) return
    seenText.add(key)
    const entry = families.get(family) ?? { count: 0, samples: [] }
    entry.count += 1
    if (entry.samples.length < 4 && !entry.samples.includes(node.text)) entry.samples.push(node.text.slice(0, 16))
    families.set(family, entry)
    // 装饰组合：最近的、带节点 ID 的祖先里文字很短而且全是专用字体，旁边还有图形——标题字、按钮面、徽章这一类。
    const group = [...ancestors].reverse().find(ancestor => ancestor.id && ancestor.id !== rootId && hasGraphic(ancestor) && ancestor.width !== undefined && ancestor.height !== undefined)
    const target = group ?? [...ancestors, node].reverse().find(ancestor => ancestor.id)
    if (!target?.id || target.id === rootId || candidates.has(target.id)) return
    const inside = texts(target)
    if (inside.reduce((sum, item) => sum + item.text.length, 0) > 24) return
    if (inside.some(item => item.family && (systemFont.test(item.family) || declared.has(item.family.toLowerCase())))) return
    candidates.set(target.id, { node: target, block: block ?? blockOf(target.id), family })
  })
  for (const block of input.blocks) if (block.tree) collectFonts(block.tree, block.nodeId)
  collectFonts(input.root)
  for (const [family, entry] of families) anomalies.push({
    kind: 'custom-font', nodeId: rootId ?? '', name: family,
    detail: '字体「' + family + '」用于 ' + entry.count + ' 段文字（如「' + entry.samples.join('」「') + '」），导出没有字体文件，项目里也没有声明它',
    fix: '请用户提供字体文件并用 @font-face 声明；拿不到字体时，固定的装饰文字（标题、按钮面、徽章）用节点整图，内容会变的文字保留为文字并在实现清单注明字体回落',
  })
  for (const [id, entry] of candidates) {
    if (anomalies.some(item => item.nodeId === id && item.wholeImage)) continue
    const inside = texts(entry.node).map(item => item.text).join(' ')
    anomalies.push({
      kind: 'custom-font', nodeId: id, name: entry.node.name, block: entry.block,
      detail: '「' + (entry.node.name ?? id) + '」是用专用字体「' + entry.family + '」的短文字「' + inside.slice(0, 24) + '」' + (hasGraphic(entry.node) ? '加图形的组合' : ''),
      fix: '文案固定（标题、按钮面、徽章）时用工作室导出的节点整图实现，文字写进 alt；文案会随数据变化时保留文字',
      wholeImage: 'optional',
    })
  }
  // 七、被完全遮住的图层：同一父节点下，后面有一张不透明的位图把它整个盖住（设计师留在稿里的旧版本）。不用实现，素材也不用登记。
  walk(input.root, node => {
    const siblings = node.children.map(child => child.id ? placedRoot.get(child.id) : undefined)
    const container = node.id ? placedRoot.get(node.id)?.box : undefined
    siblings.forEach((under, index) => {
      if (!under?.box || !under.node.id) return
      const visible = container ? clip(under.box, container) : under.box
      if (!visible) return
      const cover = siblings.slice(index + 1).find(over => over?.box && over.node.tag === 'img' && /\.jpe?g(?:[?#]|$)/i.test(over.node.src ?? '') && over.rotate === undefined && contains(over.box, visible))
      if (!cover) return
      anomalies.push({
        kind: 'occluded', nodeId: under.node.id, name: under.node.name, block: blockOf(under.node.id),
        detail: '「' + (under.node.name ?? under.node.id) + '」被它上面的不透明位图「' + (cover.node.name ?? cover.node.id) + '」（' + cover.node.id + '）完全盖住，稿面上看不到',
        fix: '不用实现，它的素材也不用登记；不要为了通过素材登记把它做成隐藏层',
      })
    })
  })
  // 收尾一：实例内部的蒙版与专用字体组合逐个列出来没有用——MasterGo 不接受对实例内部节点单独截图，
  // 同一个组件用几次就重复几遍。合并成每个实例一条，整图按实例本身出。
  const instanceOf = (id: string) => id.includes('/') ? id.split('/')[0]! : undefined
  const inner = anomalies.filter(anomaly => instanceOf(anomaly.nodeId) && (anomaly.kind === 'mask-lost' || (anomaly.kind === 'custom-font' && anomaly.wholeImage)))
  for (const anomaly of inner) anomalies.splice(anomalies.indexOf(anomaly), 1)
  const byInstance = new Map<string, Anomaly[]>()
  for (const anomaly of inner) byInstance.set(instanceOf(anomaly.nodeId)!, [...(byInstance.get(instanceOf(anomaly.nodeId)!) ?? []), anomaly])
  const custom = (family: string | undefined) => !!family && !systemFont.test(family) && !declared.has(family.toLowerCase())
  for (const [instanceId, items] of byInstance) {
    if (anomalies.some(anomaly => anomaly.nodeId === instanceId && anomaly.wholeImage)) continue
    const expanded = input.blocks.map(block => block.tree && find(block.tree, instanceId)).find(Boolean)
    const node = expanded ?? find(input.root, instanceId)
    const inside = expanded ? texts(expanded) : []
    const hasMask = items.some(item => item.kind === 'mask-lost')
    const sample = [...new Set(inside.map(item => item.text))].slice(0, 5).join('、')
    anomalies.push({
      kind: hasMask ? 'mask-lost' : 'custom-font', nodeId: instanceId, name: node?.name, block: blockOf(instanceId),
      detail: '组件实例「' + (node?.name ?? instanceId) + '」内部有' + (hasMask ? '蒙版（形状与填充没有导出）' : '') + (hasMask && inside.some(item => custom(item.family)) ? '和' : '') + (inside.some(item => custom(item.family)) ? '专用字体文字（' + sample + '）' : '') + '，用 div 逐层拼出来和稿面对不上',
      fix: inside.length && inside.every(item => custom(item.family)) ? '图形与文案固定时用工作室导出的实例整图实现，文字写进 alt；文案会随数据变化时保留文字、其余图形用整图铺底' : '形状规则时用 overflow-hidden 加圆角还原裁切，底色对照区块预览图补上；实例里的正文保留为文字',
      ...(inside.every(item => custom(item.family)) ? { wholeImage: inside.length ? 'optional' as const : 'recommended' as const } : {}),
    })
  }
  // 收尾二：外层已经整体出图的，里面嵌套的蒙版与装饰组合不再单列。
  const ancestry = new Map<string, string[]>()
  const record = (tree: DesignNode) => walk(tree, (node, _parent, ancestors) => { if (node.id && !ancestry.has(node.id)) ancestry.set(node.id, ancestors.filter(ancestor => ancestor.id).map(ancestor => ancestor.id!)) })
  for (const block of input.blocks) if (block.tree) record(block.tree)
  const rootAncestry = new Map<string, string[]>()
  walk(input.root, (node, _parent, ancestors) => { if (node.id) rootAncestry.set(node.id, ancestors.filter(ancestor => ancestor.id).map(ancestor => ancestor.id!)) })
  const ancestorsOf = (id: string): string[] => {
    const within = ancestry.get(id) ?? [], top = within[0] ?? id
    return [...(rootAncestry.get(top) ?? rootAncestry.get(blockOf(id) ?? '') ?? []), ...within, ...(rootAncestry.get(id) ?? [])]
  }
  const whole = new Set(anomalies.filter(anomaly => anomaly.wholeImage).map(anomaly => anomaly.nodeId))
  for (const anomaly of [...anomalies]) {
    if (anomaly.kind !== 'mask-lost' && !(anomaly.kind === 'custom-font' && anomaly.wholeImage)) continue
    if (ancestorsOf(anomaly.nodeId).some(ancestor => ancestor !== anomaly.nodeId && whole.has(ancestor))) anomalies.splice(anomalies.indexOf(anomaly), 1)
  }
  // 被整图代替或被完全遮住的节点：列出它子树里不必再单独使用的导出素材。
  for (const anomaly of anomalies) {
    if (!anomaly.wholeImage && anomaly.kind !== 'occluded') continue
    const node = input.blocks.map(block => block.tree && find(block.tree, anomaly.nodeId)).find(Boolean) ?? find(input.root, anomaly.nodeId)
    if (!node) continue
    const ids = new Set<string>()
    walk(node, current => { if (current.id) ids.add(current.id) })
    const covers = input.blocks.flatMap(block => block.assets.filter(asset => ids.has(block.nodeId) || (asset.usedBy !== undefined && ids.has(asset.usedBy))).map(asset => asset.path))
    if (covers.length) anomaly.covers = [...new Set(covers)]
  }
  const order: AnomalyKind[] = ['unpositioned', 'misplaced', 'flattened-bitmap', 'mask-lost', 'border-squeeze', 'text-stroke', 'custom-font', 'occluded']
  return anomalies.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
}

const clip = (a: Box, b: Box): Box | undefined => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y; return width > 0 && height > 0 ? { x, y, width, height } : undefined }
const contains = (outer: Box, inner: Box) => outer.x <= inner.x + 1 && outer.y <= inner.y + 1 && outer.x + outer.width >= inner.x + inner.width - 1 && outer.y + outer.height >= inner.y + inner.height - 1

/** 把「另一条通道给出的正确位置」写回设计稿根结构的样式：整页骨架按它摆放，不按导出里写偏或缺失的位置。 */
export function applyPlacementsToTree(root: DesignNode, anomalies: readonly Anomaly[]): void {
  for (const anomaly of anomalies) {
    const node = anomaly.placement && find(root, anomaly.nodeId)
    if (!node || !anomaly.placement) continue
    const kept = (node.style ?? '').split(';').map(part => part.trim()).filter(part => part && !/^(?:position|left|top|right|bottom|transform|transform-origin)\s*:/.test(part))
    node.style = [...kept, 'position: absolute', 'left: ' + anomaly.placement.left + 'px', 'top: ' + anomaly.placement.top + 'px'].join('; ')
    node.left = anomaly.placement.left; node.top = anomaly.placement.top
  }
}

/** 项目样式里用 @font-face 声明过的字体族。只看传入的样式文本。 */
export function declaredFontFamilies(styles: readonly string[]): string[] {
  const families = new Set<string>()
  for (const text of styles) for (const [, body] of text.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = /font-family\s*:\s*([^;]+)/.exec(body!)?.[1]?.replace(/["']/g, '').trim()
    if (family) families.add(family)
  }
  return [...families]
}

function find(root: DesignNode, id: string): DesignNode | undefined {
  if (root.id === id) return root
  for (const child of root.children) { const found = find(child, id); if (found) return found }
  return undefined
}

/**
 * 解析 Magic 的区块清单（getDesignSections 不带 sectionIndex 的结果，JSON 文本）：每个区块带整页绝对坐标。
 * 解析不了或没有区块时返回 undefined，调用方按「没有第二条通道」处理。
 */
export function parseSectionList(text: string): Map<string, Box> | undefined {
  let value: unknown
  try { value = JSON.parse(text.slice(text.indexOf('{'))) } catch (error) { return undefined }
  const sections = (value as { sections?: unknown }).sections
  if (!Array.isArray(sections)) return undefined
  const result = new Map<string, Box>()
  for (const item of sections as Record<string, unknown>[]) {
    const id = typeof item.id === 'string' ? item.id : undefined
    const numbers = [item.x, item.y, item.width, item.height].map(Number)
    if (!id || numbers.some(number => !Number.isFinite(number))) continue
    if (!result.has(id)) result.set(id, { x: numbers[0]!, y: numbers[1]!, width: numbers[2]!, height: numbers[3]! })
  }
  return result.size ? result : undefined
}
