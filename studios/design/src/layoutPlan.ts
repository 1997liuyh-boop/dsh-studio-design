/**
 * 布局推断：设计稿里没开自动布局的容器，子图层全是自由摆放的坐标，导出与规格表里就都是绝对定位。
 * 照着写出来的页面每个元素一组 left / top，内容一变长（换字体、换文案）就压住下面的元素，也不是开发者平时写页面的方式。
 * 这里只看几何关系，把一个容器的子节点分成三类，告诉实现者哪些该进文档流：
 *   1. 图层（layers）：不含文字的图形、图片——背景、边框、角花，保持绝对定位压在容器里；
 *   2. 舞台（stage）：摆在整幅位图（插画）上面的内容——位置跟着画面走，保持绝对定位；
 *   3. 流式内容（flow）：其余含文字的内容，自上而下互不重叠——用文档流、flex、grid 排，间距取相邻两项之差。
 * 纯计算，不依赖浏览器；结果只是建议，位置对不对仍以 compare 的实测为准。
 */
import type { DesignTreeNode } from './designDsl.ts'

/** 一行内容：同一水平带里从左到右互不重叠的几项。 */
export interface LayoutRow { row: string[]; /** 相邻两项的横向间距；全相等时是一个数。 */ gap: number | number[]; /** 第一项左缘到容器左缘的距离。 */ left: number }
/** 互相重叠、排不成行的一组内容：放进一个定高的 relative 盒子里绝对定位。 */
export interface LayoutPile { overlay: string[]; height: number }

export interface LayoutHint {
  /** stack = 自上而下的文档流；row = 一行；grid = 等列的网格；overlay = 整个容器都是叠放（保持绝对定位）。 */
  mode: 'stack' | 'row' | 'grid' | 'overlay'
  /** 进文档流的内容，按排布顺序；一项是节点 ID、一行或一组叠放。 */
  flow?: (string | LayoutRow | LayoutPile)[]
  /** flow 各项上方的纵向间距：第一个数是它到容器顶部（有舞台时是到舞台底部）的距离。 */
  gap?: number[]
  /** flow 里单独成行的各项左缘到容器左缘的距离；全相等时是一个数，等于容器宽度减去它再减去内容宽度时就是居中。 */
  left?: number | number[]
  /** flow 里单独成行的各项都在容器里水平居中：用居中对齐来写，不写 left。 */
  align?: 'center'
  /** 内容底部到容器可见范围底部的距离（容器的下内边距）。 */
  bottom?: number
  /** grid：列数与间距。 */
  columns?: number
  columnGap?: number
  rowGap?: number
  /** 摆在整幅位图上的内容：放进容器顶部一个 height 高的 relative 盒子里绝对定位。 */
  stage?: {
    height: number
    /** 贴着左右边缘的小浮动件（悬浮按钮）：在舞台盒子里绝对定位。 */
    items: string[]
    /** 其余内容照常自上而下排：与容器的 flow / gap / left / align 同义，gap 的第一个数是到舞台顶部的距离。 */
    flow?: (string | LayoutRow | LayoutPile)[]
    gap?: number[]
    left?: number | number[]
    align?: 'center'
    /** flow 里从第几项起贴着舞台底部排（这一项写 margin-top: auto）；前面的项从顶部往下排。 */
    push?: number
    /** 最后一项到舞台底部的距离（舞台的下内边距）。 */
    bottom?: number
    /** 铺满舞台的图层（主视觉图）：写成舞台盒子自己的 background。 */
    backgrounds?: string[]
    /** 落在舞台范围里的其它图层：在舞台盒子里绝对定位。 */
    layers?: string[]
  }
  /** 铺满整个容器的图层（底色、底图、与容器同大的边框图）：写成容器自己的 background，不另起元素、不写定位。 */
  backgrounds?: string[]
  /** 不含文字的图形与图片：保持绝对定位压在容器里（背景、边框、角花），先于内容书写或加负的 z-index。 */
  layers?: string[]
  /** 含文字、但压在主体内容上的小件（搭在面板上沿的标题条、贴在卡片边上的标签）：绝对定位，写在内容后面。 */
  pinned?: string[]
}

/** 判断重叠与对齐时的容差（设计稿像素）。 */
const TOLERANCE = 1.5
const containers = new Set(['frame', 'group', 'instance', 'component'])
const round1 = (value: number) => Math.round(value * 10) / 10
const textual = (node: DesignTreeNode): boolean => node.kind === 'text' || (node.children ?? []).some(textual)
const bottomOf = (node: DesignTreeNode) => node.box.y + node.box.height
const rightOf = (node: DesignTreeNode) => node.box.x + node.box.width
/** 全相等时收成一个数。 */
const uniform = (values: number[]): number | number[] => values.length > 0 && values.every(value => Math.abs(value - values[0]!) <= TOLERANCE) ? values[0]! : values

/** 间距已保留一位小数。只有每一段都相同且非负时，才能用一个 CSS gap 代替。 */
export function commonGap(values: readonly number[]): number | undefined {
  const first = values[0]
  return first !== undefined && first >= 0 && values.every(value => value === first) ? first : undefined
}

/** 一个盒子（设计稿像素）。 */
export interface EdgeFrame { x: number; y: number; width: number; height: number }

/**
 * 定位元素该按哪两条边写：明显贴着容器右边（下边）的按 right（bottom），其余按 left / top。
 * 开发摆悬浮按钮、角上的装饰就是这么写的——元素跟着它贴的那条边走，容器比稿面宽一点、高一点时不会离开那条边；
 * 一律写 left / top 的话，贴右的按钮是「距左 640」，伸出页面右边的装饰是「距左 534」，读不出它贴的是哪边。
 * 只在更靠那一边、离那条边不超过容器这个方向尺寸的 15%、自己又不占容器大半时才换。
 * 骨架、合成出来的背景图、布局方案的文字说明都用这一条，三处写出来的是同一组边。
 * @param box 元素的盒子。
 * @param frame 容器的盒子；宽（高）给 0 表示这个方向的尺寸信不过，这个方向不换。
 * @returns 四个偏移量与两个方向各按哪条边写；不到半像素的偏移（稿面坐标的小数尾巴）归 0。
 */
export function edgeAnchor(box: EdgeFrame, frame: EdgeFrame): { left: number; top: number; right: number; bottom: number; byRight: boolean; byBottom: boolean } {
  const tidy = (value: number) => Math.abs(value) < 0.5 ? 0 : value
  const left = box.x - frame.x, top = box.y - frame.y
  const right = frame.x + frame.width - box.x - box.width, bottom = frame.y + frame.height - box.y - box.height
  const byRight = frame.width > 0 && right < left - 1.5 && right <= frame.width * 0.15 && box.width <= frame.width * 0.6
  const byBottom = frame.height > 0 && bottom < top - 1.5 && bottom <= frame.height * 0.15 && box.height <= frame.height * 0.6
  return { left: tidy(left), top: tidy(top), right: tidy(right), bottom: tidy(bottom), byRight, byBottom }
}

/**
 * 节点实际占到的底边。普通的组不裁切内容，设计数据里它的盒子有时比里面的图层矮一截：
 * 这时以里面内容的底边为准，否则它下面的内容算出来的间距会多出一大段。画板、实例与蒙版组以自己的盒子为准。
 */
export function visibleBox(node: DesignTreeNode): DesignTreeNode['box'] {
  if (node.kind !== 'group' || !node.children?.length || node.children.some(child => child.mask !== undefined)) return node.box
  const bottom = Math.max(bottomOf(node), ...node.children.map(child => { const box = visibleBox(child); return box.y + box.height }))
  return bottom > bottomOf(node) ? { ...node.box, height: round1(bottom - node.box.y) } : node.box
}

/**
 * 缩放过的实例：外框按缩放后的尺寸，里面的子节点却还是原始坐标，内容远远伸出外框。
 * 这种节点里面的几何关系对不上外框，排不了版：整体当一幅图（用节点整图）。
 */
export function distorted(node: DesignTreeNode): boolean {
  // 开了自动布局的容器内容超出，是被裁切的一行（横向滚动的卡片行），不是缩放。
  if (node.kind === 'group' || node.flex || !node.children?.length) return false
  return node.children.filter(textual).some(child => rightOf(child) > rightOf(node) + node.box.width * 0.25 || bottomOf(child) > bottomOf(node) + node.box.height * 0.25)
}

/**
 * 推断一个容器的子节点该怎么排。已经开了自动布局（flex）的容器不用推断；没有文字内容的纯图形组不推断（它整体是一张图）。
 * @param node 设计树节点，box 是整页绝对坐标。
 */
export function inferLayout(node: DesignTreeNode): LayoutHint | undefined {
  if (!containers.has(node.kind) || node.flex || !node.children || node.children.length < 2 || distorted(node)) return undefined
  // 内容项按实际占到的底边参与分带与间距计算。
  const content = node.children.filter(textual).map(child => { const box = visibleBox(child); return box === child.box ? child : { ...child, box } }), layers = node.children.filter(child => !textual(child))
  if (!content.length) return undefined
  // 按纵向位置分带：纵向有交叠的归到同一带。
  const sorted = [...content].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
  const bands: DesignTreeNode[][] = []
  // 只是边缘搭上一点（上一块的装饰压到下一块头上几个像素）不算同一带：那是两块依次排开，间距写成很小的负值即可。
  let bandTop = 0, bandBottom = -Infinity
  for (const item of sorted) {
    const slack = Math.max(TOLERANCE, Math.min(item.box.height, bandBottom - bandTop) * 0.1)
    if (bands.length && item.box.y < bandBottom - slack) { bands[bands.length - 1]!.push(item); bandBottom = Math.max(bandBottom, bottomOf(item)) }
    else { bands.push([item]); bandTop = item.box.y; bandBottom = bottomOf(item) }
  }
  // 一带里几项互相重叠、其中一项占了这一带的大半：它是主体，进文档流；搭在它上面的小件单独钉住，不让整带都退成叠放。
  const pinned: DesignTreeNode[] = []
  for (const [order, band] of bands.entries()) {
    if (band.length < 2 || rowOf(band, node)) continue
    const left = Math.min(...band.map(item => item.box.x)), right = Math.max(...band.map(rightOf)), bandTop = Math.min(...band.map(item => item.box.y)), bottom = Math.max(...band.map(bottomOf))
    const main = band.find(item => item.box.width * item.box.height >= (right - left) * (bottom - bandTop) * 0.6)
    if (!main) continue
    pinned.push(...band.filter(item => item !== main))
    bands[order] = [main]
  }
  // 贴着容器左右边的小悬浮件（侧边的「活动规则」「我的奖品」按钮）：它不是自上而下排的内容，是浮在页面边上的。
  // 把它排进文档流，它就成了「距左 640 的一项」，后面跟着几百像素的空白；钉住，交给定位去贴边。
  // 只认单独占一带的：宽不到容器的两成、不是一段文字、贴着（或伸出）左右边；上下相邻的内容里没有和它贴同一条边的。
  {
    const edge = Math.min(node.box.width * 0.02, 12)
    const side = (item: DesignTreeNode): 'left' | 'right' | undefined => item.kind === 'text' || item.box.width > node.box.width * 0.2 || item.box.height > node.box.width * 0.4 ? undefined
      : rightOf(node) - rightOf(item) <= edge ? 'right' : item.box.x - node.box.x <= edge ? 'left' : undefined
    const hugging = bands.map(band => band.length === 1 ? side(band[0]!) : undefined)
    const solid = bands.filter((_band, order) => !hugging[order]).length
    // 相邻的内容和它贴同一条边（卡片里顶格的小标签，下面的标题也顶格）：那是一列左对齐的内容，不是悬浮件。通栏的内容两边都贴，不算。
    const shares = (order: number, edgeSide: 'left' | 'right') => [order - 1, order + 1].some(other => {
      for (let at = other; at >= 0 && at < bands.length; at += other < order ? -1 : 1) {
        if (hugging[at]) continue
        const left = Math.min(...bands[at]!.map(item => item.box.x)), right = Math.max(...bands[at]!.map(rightOf))
        if (right - left >= node.box.width * 0.96) return false
        return edgeSide === 'left' ? left - node.box.x <= edge : rightOf(node) - right <= edge
      }
      return false
    })
    if (solid >= 1 && node.box.width >= 600) for (let order = bands.length - 1; order >= 0; order--) {
      const edgeSide = hugging[order]
      if (!edgeSide || shares(order, edgeSide)) continue
      pinned.push(bands[order]![0]!)
      bands.splice(order, 1); hugging.splice(order, 1)
    }
  }
  // 舞台：通栏位图上面、完全落在位图范围里的开头几带，位置跟着画面走。
  const backdrops = layers.filter(layer => layer.kind === 'image' && layer.box.width >= node.box.width * 0.9)
  const backdropBottom = backdrops.length ? Math.max(...backdrops.map(bottomOf)) : -Infinity
  let staged = 0
  while (staged < bands.length && Math.max(...bands[staged]!.map(bottomOf)) <= backdropBottom + TOLERANCE) staged += 1
  // 内容把位图占了大半（带底纹的面板）：位图只是背景，内容照常进文档流。只有零散摆在大幅画面上的内容才算舞台。
  if (staged) {
    const covered = bands.slice(0, staged).reduce((sum, band) => sum + Math.max(...band.map(bottomOf)) - Math.min(...band.map(item => item.box.y)), 0)
    if (covered >= (Math.min(backdropBottom, Math.max(bottomOf(node), ...content.map(bottomOf))) - node.box.y) * 0.5) staged = 0
  }
  const stageItems = bands.slice(0, staged).flat(), flowing = bands.slice(staged)
  const pinnedIds = pinned.map(item => item.id), extras = { ...(pinnedIds.length ? { pinned: pinnedIds } : {}) }
  // 铺满容器的图层是容器自己的背景，不算要定位的图层。
  const fills = (layer: DesignTreeNode, x: number, y: number, width: number, height: number) => Math.abs(layer.box.x - x) <= width * 0.04 && layer.box.width >= width * 0.92 && layer.box.width <= width * 1.08 && layer.box.y <= y + height * 0.04 && bottomOf(layer) >= y + height * 0.92
  const ownBox = visibleBox(node)
  // 没有完全铺满、但横竖都跨了容器大半的（内缩几个像素的边框、面板底图）同样是背景：写成 background 时按它自己的位置与尺寸铺。
  const spans = (layer: DesignTreeNode, x: number, y: number, width: number, height: number) => layer.box.x >= x - width * 0.04 && rightOf(layer) <= x + width * 1.04 && layer.box.y >= y - height * 0.04 && bottomOf(layer) <= y + height * 1.04 && layer.box.width >= width * 0.8 && layer.box.height >= height * 0.6
  const backgroundIds = layers.filter(layer => fills(layer, ownBox.x, ownBox.y, ownBox.width, ownBox.height) || spans(layer, ownBox.x, ownBox.y, ownBox.width, ownBox.height)).map(layer => layer.id)
  let layerIds = layers.map(layer => layer.id).filter(id => !backgroundIds.includes(id))
  const dressed = (mode: 'overlay'): LayoutHint => ({ mode, ...(backgroundIds.length ? { backgrounds: backgroundIds } : {}), ...(layerIds.length ? { layers: layerIds } : {}) })
  const hint: LayoutHint = { mode: 'overlay' }
  if (!flowing.length) {
    // 所有内容都压在位图上：整个容器保持叠放。只有一带且排得成一行时，仍然可以用一行来排。
    if (bands.length !== 1 || bands[0]!.length < 2 || !rowOf(bands[0]!, node)) return dressed('overlay')
  }
  const top = node.box.y, flowTop = staged && flowing.length ? flowing[0]![0]!.box.y : top
  if (staged && flowing.length) {
    // 舞台范围里的图层归舞台：铺满舞台的是它的背景，其余在舞台里定位；它们不再算整个容器的图层。
    const height = round1(flowTop - top), inStage = layers.filter(layer => !backgroundIds.includes(layer.id) && layer.box.y + layer.box.height / 2 < flowTop)
    const stageBackgrounds = inStage.filter(layer => fills(layer, node.box.x, top, node.box.width, height)).map(layer => layer.id), stageLayers = inStage.map(layer => layer.id).filter(id => !stageBackgrounds.includes(id))
    // 舞台里的内容也照常排版：只有贴着左右边缘的小件（悬浮按钮）定位，其余分带自上而下排；中间隔着一大段画面时，后面那组贴底。
    const stageBands = bands.slice(0, staged), floats: DesignTreeNode[] = []
    const hugging = (item: DesignTreeNode) => item.box.width <= node.box.width * 0.2 && (rightOf(item) >= rightOf(node) - node.box.width * 0.02 || item.box.x <= node.box.x + node.box.width * 0.02)
    const kept = stageBands.map(band => band.filter(item => { const mates = band.filter(other => other !== item); const floating = hugging(item) && (!mates.length || item.box.height >= Math.max(...mates.map(other => other.box.height)) * 1.5); if (floating) floats.push(item); return !floating })).filter(band => band.length)
    const arranged = arrange(kept, node, top)
    const largest = arranged.gap.length ? arranged.gap.indexOf(Math.max(...arranged.gap)) : -1
    hint.stage = {
      height, items: floats.map(item => item.id),
      ...(arranged.flow.length ? { flow: arranged.flow, gap: arranged.gap, ...(arranged.align ? { align: arranged.align } : arranged.left !== undefined ? { left: arranged.left } : {}), bottom: round1(Math.max(0, flowTop - arranged.end)), ...(largest >= 0 && arranged.gap[largest]! >= height * 0.3 ? { push: largest } : {}) } : {}),
      ...(stageBackgrounds.length ? { backgrounds: stageBackgrounds } : {}), ...(stageLayers.length ? { layers: stageLayers } : {}),
    }
    layerIds = layerIds.filter(id => !inStage.some(layer => layer.id === id))
  }
  const rows = (flowing.length ? flowing : bands).map(band => band.length === 1 ? band[0]! : rowOf(band, node) ?? pileOf(band))
  // 排得进文档流的一项都没有（只剩互相重叠的一组）：整个容器按叠放处理。
  if (!hint.stage && rows.every(item => 'overlay' in item)) return dressed('overlay')
  // 各带上方的间距：第一带到容器顶部（或舞台底部），其余到上一带底部。
  const used = flowing.length ? flowing : bands
  const gaps: number[] = []
  let previousBottom = staged && flowing.length ? flowTop : top
  for (const band of used) { gaps.push(round1(Math.min(...band.map(item => item.box.y)) - previousBottom)); previousBottom = Math.max(...band.map(bottomOf)) }
  hint.flow = rows.map(item => 'id' in item ? item.id : item)
  hint.gap = gaps
  const singles = rows.filter((item): item is DesignTreeNode => 'id' in item)
  const centre = node.box.x + node.box.width / 2
  if (singles.length && singles.every(item => Math.abs(item.box.x + item.box.width / 2 - centre) <= TOLERANCE)) hint.align = 'center'
  else if (singles.length) hint.left = uniform(singles.map(item => round1(item.box.x - node.box.x)))
  // 蒙版组例外：被裁切的图层（比面板大一圈的底纹图）不算可见范围，以组自己的盒子与内容为准。
  // 只有普通的组不裁切内容（它的盒子有时比里面的图层小）；画板、实例与蒙版组以自己的盒子为准，伸出去的图层是被裁掉的。
  const masked = node.children.some(child => child.mask !== undefined)
  const extentBottom = Math.max(bottomOf(node), ...(node.kind === 'group' && !masked ? node.children : []).map(child => { const box = visibleBox(child); return box.y + box.height }))
  hint.bottom = round1(Math.max(0, extentBottom - previousBottom))
  if (backgroundIds.length) hint.backgrounds = backgroundIds
  if (layerIds.length) hint.layers = layerIds
  Object.assign(hint, extras)
  const grid = gridOf(used)
  if (grid) { hint.mode = 'grid'; hint.columns = grid.columns; hint.columnGap = grid.columnGap; hint.rowGap = grid.rowGap; hint.flow = used.flat().map(item => item.id); hint.gap = [gaps[0]!]; hint.left = round1(used[0]![0]!.box.x - node.box.x) }
  else hint.mode = rows.length === 1 && 'row' in rows[0]! ? 'row' : 'stack'
  return hint
}

/**
 * 压在面板上的内容归进面板。设计师常把一段说明文字、几张卡片和面板放成同级：面板里空出一截，内容摆在那截空白上。
 * 照图层关系写，这些内容只能绝对定位在面板上面、面板里用一大段间距给它们留位置——文字多一行就压到下面的内容。
 * 这里把这样的同级项改挂到面板下面，让它们成为面板自上而下的内容里的几项。
 * 只在不会把面板的排布弄乱时才挂：内容完全落在面板里；挂进去之后各自单独占一带，或几项自己排成一行；
 * 面板原来的各项（单独的、成行的、叠放的、钉住的、图层）都和原来一样。伸出面板的角标、压着面板内容的徽章不满足，照旧钉住。
 * 同一块面板上的几项一起判断：并排的两张卡要么一起进去成一行，要么都不动，不把一行拆散。
 * @param skip 不参与的节点：整个用一张节点整图实现的（它里面不再排版，挂进去的内容会丢）。
 * @returns 改挂了哪些节点。直接改传入的树（children 与 parent）；盒子是整页坐标，不用动。
 */
export function adoptOverlays(root: DesignTreeNode, skip: ReadonlySet<string> = new Set()): { node: string; from: string; into: string }[] {
  const moved: { node: string; from: string; into: string }[] = []
  const within = (inner: DesignTreeNode, outer: DesignTreeNode) => inner.box.x >= outer.box.x - TOLERANCE && inner.box.y >= outer.box.y - TOLERANCE && rightOf(inner) <= rightOf(outer) + TOLERANCE && bottomOf(inner) <= bottomOf(outer) + TOLERANCE
  // 蒙版按同级先后裁切、旋转过的盒子只是外接矩形：都不动。
  const steady = (node: DesignTreeNode) => !node.rotate && !skip.has(node.id) && !(node.children ?? []).some(child => child.mask !== undefined)
  const keyOf = (item: string | LayoutRow | LayoutPile) => typeof item === 'string' ? item : 'row' in item ? 'row:' + item.row.join(',') : 'pile:' + item.overlay.join(',')
  // 纵向交叠超过较矮那项的一半：算同一排的。
  const sameBand = (a: DesignTreeNode, b: DesignTreeNode) => Math.min(bottomOf(a), bottomOf(b)) - Math.max(a.box.y, b.box.y) > Math.min(a.box.height, b.box.height) * 0.5
  const fits = (host: DesignTreeNode, guests: readonly DesignTreeNode[]): boolean => {
    const before = inferLayout(host)
    if (before?.mode !== 'stack' || before.stage || !before.flow) return false
    const after = inferLayout({ ...host, children: [...host.children!, ...guests] })
    if (after?.mode !== 'stack' || after.stage || !after.flow) return false
    if ((after.pinned ?? []).length !== (before.pinned ?? []).length || (after.layers ?? []).length !== (before.layers ?? []).length) return false
    const old = new Set(before.flow.map(keyOf)), kept = after.flow.filter(item => old.has(keyOf(item))).length
    if (kept !== before.flow.length) return false
    // 新出现的只能是挂进来的内容自己：单独一项，或它们之间排成的一行。
    const ids = new Set(guests.map(guest => guest.id)), placed = new Set<string>()
    for (const item of after.flow) {
      if (old.has(keyOf(item))) continue
      const members = typeof item === 'string' ? [item] : 'row' in item ? item.row : undefined
      if (!members || !members.every(id => ids.has(id))) return false
      for (const id of members) placed.add(id)
    }
    return placed.size === ids.size
  }
  const visit = (node: DesignTreeNode) => {
    const hint = node.children?.length && steady(node) ? inferLayout(node) : undefined
    if (hint?.mode === 'stack' && !hint.stage && hint.pinned?.length) {
      const byId: Map<string, DesignTreeNode> = new Map(node.children!.map(child => [child.id, child] as const))
      const pinned = hint.pinned.map(id => byId.get(id)).filter((item): item is DesignTreeNode => !!item)
      const taken = new Set<DesignTreeNode>()
      for (const entry of hint.flow ?? []) {
        const host = typeof entry === 'string' ? byId.get(entry) : undefined
        if (!host || !containers.has(host.kind) || host.flex || !host.children?.length || !steady(host)) continue
        const candidates = pinned.filter(guest => !taken.has(guest) && !guest.rotate && textual(guest) && within(guest, host)).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
        if (!candidates.length) continue
        let chosen = fits(host, candidates) ? candidates : candidates.reduce<DesignTreeNode[]>((list, guest) => fits(host, [...list, guest]) ? [...list, guest] : list, [])
        // 同一排里还有留在外面的（伸出面板的、挂不进去的）：这一排都不动。
        for (let changed = true; changed && chosen.length;) {
          const left = pinned.filter(item => !chosen.includes(item) && !taken.has(item))
          const next = chosen.filter(guest => !left.some(item => sameBand(item, guest)))
          changed = next.length !== chosen.length
          chosen = changed && next.length && !fits(host, next) ? [] : next
        }
        if (!chosen.length) continue
        host.children = [...host.children, ...chosen]
        for (const guest of chosen) { taken.add(guest); guest.parent = host.id; moved.push({ node: guest.id, from: node.id, into: host.id }) }
      }
      if (taken.size) node.children = node.children!.filter(child => !taken.has(child))
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return moved
}

/** 把几带内容排成自上而下的一列：每带是一项、一行或一组叠放；gap 是各带上方的间距，第一个数从 start 算起。 */
function arrange(bands: readonly (readonly DesignTreeNode[])[], container: DesignTreeNode, start: number): { flow: (string | LayoutRow | LayoutPile)[]; gap: number[]; left?: number | number[]; align?: 'center'; end: number } {
  const rows = bands.map(band => band.length === 1 ? band[0]! : rowOf(band, container) ?? pileOf(band))
  const gap: number[] = []
  let end = start
  for (const band of bands) { gap.push(round1(Math.min(...band.map(item => item.box.y)) - end)); end = Math.max(...band.map(bottomOf)) }
  const singles = rows.filter((item): item is DesignTreeNode => 'id' in item), centre = container.box.x + container.box.width / 2
  const centred = singles.length > 0 && singles.every(item => Math.abs(item.box.x + item.box.width / 2 - centre) <= TOLERANCE)
  return { flow: rows.map(item => 'id' in item ? item.id : item), gap, ...(centred ? { align: 'center' as const } : singles.length ? { left: uniform(singles.map(item => round1(item.box.x - container.box.x))) } : {}), end }
}

/**
 * 稿面的自动布局是「纵向 flex，里面每一行又是横向 flex」，各行列数相同、各列对齐：等价于一个网格。
 * 返回列数、间距与平铺后的子项；写成 grid 可以少一层行容器。
 */
export function gridOfFlex(node: DesignTreeNode): { columns: number; columnGap: number; rowGap: number; items: string[] } | undefined {
  const direction = (target: DesignTreeNode) => target.flex ? (target.flex.flexDirection === 'column' ? 'column' : 'row') : undefined
  const rows = [...node.children ?? []].sort((a, b) => a.box.y - b.box.y)
  if (direction(node) !== 'column' || rows.length < 2 || rows.some(row => direction(row) !== 'row' || (row.children?.length ?? 0) < 2 || row.children!.length !== rows[0]!.children!.length)) return undefined
  const cells = rows.map(row => [...row.children!].sort((a, b) => a.box.x - b.box.x))
  // 行容器本身有留白时，拍平会丢失这些留白。
  if (rows.some((row, i) => {
    const first = cells[i]![0]!.box
    return round1(first.x - row.box.x) !== 0 || round1(first.y - row.box.y) !== 0 || round1(first.height - row.box.height) !== 0
  })) return undefined
  const grid = gridOf(cells)
  return grid && { ...grid, items: cells.flat().map(cell => cell.id) }
}

/** 同一带里的几项从左到右互不重叠时，排成一行。 */
function rowOf(band: readonly DesignTreeNode[], container: DesignTreeNode): LayoutRow | undefined {
  const ordered = [...band].sort((a, b) => a.box.x - b.box.x)
  const gaps: number[] = []
  for (let index = 1; index < ordered.length; index++) {
    const gap = ordered[index]!.box.x - rightOf(ordered[index - 1]!)
    if (gap < -TOLERANCE) return undefined
    gaps.push(round1(gap))
  }
  return { row: ordered.map(item => item.id), gap: commonGap(gaps) ?? gaps, left: round1(ordered[0]!.box.x - container.box.x) }
}

/** 互相重叠的一带：定高盒子里绝对定位。 */
function pileOf(band: readonly DesignTreeNode[]): LayoutPile {
  return { overlay: band.map(item => item.id), height: round1(Math.max(...band.map(bottomOf)) - Math.min(...band.map(item => item.box.y))) }
}

/** 只有同一个网格能复现全部卡片边界时才合并，否则逐行保留各自的间距。 */
function gridOf(bands: readonly (readonly DesignTreeNode[])[]): { columns: number; columnGap: number; rowGap: number } | undefined {
  if (bands.length < 2 || bands[0]!.length < 2 || bands.some(band => band.length !== bands[0]!.length)) return undefined
  const first = bands[0]!
  for (const row of bands) {
    for (const [index, { box }] of row.entries()) {
      const column = first[index]!.box, line = row[0]!.box
      if (round1(box.x - column.x) || round1(box.width - column.width) || round1(box.y - line.y) || round1(box.height - line.height)) return undefined
    }
  }
  const columnGap = commonGap(first.slice(1).map((cell, i) => round1(cell.box.x - rightOf(first[i]!))))
  const rowGap = commonGap(bands.slice(1).map((row, i) => round1(row[0]!.box.y - bottomOf(bands[i]![0]!))))
  if (columnGap === undefined || rowGap === undefined) return undefined
  return { columns: first.length, columnGap, rowGap }
}

/**
 * 自动布局容器里不随排布走的子项：它压在别的子项上面（轮播上的左右箭头、卡片角上的标记），稿面里是「忽略自动布局」的绝对定位。
 * 按面积从大到小认：与已经认下的子项重叠了自己三成以上面积的，就是悬浮的。
 * 给了容器的盒子时再认一种：起点在容器起始边之外、又搭在别的子项上的（轮播两侧骑在边上的箭头）——
 * 排布里的子项不可能排到容器起始边前面去；比容器还大的子项（居中溢出）不算。
 */
export function floatingInFlex<T>(children: readonly T[], boxOf: (child: T) => { x: number; y: number; width: number; height: number } | undefined, container?: { x: number; y: number; width: number; height: number }): Set<T> {
  const floating = new Set<T>(), kept: { x: number; y: number; width: number; height: number }[] = []
  if (children.length < 2) return floating
  // 垫底的装饰：把容器整个盖住、起点还在容器起始边之外（比容器大一圈的底纹、光晕）。它不可能是排布里的一项。
  const backdrop = (box: { x: number; y: number; width: number; height: number }) => !!container && box.x <= container.x + 2 && box.y <= container.y + 2 && box.x + box.width >= container.x + container.width - 2 && box.y + box.height >= container.y + container.height - 2 && (box.x < container.x - 2 || box.y < container.y - 2)
  for (const child of [...children].sort((a, b) => { const p = boxOf(a), q = boxOf(b); return (q ? q.width * q.height : 0) - (p ? p.width * p.height : 0) })) {
    const box = boxOf(child)
    if (!box || box.width <= 0 || box.height <= 0) continue
    if (backdrop(box)) { floating.add(child); continue }
    const covered = kept.some(other => Math.max(0, Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x)) * Math.max(0, Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y)) >= box.width * box.height * 0.3)
    const touches = kept.some(other => Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x) > 0 && Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y) > 0)
    const astride = !!container && touches && ((box.x < container.x - 2 && box.width < container.width) || (box.y < container.y - 2 && box.height < container.height))
    if (covered || astride) floating.add(child); else kept.push(box)
  }
  return floating
}

/** 精简设计树（design-tree.json）里的节点：只声明这里用到的字段。box 是 [相对父节点的 x, y, 宽, 高]。 */
export interface PlannedNode { id: string; name?: string; alias?: string; box?: number[]; flex?: unknown; layout?: LayoutHint; children?: PlannedNode[] }
/** 一个容器里应当进文档流的子节点。certain = 稿面自己开了自动布局；否则是工作室按几何关系推断的。 */
export interface FlowGroup { parent: string; name: string; ids: string[]; certain: boolean }

/** 从精简设计树里列出每个容器应当进文档流的子节点，供比对时核对「是不是被写成了绝对定位」。 */
export function flowGroups(root: PlannedNode): FlowGroup[] {
  const groups: FlowGroup[] = []
  const visit = (node: PlannedNode) => {
    const name = node.alias ?? node.name ?? node.id
    if (node.flex && node.children?.length) {
      // 压在别的子项上的悬浮件不算：它在稿面里就是绝对定位。
      const floating = floatingInFlex(node.children, child => child.box && child.box.length >= 4 ? { x: child.box[0]!, y: child.box[1]!, width: child.box[2]!, height: child.box[3]! } : undefined, node.box && node.box.length >= 4 ? { x: 0, y: 0, width: node.box[2]!, height: node.box[3]! } : undefined)
      const ids = node.children.filter(child => !floating.has(child)).map(child => child.id)
      if (ids.length) groups.push({ parent: node.id, name, ids, certain: true })
    }
    else if (node.layout && node.layout.mode !== 'overlay') {
      // 主视觉里照常排布的内容（标题、贴底的操作区）同样应当在文档流里，只有它的悬浮件才定位。
      const ids = [...(node.layout.stage?.flow ?? []), ...(node.layout.flow ?? [])].flatMap(item => typeof item === 'string' ? [item] : 'row' in item ? item.row : [])
      // 推断出的流式内容只有一项时（按钮里的一行字、胶囊里的标签）不列：单独一项用哪种方式摆都说得过去，报出来只是噪音。
      if (ids.length >= 2) groups.push({ parent: node.id, name, ids, certain: false })
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return groups
}

/** 整棵树的布局概况：各类容器的数量，写进预读摘要，让实现者一眼看出这张稿子该以哪种方式为主。 */
export function layoutCensus(root: DesignTreeNode): { flex: number; stack: number; row: number; grid: number; overlay: number } {
  const census = { flex: 0, stack: 0, row: 0, grid: 0, overlay: 0 }
  const visit = (node: DesignTreeNode) => {
    if (node.flex) census.flex += 1
    else { const hint = inferLayout(node); if (hint) census[hint.mode] += 1 }
    for (const child of node.children ?? []) visit(child)
  }
  visit(root)
  return census
}
