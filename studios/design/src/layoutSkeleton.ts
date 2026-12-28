/**
 * 页面骨架：把布局方案直接写成可用的页面结构代码。
 * 只给文字版的方案不够——实现者（尤其是习惯「照着 HTML 转写」的模型）会绕开它，去转写导出的 HTML，
 * 结果满页是行内样式、写死的宽高与绝对定位。这里由工作室照同一份方案生成结构：
 *   · 排布：稿面的自动布局写 flex，推断出的流式内容写纵向 flex 加间距，等列多行写 grid，
 *     只有图层、悬浮件、钉住的小件与叠放组才定位；
 *   · 尺寸：文字不写宽高；随内容走的容器不写高度；撑满父容器的不写宽度，左右留白相同的写成父容器的内边距；
 *     只有图片、图形、主视觉盒子与叠放组才定宽高；
 *   · 内容：文字、字号行高字重颜色、底色圆角描边照设计数据写，图片指向导出的素材。
 * 同一棵元素树有两种写法：预览用的 HTML（行内样式、px，浏览器里可以直接量与截图）与交给项目的 Vue 模板（Tailwind 类、任务单位）。
 * 纯计算，不依赖浏览器与文件系统。
 */
import type { DesignTreeNode } from './designDsl.ts'
import { boxLoose, boxOvertall, boxOverwide, flexChildren, flexFloating, flexOf, planOf, settle, textual } from './layoutDocument.ts'
import { commonGap, distorted, edgeAnchor, gridOfFlex, visibleBox, type EdgeFrame, type LayoutHint, type LayoutPile, type LayoutRow } from './layoutPlan.ts'

/** 一条样式声明；长度一律是设计稿像素（带 px）。 */
type Decl = [property: string, value: string]
export interface SkeletonElement {
  tag: string
  /** 设计稿节点 ID；包装用的中间层没有。 */
  id?: string
  name?: string
  decls: Decl[]
  attrs?: Record<string, string>
  text?: string
  /** 这个元素是一张图形（位图、矢量）：哪怕还没有导出文件、只画出了一个盒子。合成装饰背景时靠它认出「这一组里有图」。 */
  graphic?: true
  children: SkeletonElement[]
}
export interface SkeletonContext {
  /** 视觉核对通过的等宽子项可随容器伸缩。 */
  flexibleRows?: ReadonlySet<string>
  /** 节点 ID → 导出的图形 / 位图文件（项目内相对路径）。 */
  assets: ReadonlyMap<string, string>
  /** 节点 ID → 工作室导出的节点整图。 */
  whole: ReadonlyMap<string, string>
  /** 节点 ID → 整图比节点盒子大出来的部分（盒子外的光晕、投影）：图片按自己的范围画，盒子的位置不变。 */
  bleed?: ReadonlyMap<string, { left: number; top: number; right: number; bottom: number }>
  /** 位图文件已经是裁切、旋转之后的可见区（导出时压平了）的节点：按外接矩形摆放，不再用 CSS 旋转。其余带旋转的位图是没转过的原图，要由 CSS 来转。 */
  flattened?: ReadonlySet<string>
  names?: ReadonlyMap<string, string>
  /**
   * 骨架画不出来的节点：scaled = 缩放过的实例（里面的坐标与字号还是原始大小，照着排是一堆放大了几倍的内容），
   * no-file = 没有导出文件的图形（设计数据把一组图层并成了一个矢量节点，导出里却没有对应的图形文件）。
   * 预读拿这份名单去补节点整图，再生成一遍骨架。
   */
  undrawn?: (node: DesignTreeNode, reason: 'scaled' | 'no-file') => void
}

const round1 = (value: number) => Math.round(value * 10) / 10
const px = (value: number) => round1(value) + 'px'
const NEAR = 1.5
/** 定高的容器里内容多出这么多以内，算「多出一点」：照定的高度写。 */
const OVERFULL = 8
type Frame = EdgeFrame
const near = (a: number, b: number) => Math.abs(a - b) <= NEAR
const lengthOf = (value: unknown): number | undefined => { const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? '')); return Number.isFinite(parsed) ? parsed : undefined }

/**
 * 稿面的字体写成 font-family：稿面字体放最前，后面跟同类的系统字体兜底。
 * 骨架不写字体的话，页面用的是项目（或浏览器）的默认字体，字宽、字形都和稿面不一样；
 * 写上之后，装了这款字体的设备（苹方、SF 在苹果设备上都有）显示得和稿面一致，专用字体等项目补上字体文件就生效。
 */
export function fontStack(family: string): string {
  const name = family.trim()
  const fallbacks = /^(?:san francisco|sf[ -]|\.sf)/i.test(name) ? ['-apple-system', 'BlinkMacSystemFont', 'Helvetica Neue', 'Arial', 'sans-serif']
    : /^pingfang ?(?:hk|tc|mo)/i.test(name) ? ['PingFang TC', 'Microsoft JhengHei', 'sans-serif']
      : ['PingFang SC', 'Microsoft YaHei', 'sans-serif']
  // 通用字体关键字与系统字体关键字不加引号（加了引号就成了一个不存在的字体名），其余一律加。
  const quoted = (value: string) => /^(?:sans-serif|serif|monospace|system-ui|-apple-system|BlinkMacSystemFont|Arial)$/i.test(value) ? value : "'" + value.replace(/['"]/g, '') + "'"
  return [name, ...fallbacks].filter((value, order, list) => list.findIndex(other => other.toLowerCase() === value.toLowerCase()) === order).map(quoted).join(', ')
}

/** 节点自己的外观：底色、圆角、描边、阴影、不透明度、旋转。 */
function paint(node: DesignTreeNode): Decl[] {
  const decls: Decl[] = []
  if (node.fill) decls.push(['background', node.fill])
  if (node.radius && node.radius !== '0px') decls.push(['border-radius', node.radius])
  else if (node.ellipse) decls.push(['border-radius', '50%'])
  const shadows = (node.effects ?? []).map(effect => effect.replace(/^box-shadow:\s*/, '').replace(/;\s*$/, '')).filter(Boolean)
  // 稿面的描边不占布局：内描边画成内阴影，外描边与居中描边画成 outline。
  if (node.stroke?.color && node.stroke.width > 0) {
    if (node.stroke.align === 'inside' && !node.stroke.dashed) shadows.unshift('inset 0 0 0 ' + px(node.stroke.width) + ' ' + node.stroke.color)
    else decls.push(['outline', px(node.stroke.width) + ' ' + (node.stroke.dashed ? 'dashed' : 'solid') + ' ' + node.stroke.color], ...(node.stroke.align === 'inside' ? [['outline-offset', px(-node.stroke.width)] as Decl] : []))
  }
  if (shadows.length) decls.push(['box-shadow', shadows.join(', ')])
  if (node.opacity !== undefined && node.opacity < 1) decls.push(['opacity', String(node.opacity)])
  if (node.blend && node.blend !== 'normal') decls.push(['mix-blend-mode', node.blend])
  if (node.rotate) decls.push(['transform', 'rotate(' + node.rotate + 'deg)'])
  return decls
}

/**
 * 蒙版组：蒙版形状决定裁切与底色，它自己不出元素。蒙版的圆角（椭圆是 50%）、描边与阴影也算这一组的外观。
 * 组里只有蒙版、没有被它裁切的内容时（状态栏里被掏空的时间框）：蒙版没有东西可裁，底色不画，否则会盖住叠在上面的文字。
 */
function masking(node: DesignTreeNode): { decls: Decl[]; mask?: DesignTreeNode } {
  const mask = (node.children ?? []).find(child => child.mask !== undefined)
  if (!mask) return { decls: [] }
  if ((node.children ?? []).length === 1) return { mask, decls: [] }
  const look: Decl[] = []
  if (mask.fill) look.push(['background', mask.fill])
  if (mask.radius && mask.radius !== '0px') look.push(['border-radius', mask.radius])
  else if (mask.ellipse) look.push(['border-radius', '50%'])
  // 蒙版的描边盖在被裁的内容上面（头像外圈）：内阴影会被内容挡住，写成向内偏移的 outline。
  if (mask.stroke?.color && mask.stroke.width > 0) look.push(['outline', px(mask.stroke.width) + ' solid ' + mask.stroke.color], ['outline-offset', px(mask.stroke.align === 'inside' ? -mask.stroke.width : mask.stroke.align === 'center' ? -mask.stroke.width / 2 : 0)])
  const shadows = (mask.effects ?? []).map(effect => effect.replace(/^box-shadow:\s*/, '').replace(/;\s*$/, '')).filter(Boolean)
  if (shadows.length) look.push(['box-shadow', shadows.join(', ')])
  return { mask, decls: [['overflow', 'hidden'], ...look] }
}

/**
 * 把设计树按布局方案写成元素树。
 * @param root 设计树根节点（box 是整页绝对坐标）。
 */
export function buildSkeleton(root: DesignTreeNode, context: SkeletonContext): SkeletonElement {
  const byId = new Map<string, DesignTreeNode>()
  const index = (node: DesignTreeNode) => { byId.set(node.id, node); for (const child of node.children ?? []) index(child) }
  index(root)
  // 整页用得最多的字体写在页面根上，文字默认继承；只有用了别的字体的文字才自己写。
  const familyUse = new Map<string, number>()
  for (const node of byId.values()) for (const run of node.kind === 'text' ? node.runs ?? [] : []) if (run.family) familyUse.set(run.family, (familyUse.get(run.family) ?? 0) + Math.max(1, run.text.length))
  const baseFamily = [...familyUse].sort((a, b) => b[1] - a[1])[0]?.[0]
  /**
   * 定位元素的位置：贴着容器右边（下边）的写 right（bottom），其余写 left / top，判定见 edgeAnchor。
   * frame 的宽（高）给 0 表示这个方向的尺寸信不过，不换边。
   */
  const at = (node: DesignTreeNode, frame: Frame): Decl[] => {
    const edge = edgeAnchor(node.box, frame)
    return [['position', 'absolute'], edge.byRight ? ['right', px(edge.right)] : ['left', px(edge.left)], edge.byBottom ? ['bottom', px(edge.bottom)] : ['top', px(edge.top)]]
  }
  const labelOf = (node: DesignTreeNode) => context.names?.get(node.id) ?? node.name
  const element = (node: DesignTreeNode, tag: string, decls: Decl[], children: SkeletonElement[] = []): SkeletonElement => ({ tag, id: node.id, name: labelOf(node), decls, ...(node.kind === 'image' || node.kind === 'vector' ? { graphic: true as const } : {}), children })
  // 整图带着盒子外的特效：盒子照旧占位（位置、尺寸都是节点的），图片绝对定位在里面、向四边伸出去，不挤周围的内容。
  const bled = (node: DesignTreeNode, path: string, placement: Decl[], bleed: { left: number; top: number; right: number; bottom: number }): SkeletonElement => {
    const positioned = placement.some(([property, value]) => property === 'position' && value === 'absolute')
    const frame: Decl[] = [...placement.filter(([property, value]) => !(property === 'flex' && value === '1')), ...(positioned ? [] : [['position', 'relative'] as Decl]), ['width', px(node.box.width)], ['height', px(node.box.height)], ...(positioned || placement.some(([property]) => property === 'flex') ? [] : [['flex', 'none'] as Decl])]
    const image: SkeletonElement = { tag: 'img', decls: [['position', 'absolute'], ['left', px(-bleed.left)], ['top', px(-bleed.top)], ['width', px(node.box.width + bleed.left + bleed.right)], ['height', px(node.box.height + bleed.top + bleed.bottom)], ['max-width', 'none']], attrs: { src: '/' + path.replace(/^\/+/, ''), alt: '' }, children: [] }
    return element(node, 'div', frame, [image])
  }
  const picture = (node: DesignTreeNode, path: string, placement: Decl[]): SkeletonElement => context.bleed?.get(node.id) && context.whole.get(node.id) === path ? bled(node, path, placement, context.bleed.get(node.id)!) : ({ ...element(node, 'img', [...placement, ...(placement.some(([property, value]) => property === 'flex' && value === '1') ? [] : [['width', px(node.box.width)] as Decl]), ['height', px(node.box.height)], ...(node.opacity !== undefined && node.opacity < 1 && !context.whole.has(node.id) ? [['opacity', String(node.opacity)] as Decl] : []),
    // 混合模式不在图片文件里（它取决于图片下面是什么）：不写的话，叠加用的光效会变成一块实心的亮斑。
    ...(node.blend && node.blend !== 'normal' ? [['mix-blend-mode', node.blend] as Decl] : []),
    ...(turnedByCss(node) ? [['transform', 'rotate(' + node.rotate + 'deg)'] as Decl] : [])]), attrs: { src: '/' + path.replace(/^\/+/, ''), alt: '' } })
  /** 带旋转的位图，文件是没转过的原图：由 CSS 来转。矢量文件、节点整图与压平过的位图里已经画好了变换。 */
  const turnedByCss = (node: DesignTreeNode) => !!node.rotate && node.kind === 'image' && !context.whole.has(node.id) && !context.flattened?.has(node.id)

  /**
   * 缩放过的图形实例：外框是缩放之后的尺寸，里面的图层却还是组件原来的坐标——整组贴着外框的左上角、和外框同一个长宽比，只是大（或小）了一圈。
   * 页眉里 127×31 的品牌标，页脚放大到 196×49 再用一次，设计数据里它的子层仍是 127×31：照子层的盒子摆，标就缩在外框的左上角，宽高和外框对不上。
   * @returns 里面内容的范围（组件原来的尺寸）与外框相对它的缩放倍数；不是这种情况时返回 undefined。
   */
  const scaledGraphic = (node: DesignTreeNode): { x: number; y: number; width: number; height: number; byWidth: number; byHeight: number } | undefined => {
    if (node.kind !== 'instance' || node.flex || node.rotate || !node.children?.length || textual(node)) return undefined
    const left = Math.min(...node.children.map(child => child.box.x)), top = Math.min(...node.children.map(child => child.box.y))
    const width = Math.max(...node.children.map(child => child.box.x + child.box.width)) - left, height = Math.max(...node.children.map(child => child.box.y + child.box.height)) - top
    if (width <= 0 || height <= 0 || !near(left, node.box.x) || !near(top, node.box.y)) return undefined
    const byWidth = node.box.width / width, byHeight = node.box.height / height
    if (Math.abs(byWidth - byHeight) > Math.max(byWidth, byHeight) * 0.05 || (byWidth > 0.92 && byWidth < 1.08)) return undefined
    return { x: left, y: top, width, height, byWidth, byHeight }
  }

  /** 文字：不写宽高。多行且没有撑满父容器时才限制宽度；单行不折行。 */
  const textElement = (node: DesignTreeNode, placement: Decl[], options: { innerWidth?: number; centred?: boolean; loose?: boolean; stretch?: boolean }): SkeletonElement => {
    const run = node.runs?.[0], size = run?.size ?? 0, stated = lengthOf(run?.lineHeight)
    // 行高没写或取值异常（自动行高）时按文字盒子的高度估：单行就是盒子高度。
    // 不折行的文字（宽度随文字）：盒子高度就是「行数 × 行高」。稿面标的行高与它对不上时（竖排的「規／則」标着 46、盒子却是两行共 68）以盒子为准。
    const rows = (node.text ?? '').trim().split('\n').length, ellipsis = node.textMode === 'ellipsis'
    // 超出显示省略号的文字：盒子只有一行高时同样是单行，行高以盒子为准。
    const unwrapped = node.textMode === 'single-line' || node.textMode === 'auto-width' || (ellipsis && size > 0 && node.box.height < size * 2.2)
    const measured = unwrapped && size && !node.rotate && !node.approximate ? round1(node.box.height / rows) : undefined
    const byBox = measured !== undefined && measured >= size * 0.8 && measured <= size * 3 && (stated === undefined || Math.abs(stated - measured) > 1) ? measured : undefined
    const line = byBox ?? (stated !== undefined && stated >= size * 0.8 && (stated <= size * 3 || node.box.height >= stated * 0.9) ? stated : size ? (node.box.height < size * 2.2 ? round1(node.box.height) : Math.round(size * 1.4)) : 0)
    const multiline = line > 0 && node.box.height >= line * 1.6
    // 稿面里文字盒子是定宽的（auto-height 或固定）：对齐方式在盒子里起作用，盒子没撑满父容器时要写宽度。随文字宽度的不写。
    const boxed = node.textMode !== undefined && node.textMode !== 'auto-width'
    const decls: Decl[] = [...placement]
    if (size) decls.push(['font-size', px(size)])
    if (line) decls.push(['line-height', px(line)])
    if (run?.weight && run.weight !== 400) decls.push(['font-weight', String(run.weight)])
    if (run?.family && run.family !== baseFamily) decls.push(['font-family', fontStack(run.family)])
    // 渐变字：渐变写成背景再按文字裁切，文字本身透明。
    const gradient = !!run?.color && /gradient\(/.test(run.color)
    if (gradient) decls.push(['background', run!.color!], ['background-clip', 'text'], ['-webkit-background-clip', 'text'], ['color', 'transparent'])
    else if (run?.color) decls.push(['color', run.color])
    // 文字描边：导出结构里没有，骨架是唯一来源就得在这里写上。外描边线宽写两倍、填充盖住内侧一半；
    // 渐变字的填充是透明的，盖不住内侧，改用四个方向的 drop-shadow；纯内描边 CSS 画不出来，按居中描边近似。
    if (node.stroke && node.stroke.width > 0) {
      const width = node.stroke.width, colour = node.stroke.color ?? 'currentColor'
      if (gradient) decls.push(['filter', [[width, 0], [-width, 0], [0, width], [0, -width]].map(([x, y]) => 'drop-shadow(' + px(x!) + ' ' + px(y!) + ' 0 ' + colour + ')').join(' ')])
      else if (node.stroke.align === 'outside') decls.push(['-webkit-text-stroke', px(width * 2) + ' ' + colour], ['paint-order', 'stroke fill'])
      else decls.push(['-webkit-text-stroke', px(width) + ' ' + colour])
    }
    // 字间距写成百分比的是字号的百分之几（26 号字的 -2% 是 -0.5px），不是像素数：照像素写，字会挤成一团。
    const tracking = String(run?.letterSpacing ?? '').trim(), spacing = /%$/.test(tracking) ? (parseFloat(tracking) || 0) / 100 * (run?.size ?? 0) : lengthOf(run?.letterSpacing)
    if (spacing && Math.abs(spacing) >= 0.05) decls.push(['letter-spacing', px(spacing)])
    // 占满父容器剩余空间的文字（flex: 1）宽度由父容器分，不写。
    const fills = (options.innerWidth !== undefined && near(node.box.width, options.innerWidth)) || placement.some(([property, value]) => property === 'flex' && value === '1')
    // 父容器的盒子对不上自动布局（实例改过文字后没重新排）：单行文字的宽度是组件原来那段文字的，不写，随内容。
    if (multiline || ellipsis || (boxed && node.textAlign)) { if (!fills && !(options.loose && !multiline && !ellipsis)) decls.push(['width', px(node.box.width)]) }
    // 旋转的文字（竖着的侧边标签）：位置与让位由 build 按转之前的盒子换算。
    if (node.rotate) decls.push(['transform', 'rotate(' + node.rotate + 'deg)'])
    // 省略号：稿面给文字定了宽（多行的还定了行数），超出的部分截掉。不写的话长标题会把卡片撑破。
    if (ellipsis) {
      if (fills && options.stretch && !placement.some(([property]) => property === 'align-self' || property === 'position')) decls.push(['align-self', 'stretch'])
      decls.push(['overflow', 'hidden'])
      if (multiline) decls.push(['display', '-webkit-box'], ['-webkit-box-orient', 'vertical'], ['-webkit-line-clamp', String(Math.max(2, Math.round(node.box.height / line)))])
      else decls.push(['text-overflow', 'ellipsis'])
    }
    // 文字里手动换的行（竖排的「規／則」、分两行的标题）：HTML 会把换行并成空格，要写 pre-line 才保得住。
    const broken = /\n/.test((node.text ?? '').trim())
    if (broken) decls.push(['white-space', 'pre-line'])
    else if (!multiline) decls.push(['white-space', 'nowrap'])
    if (node.textAlign === 'center' || node.textAlign === 'right') decls.push(['text-align', node.textAlign])
    // 设计数据没标对齐方式时才按父容器的居中去推断；稿面标了左对齐的多行文字，盒子居中、行内仍然靠左。
    else if (options.centred && multiline && !node.textLeft) decls.push(['text-align', 'center'])
    // 它撑满居中的列时自己声明拉伸：不然浏览器里字体窄一点、排成了一行，盒子就缩成内容宽度被居中。
    else if (options.centred && multiline && fills && !ellipsis && !placement.some(([property]) => property === 'align-self' || property === 'position')) decls.push(['align-self', 'stretch'])
    const uniform = (node.runs ?? []).every(other => other.size === run?.size && other.weight === run?.weight && other.color === run?.color && other.family === run?.family)
    const result = element(node, multiline || ellipsis || (boxed && node.textAlign) ? 'p' : 'span', decls)
    if (uniform || !node.runs?.length) result.text = node.text ?? ''
    else result.children = node.runs.map(part => ({ tag: 'span', decls: [...(part.size && part.size !== size ? [['font-size', px(part.size)] as Decl] : []), ...(part.weight && part.weight !== run?.weight ? [['font-weight', String(part.weight)] as Decl] : []), ...(part.color && part.color !== run?.color ? [['color', part.color] as Decl] : []), ...(part.family && part.family !== run?.family ? [['font-family', fontStack(part.family)] as Decl] : [])], text: part.text, children: [] }))
    return result
  }

  /** 铺满容器的图层写成容器自己的背景：色块取底色，图形与位图写成背景图。 */
  const backgroundDecls = (ids: readonly string[] | undefined, originX = 0, originY = 0, size?: { width: number; height: number }): Decl[] => {
    const images: string[] = [], decls: Decl[] = []
    // stack：从上到下的各层（图与底色都在里面）；有背景图时底色也要按图层顺序叠进去，不能只留图。
    const stack: string[] = []
    let colour: string | undefined
    // 几层铺满的色块各有各的外描边（底下一层浅色 5px、上面一层深色 3px）：上面的描边盖住下面的靠里那部分，下面的只露出多出来的一圈。
    // rings：自下而上各层的外描边；shades：自上而下各层的阴影（含内描边）。以前都只留第一层的，上面那层的描边就丢了。
    const rings: { width: number; value: string; colour: string }[] = [], shades: { value: string; inset?: string }[] = []
    for (const id of ids ?? []) {
      const layer = byId.get(id)!, path = context.whole.get(id) ?? context.assets.get(id)
      // 正好铺满容器的一层：位置写 0、尺寸写 100%——容器多大它多大，不留下只在稿面尺寸下成立的像素数。
      const covering = !!size && near(layer.box.x, originX) && near(layer.box.y, originY) && near(layer.box.width, size.width) && near(layer.box.height, size.height)
      const spot = covering ? '0px 0px / 100% 100% no-repeat' : px(layer.box.x - originX) + ' ' + px(layer.box.y - originY) + ' / ' + px(layer.box.width) + ' ' + px(layer.box.height) + ' no-repeat'
      // 背景图按图层自己的位置与尺寸铺：它常比容器高一截（主视觉图）或内缩几个像素，拉满会变形。
      if (path) { images.unshift('url(/' + path.replace(/^\/+/, '') + ') ' + spot); stack.unshift(images[0]!) }
      else {
        // 铺满的色块：底色之外，它的圆角、描边、阴影也是容器的外观。没有导出文件的图形画不出来，记下来等整图。
        if (layer.kind === 'vector' && !layer.fill && layer.box.width >= 8 && layer.box.height >= 8) context.undrawn?.(layer, 'no-file')
        for (const decl of paint(layer)) {
          // 图层自己的旋转、不透明度、混合模式不能搬到容器上：那样转的、变淡的是容器里的全部内容。
          if (decl[0] === 'transform' || decl[0] === 'opacity' || decl[0] === 'mix-blend-mode') continue
          if (decl[0] === 'outline' && layer.stroke?.color && layer.stroke.align !== 'inside') { rings.push({ width: layer.stroke.width, value: decl[1], colour: layer.stroke.color }); continue }
          if (decl[0] === 'box-shadow') { const inset = layer.stroke?.color && layer.stroke.width > 0 && layer.stroke.align === 'inside' && !layer.stroke.dashed ? 'inset 0 0 0 ' + px(layer.stroke.width) + ' ' + layer.stroke.color : undefined; shades.unshift({ value: decl[1], ...(inset ? { inset } : {}) }); continue }
          if (decl[0] !== 'background') { if (!decls.some(([property]) => property === decl[0])) decls.push(decl); continue }
          colour = decl[1]
          // 不透明的底色把下面各层的内描边盖住了：那几道不再画。
          if (/^#[0-9a-f]{6}$/i.test(decl[1])) for (const shade of shades) if (shade.inset) { shade.value = shade.value === shade.inset ? '' : shade.value.startsWith(shade.inset + ', ') ? shade.value.slice(shade.inset.length + 2) : shade.value; delete shade.inset }
          // 纯色写成两端同色的渐变，才能当一层背景图按位置叠。
          stack.unshift((/gradient\(/.test(decl[1]) ? decl[1] : 'linear-gradient(' + decl[1] + ', ' + decl[1] + ')') + ' ' + spot)
        }
      }
    }
    // outline 只能写一道：最上面那层的外描边写成 outline；下面更宽的几道写成向外扩的阴影（先写的在上，所以由窄到宽）。
    const outer: string[] = []
    if (rings.length && !decls.some(([property]) => property === 'outline')) {
      const top = rings.at(-1)!
      decls.push(['outline', top.value])
      let widest = top.width
      for (const ring of rings.slice(0, -1).reverse()) if (ring.width > widest + 0.05) { outer.push('0 0 0 ' + px(ring.width) + ' ' + ring.colour); widest = ring.width }
    }
    const shadow = [...outer, ...shades.map(shade => shade.value).filter(Boolean)]
    if (shadow.length) decls.push(['box-shadow', shadow.join(', ')])
    if (colour && !images.length) decls.push(['background', colour])
    // 以前这里只留背景图：与图并存的渐变底色被丢掉，面板就成了另一种颜色。
    if (images.length) decls.push(['background', stack.join(', ')])
    return decls
  }

  /**
   * 色块能不能写成容器自己的 background：只有把容器铺满的才行。
   * 内缩的底板（面板边框图里面那块深色的底）有自己的位置、圆角和描边，写成 background 会铺满整个容器、圆角也跑到容器上——它是压在内容下面的一层。
   * 带旋转、半透明或混合模式的色块同样不行：background 表达不了这些，只能单独成层。
   * 有导出文件的图不受限：背景图可以按自己的位置与尺寸铺。
   */
  const spread = (layer: DesignTreeNode, box: { x: number; y: number; width: number; height: number }) => !!(context.whole.get(layer.id) ?? context.assets.get(layer.id)) || (!layer.rotate && !(layer.opacity !== undefined && layer.opacity < 1) && !(layer.blend && layer.blend !== 'normal') && Math.abs(layer.box.x - box.x) <= 2 && Math.abs(layer.box.y - box.y) <= 2 && Math.abs(layer.box.x + layer.box.width - box.x - box.width) <= 2 && Math.abs(layer.box.y + layer.box.height - box.y - box.height) <= 2)

  /**
   * 不含文字的容器（图标卡片、图片组、带底色的小方块）怎么排它的子项。以前一律「定宽高盒子 + 子项定位」，
   * 结果满页是 absolute left-[105.5] top-[37] 这种写法。按几何关系改用普通布局：
   *   · 铺满容器的子项是它的背景；半透明的装饰压在下面；
   *   · 只剩一个子项：居中的用 flex 居中，不居中的用内边距；
   *   · 多个子项从左到右（或自上而下）互不重叠：flex 行（列）加间距，等宽且占满的各分一份；
   *   · 真正互相重叠的才退回定位。
   * @returns 排不出来（子项互相重叠）时返回 undefined，由调用方按定位处理。
   */
  const graphics = (node: DesignTreeNode, placement: Decl[], base: Decl[], fillsParent: boolean, tall = false): SkeletonElement | undefined => {
    const clip = masking(node), all = (node.children ?? []).filter(child => child !== clip.mask)
    if (!all.length) return undefined
    const covers = (child: DesignTreeNode) => Math.abs(child.box.x - node.box.x) <= node.box.width * 0.04 && Math.abs(child.box.y - node.box.y) <= node.box.height * 0.04 && child.box.width >= node.box.width * 0.92 && child.box.height >= node.box.height * 0.92
    const plain = (child: DesignTreeNode) => (!!(context.whole.get(child.id) ?? context.assets.get(child.id)) && !masking(child).mask) || !child.children?.length
    const backgrounds = all.filter(child => covers(child) && plain(child)), under = all.filter(child => !backgrounds.includes(child) && (covers(child) || (child.opacity !== undefined && child.opacity < 0.6)))
    const items = all.filter(child => !backgrounds.includes(child) && !under.includes(child))
    const absolute = placement.some(([property, value]) => property === 'position' && value === 'absolute')
    const layers = under.map(child => build(child, [...at(child, node.box), ['z-index', '-1']]))
    const shell: Decl[] = [...placement, ...(layers.length ? [...(absolute ? [] : [['position', 'relative'] as Decl]), ['isolation', 'isolate'] as Decl] : []), ...base, ...backgroundDecls(backgrounds.map(child => child.id), node.box.x, node.box.y, node.box)]
    const width: Decl[] = fillsParent ? [] : [['width', px(node.box.width)]], height: Decl = ['height', px(node.box.height)]
    if (!items.length) return element(node, 'div', [...shell, ...width, height], layers)
    const left = Math.min(...items.map(child => child.box.x)) - node.box.x, top = Math.min(...items.map(child => child.box.y)) - node.box.y
    const right = node.box.x + node.box.width - Math.max(...items.map(child => child.box.x + child.box.width)), bottom = node.box.y + node.box.height - Math.max(...items.map(child => child.box.y + child.box.height))
    const centredX = near(left, right), centredY = near(top, bottom)
    if (left < -NEAR || top < -NEAR || right < -NEAR || bottom < -NEAR) return undefined
    const ordered = (axis: 'x' | 'y') => [...items].sort((a, b) => a.box[axis] - b.box[axis])
    const sequential = (list: DesignTreeNode[], axis: 'x' | 'y') => list.every((child, order) => order === 0 || child.box[axis] >= list[order - 1]!.box[axis] + (axis === 'x' ? list[order - 1]!.box.width : list[order - 1]!.box.height) - NEAR)
    const horizontal = items.length === 1 || sequential(ordered('x'), 'x'), vertical = items.length > 1 && !horizontal && sequential(ordered('y'), 'y')
    if (!horizontal && !vertical) return undefined
    const list = ordered(vertical ? 'y' : 'x'), main = vertical ? 'y' : 'x', size = (child: DesignTreeNode, axis: 'x' | 'y') => axis === 'x' ? child.box.width : child.box.height
    const gaps = list.slice(1).map((child, order) => round1(child.box[main] - list[order]!.box[main] - size(list[order]!, main)))
    const evenGap = commonGap(gaps) !== undefined
    const cross = vertical ? 'x' : 'y', crossSize = vertical ? node.box.width : node.box.height
    // 交叉轴：各项都居中 → 居中对齐；都贴着起始边 → 不写；否则各项单独留白。
    const crossStart = (child: DesignTreeNode) => child.box[cross] - (vertical ? node.box.x : node.box.y)
    const crossCentred = list.every(child => near(crossStart(child) + size(child, cross) / 2, crossSize / 2)) && list.some(child => crossStart(child) > NEAR)
    const decls: Decl[] = [...shell, ['display', 'flex'], ...(vertical ? [['flex-direction', 'column'] as Decl] : [])]
    if (crossCentred) decls.push(['align-items', 'center'])
    else if (!vertical) decls.push(['align-items', 'flex-start'])
    // 主轴：两端留白相同 → 居中；否则起始边留白写成内边距。
    const mainStart = vertical ? top : left, mainCentred = vertical ? centredY : centredX
    if (mainCentred && mainStart > NEAR) decls.push(['justify-content', 'center'])
    else if (mainStart > NEAR) decls.push([vertical ? 'padding-top' : 'padding-left', px(mainStart)])
    if (evenGap && gaps[0]! > 0) decls.push(['gap', px(gaps[0]!)])
    // 尺寸：靠「在定高盒子里居中」摆放时才需要高度；子项自己撑满时不写。
    const filledMain = near(mainStart, 0) && near(vertical ? bottom : right, 0), filledCross = list.every(child => near(size(child, cross), crossSize))
    // 等宽且占满一行的各分一份，不写宽度。
    const share = !vertical && list.length > 1 && filledMain && evenGap && list.every(child => near(child.box.width, list[0]!.box.width))
    // tall：这个容器的高度是旧数据（比它所在的行还高），不写，随内容。
    const needsHeight = !tall && (vertical ? !filledMain : !filledCross)
    decls.push(...width, ...(needsHeight ? [height] : []))
    const children = list.map((child, order) => {
      const own: Decl[] = []
      if (order && !evenGap) own.push([vertical ? 'margin-top' : 'margin-left', px(gaps[order - 1]!)])
      if (!crossCentred && crossStart(child) > NEAR) own.push([vertical ? 'margin-left' : 'margin-top', px(crossStart(child))])
      if (share) own.push(['flex', '1'])
      // 图片、图形、色块不随容器收缩：行里排不下时宁可溢出，也不能被压成 0 高或压扁。
      else if (child.kind !== 'text' && !textual(child)) own.push(['flex', 'none'])
      return build(child, own, { inRow: !vertical, fill: share || (vertical && near(child.box.width, node.box.width)), stretch: vertical && crossCentred })
    })
    return element(node, 'div', decls, [...layers, ...children])
  }

  /**
   * @param placement 父容器决定的摆放（定位或外边距）。
   * @param options.innerWidth 父容器的内容宽度：与它相等的块级子项不写宽度。
   * @param options.fill 这个节点撑满父容器，不写宽度。
   * @param options.stretch 父容器的交叉轴对齐不是默认的拉伸（居中、靠边）：撑满它的子项不写宽度就会缩成内容宽度，要自己声明拉伸。
   */
  type BuildOptions = { innerWidth?: number; fill?: boolean; centred?: boolean; inRow?: boolean; stretch?: boolean; loose?: boolean }
  /**
   * 由 CSS 来旋转的节点：设计树的 box 是转过之后的外接矩形，元素却要按转之前的盒子定位、定尺寸，绕中心转过去才正好落在 box 上。
   * 照外接矩形写宽高再旋转，横着的光带会变成竖的（499×144 转 90° 成了 144×499），图也被拉变形。
   * 这里把节点换成「转之前的盒子」再往下排（它的子节点坐标本来就是相对这个盒子的），并把父容器给的位置挪过去：
   * 定位的改 left / top；文档流里的用外边距补上两个盒子的差，周围的内容仍按外接矩形让位。
   * 图形文件（导出的矢量、节点整图）里已经画好了变换，仍按外接矩形摆放。
   */
  const build = (node: DesignTreeNode, placement: Decl[], options: BuildOptions = {}): SkeletonElement => {
    const natural = node.rotate ? node.natural : undefined
    if (!natural || (near(natural.width, node.box.width) && near(natural.height, node.box.height))) return buildNode(node, placement, options)
    if (context.whole.has(node.id) || (node.kind !== 'text' && planOf(node).mode === 'leaf' && context.assets.has(node.id) && !masking(node).mask && !turnedByCss(node))) return buildNode(node, placement, options)
    const dx = natural.x - node.box.x, dy = natural.y - node.box.y
    const shift = (value: string, by: number) => /^-?[\d.]+px$/.test(value) ? px(parseFloat(value) + by) : value
    let moved: Decl[]
    if (placement.some(([property, value]) => property === 'position' && value === 'absolute')) moved = placement.map(([property, value]): Decl => property === 'left' ? [property, shift(value, dx)] : property === 'right' ? [property, shift(value, node.box.x + node.box.width - natural.x - natural.width)] : property === 'top' ? [property, shift(value, dy)] : property === 'bottom' ? [property, shift(value, node.box.y + node.box.height - natural.y - natural.height)] : [property, value])
    else {
      const margins = new Map<string, number>([['margin-left', dx], ['margin-right', dx], ['margin-top', dy], ['margin-bottom', dy]])
      moved = placement.map(([property, value]): Decl => { const by = margins.get(property); if (by === undefined) return [property, value]; margins.delete(property); return [property, shift(value, by)] })
      for (const [property, by] of margins) if (Math.abs(by) >= 0.05) moved.push([property, px(by)])
    }
    return buildNode({ ...node, box: natural }, moved, options)
  }
  // 稿面给容器写的最小 / 最大尺寸（按钮的最小宽度、一栏的最小高度、卡片的最大宽度）：照写，内容变了它还守着这个尺寸。
  // 只写起作用的：这个方向已经写了定宽 / 定高的不重复写；和盒子对不上的（盒子比最小值还小、比最大值还大）是实例里留下的旧数据，不写。
  const limited = (node: DesignTreeNode, built: SkeletonElement): SkeletonElement => {
    const limits = node.limits
    if (!limits || built.id !== node.id || built.tag === 'img' || node.kind === 'text' || context.whole.has(node.id) || planOf(node).mode === 'leaf') return built
    let decls = built.decls
    const fixed = (property: string) => decls.some(([name, value]) => name === property && /px$/.test(value))
    const set = (property: string, value: number) => { decls = decls.some(([name]) => name === property) ? decls.map((decl): Decl => decl[0] === property ? [property, px(value)] : decl) : [...decls, [property, px(value)]] }
    if (limits.minWidth && limits.minWidth <= node.box.width + 1.5 && !fixed('width')) set('min-width', limits.minWidth)
    if (limits.maxWidth && limits.maxWidth >= node.box.width - 1.5 && !fixed('width')) set('max-width', limits.maxWidth)
    // 骨架自己推出来的最小高度（定高却没排满的一栏）和稿面写的取大的那个。
    if (limits.minHeight && limits.minHeight <= node.box.height + 1.5 && !fixed('height')) set('min-height', Math.max(limits.minHeight, lengthOf(decls.find(([name]) => name === 'min-height')?.[1]) ?? 0))
    if (limits.maxHeight && limits.maxHeight >= node.box.height - 1.5 && !fixed('height')) set('max-height', limits.maxHeight)
    return decls === built.decls ? built : { ...built, decls }
  }
  const buildNode = (node: DesignTreeNode, placement: Decl[], options: BuildOptions = {}): SkeletonElement => limited(node, bare(node, placement, options))
  const bare = (node: DesignTreeNode, placement: Decl[], options: BuildOptions = {}): SkeletonElement => {
    const plan = planOf(node), whole = context.whole.get(node.id), absolute = placement.some(([property, value]) => property === 'position' && value === 'absolute')
    // 父容器是自动布局时先核对它的子项盒子：网格等写法会跳过父容器直接排到这里。
    const holder = node.parent ? byId.get(node.parent) : undefined
    if (holder?.flex) settle(holder)
    const tall = boxOvertall(node)
    const self = (fills: boolean): Decl[] => fills && options.stretch && !absolute && !placement.some(([property]) => property === 'align-self') ? [['align-self', 'stretch']] : []
    // 有节点整图的直接用整图：蒙版、合成效果、专用字体的标题都画在里面。
    if (whole && (plan.mode === 'leaf' || node.kind !== 'text')) return picture(node, whole, placement)
    if (node.kind === 'text') return textElement(node, placement, options)
    if (plan.mode === 'leaf') {
      // 带蒙版的图形组：导出的图形文件里没有蒙版的底色与裁切（数据异常 mask-lost），不用它，按各层叠出来。
      const asset = context.assets.get(node.id), masked = !!masking(node).mask
      // 宽或高不足 1 像素的线（分隔线）：导出的图形文件尺寸是 0，浏览器画不出来；按路径的颜色画成 1 像素的色条。
      if (node.kind === 'vector' && node.ink && (node.box.width < 1 || node.box.height < 1)) { const thick = Math.max(1, node.stroke?.width ?? 1); return element(node, 'div', [...placement, ['width', px(Math.max(thick, node.box.width))], ['height', px(Math.max(thick, node.box.height))], ['background', node.ink]]) }
      if (asset && !masked) return picture(node, asset, placement)
      const scaled = scaledGraphic(node)
      if (scaled) {
        // 里面只有一张图（导出的图形文件是按缩放后的尺寸出的）：这张图就是整个实例，按外框摆。
        const only = node.children!.length === 1 && !node.children![0]!.children?.length && !node.children![0]!.rotate ? node.children![0]! : undefined, file = only ? context.assets.get(only.id) : undefined
        if (file) return picture(node, file, placement)
        // 不止一层：里面照组件原来的尺寸排，整体缩放到外框。实例里面的节点画布不给单独截图，等不来整图。
        // 里面的元素不带节点 ID：它们量出来是缩放后的尺寸，设计数据里却还是组件原来的盒子，带着 ID 会被比对逐个判成尺寸不对。
        const unnamed = (item: SkeletonElement): SkeletonElement => { const { id: _id, ...rest } = item; return { ...rest, children: item.children.map(unnamed) } }
        const clip = masking(node), natural: Frame = scaled
        const inner: SkeletonElement = { tag: 'div', name: '按组件原尺寸排、整体缩放', decls: [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['width', px(scaled.width)], ['height', px(scaled.height)], ...clip.decls, ['transform', 'scale(' + Math.round(scaled.byWidth * 1000) / 1000 + ', ' + Math.round(scaled.byHeight * 1000) / 1000 + ')'], ['transform-origin', '0 0']],
          children: node.children!.filter(child => child !== clip.mask).map(child => unnamed(build(child, at(child, natural)))) }
        return element(node, 'div', [...placement, ...(absolute ? [] : [['position', 'relative'] as Decl]), ['width', px(node.box.width)], ['height', px(node.box.height)], ...(placement.some(([property]) => property === 'flex') || absolute ? [] : [['flex', 'none'] as Decl]), ...paint(node).filter(([property]) => property === 'opacity' || property === 'mix-blend-mode')], [inner])
      }
      const box: Decl[] = [...placement, ['width', px(node.box.width)], ['height', px(node.box.height)]]
      // 没有整图的图形组：能用普通布局排的（居中、一行、一列）就那样排；子层互相重叠时才按各层位置叠起来。
      if (node.children?.length && !distorted(node)) { const laid = graphics(node, [...placement, ...self(!!options.fill)], [...paint(node).filter(([property]) => !masking(node).decls.some(([other]) => other === property)), ...masking(node).decls], !!options.fill, tall); if (laid) return laid }
      if (node.children?.length && distorted(node)) context.undrawn?.(node, 'scaled')
      if (node.children?.length) { const clip = masking(node); return element(node, 'div', [...box, ...(absolute ? [] : [['position', 'relative'] as Decl]), ...clip.decls, ...paint(node).filter(([property]) => property === 'transform' || property === 'opacity' || property === 'mix-blend-mode'),
        // 缩放过的实例还没拿到整图时，里面是原始大小的内容，比外框大好几倍：先裁在外框里，免得盖住旁边的内容。
        ...(distorted(node) && !clip.decls.some(([property]) => property === 'overflow') ? [['overflow', 'hidden'] as Decl] : [])], node.children.filter(child => child !== clip.mask).map(child => build(child, at(child, node.box)))) }
      // 没有导出文件、CSS 也画不出来的图形（不是色块或正圆）：只剩一个空盒子，记下来等整图。
      if (node.kind === 'vector' && !asset && !node.fill && node.box.width >= 8 && node.box.height >= 8) context.undrawn?.(node, 'no-file')
      return element(node, 'div', [...box, ...paint(node)])
    }
    // 盒子是没重新排过的旧数据（比父容器还宽、内容却都在父容器里）：不写它的宽度，撑满父容器。
    const stale = boxOverwide(node)
    const fillsParent = !!options.fill || (options.innerWidth !== undefined && !options.inRow && near(node.box.width, options.innerWidth)) || (stale && !options.inRow)
    const width: Decl[] = fillsParent ? [] : [['width', px(node.box.width)]]
    const clip = masking(node), look = [...paint(node).filter(([property]) => !clip.decls.some(([other]) => other === property)), ...clip.decls]
    if (plan.mode === 'flex') {
      const flex = flexOf(node), column = flex.direction === 'column', padding = (flex.padding ?? '').trim().split(/\s+/).map(part => lengthOf(part) ?? 0)
      const [top = 0, right = top, bottom = top, left = right] = padding
      const inner = node.box.width - left - right
      // 宽度：稿面是「随内容」的不写；固定且没有撑满父容器的才写。高度只在横向排布且稿面固定时写（一条定高的栏）。
      // 只有横向排布、稿面写着随内容的（胶囊、按钮、标签）才不写宽度；纵向的内容栏要靠宽度让文字折行。
      const hugWidth = !column && !flex.mainFixed && !fillsParent
      // 随内容宽度的块放在纵向容器里会被拉满整行：让它靠起始边（居中的容器里居中）。
      const selfAlign: Decl[] = hugWidth && !absolute && !options.inRow && !placement.some(([property]) => property === 'align-self') ? [['align-self', options.centred ? 'center' : 'flex-start']] : []
      const decls: Decl[] = [...placement, ...selfAlign, ...self(fillsParent), ...(hugWidth ? [] : width), ...look]
      // 内容加留白已有正确高度时不锁高。工具栏、按钮留出最小高度，换行后仍可撑开。
      if (!column && flex.crossFixed && !tall) {
        const content = Math.max(0, ...flexChildren(node).map(child => child.box.height)) + top + bottom
        if (round1(node.box.height - content) > 0) decls.push(['min-height', px(node.box.height)])
      }
      const floating = [...flexFloating(node)], grid = gridOfFlex(node)
      // 盒子对不上自动布局、或高度是旧数据的容器：它的右边、下边在哪说不准，悬浮件只按 left / top 摆。
      const trusted: Frame = boxLoose(node) ? { ...node.box, width: 0, height: 0 } : tall ? { ...node.box, height: 0 } : node.box
      if (floating.length && !absolute) decls.push(['position', 'relative'])
      // 把容器整个盖住的悬浮件是垫底的装饰：压到内容下面，容器自成一层，免得它钻到页面背景后面去。
      const behind = (child: DesignTreeNode) => child.box.x <= node.box.x + NEAR && child.box.y <= node.box.y + NEAR && child.box.x + child.box.width >= node.box.x + node.box.width - NEAR && child.box.y + child.box.height >= node.box.y + node.box.height - NEAR
      if (floating.some(behind)) decls.push(['isolation', 'isolate'])
      if (grid) {
        const cells = grid.items.map(id => byId.get(id)!)
        const columns = cells.slice(0, grid.columns)
        const tracks = gridTracks(columns, grid.columnGap, inner)
        decls.push(['display', 'grid'], ['grid-template-columns', tracks], ['column-gap', px(grid.columnGap)], ['row-gap', px(grid.rowGap)])
        if (flex.padding) decls.push(['padding', flex.padding])
        return element(node, 'div', decls, cells.map(cell => build(cell, [], { fill: true })))
      }
      decls.push(['display', 'flex'])
      if (column) decls.push(['flex-direction', 'column'])
      // CSS 的 gap 不能是负数：稿面里互相压一点的卡片行，写成后面各项的负外边距。
      const gapValue = lengthOf(flex.gap), overlap = gapValue !== undefined && gapValue < 0 && !/\s/.test((flex.gap ?? '').trim())
      if (flex.gap && !overlap) decls.push(['gap', flex.gap])
      // 一行内容超出了容器：横向滚动。
      const flowing = flexChildren(node).filter(child => child !== clip.mask)
      if (!column && flowing.length > 1 && flowing.at(-1)!.box.x + flowing.at(-1)!.box.width > node.box.x + node.box.width + NEAR) decls.push(['overflow-x', 'auto'])
      if (flex.padding) decls.push(['padding', flex.padding])
      // 纵向排布、稿面定高、内容却没排满（一行字在 48 高的按钮里居中、上下两块在定高的栏里分开）：这段高度是看得见的，要写出来；
      // 内容正好排满的照旧不写，随内容。写成最小高度：换了字体、文案变长时往下撑，不会压到后面的内容。
      if (column && flex.mainFixed && !boxLoose(node) && flowing.length) {
        const rowGap = lengthOf((flex.gap ?? '').trim().split(/\s+/)[0]) ?? 0
        const filled = top + bottom + flowing.reduce((sum, child) => sum + child.box.height, 0) + rowGap * (flowing.length - 1)
        if (round1(node.box.height - filled) > 0) decls.push(['min-height', px(node.box.height)])
        // 反过来，内容比定的高度多出一点（三行字加间距是 76，盒子定高 74）：画布上容器就是 74 高，多出来的一两像素伸在外面，后面的内容照 74 接着排。
        // 随内容的话每个这样的块都高出一点，一页几十张卡片累下来整页长出十几像素。只认多出一点的；多出很多的是滚动区或旧数据，照旧随内容。
        else if (filled - node.box.height > 0.5 && filled - node.box.height <= OVERFULL) decls.push(['height', px(node.box.height)])
      }
      if (flex.justify) decls.push(['justify-content', flex.justify])
      if (flex.align) decls.push(['align-items', flex.align])
      if (flex.wrap) decls.push(['flex-wrap', flex.wrap])
      // 稿面标着「填充容器」的子项：一行里占满剩下的空间，写 flex: 1 而不是写死宽度——
      // 旁边的内容宽度一变（换字体、换文案），写死的宽度会把后面的内容顶出去或留下空隙，靠右的那组也就不再贴右。
      const scrolls = decls.some(([property]) => property === 'overflow-x')
      // 只在盒子对得上时才这样写：各项加间距正好排满这一行。标着填充、盒子却没排满的（实例改过尺寸后没重新排）照旧写宽度。
      const mainGap = lengthOf((flex.gap ?? '').trim().split(/\s+/).at(-1)) ?? 0
      const packed = round1(inner - flowing.reduce((sum, child) => sum + child.box.width, 0) - mainGap * (flowing.length - 1)) === 0
      const equal = context.flexibleRows?.has(node.id) && flowing.every(child => stretchable(child))
      const grows = (child: DesignTreeNode) => !column && (child.grow || equal) && !scrolls && packed && (flex.mainFixed || fillsParent)
      // 几个填充项的左右内边距不一样时，flex: 1 分出来的宽度并不相等（内边距不参与平分）：稿面上它们是按盒子平分的，把各自的宽度写成起始宽度。
      const sidePadding = (child: DesignTreeNode) => { if (!child.flex) return 0; const [first = 0, second = first, , fourth = second] = (flexOf(child).padding ?? '').trim().split(/\s+/).filter(Boolean).map(part => lengthOf(part) ?? 0); return second + fourth }
      const growing = flowing.filter(grows), uneven = growing.length > 1 && growing.some(child => Math.abs(sidePadding(child) - sidePadding(growing[0]!)) > 0.5)
      return element(node, 'div', decls, [
        ...flowing.map((child, order) => build(child, [...(grows(child) ? [['flex', uneven ? '1 1 ' + px(child.box.width) : '1'] as Decl, ['min-width', '0'] as Decl] : child.kind === 'text' || (textual(child) && !scrolls) ? [] : [['flex', 'none'] as Decl]), ...(overlap && order ? [[column ? 'margin-top' : 'margin-left', px(gapValue!)] as Decl] : [])], { innerWidth: column ? inner : undefined, inRow: !column, centred: column && flex.align === 'center', stretch: column && !!flex.align && flex.align !== 'stretch', loose: boxLoose(node), ...(grows(child) ? { fill: true } : {}) })),
        ...floating.map(child => build(child, [...at(child, trusted), ...(behind(child) ? [['z-index', '-1'] as Decl] : [])])),
      ])
    }
    if (plan.mode === 'overlay' || !plan.hint) {
      const hint = plan.hint
      // 先试普通布局：只有一个子项的容器（居中或留白）、子项并排或上下排开的容器都不需要定位；子项真正互相重叠时才往下走。
      { const laid = graphics(node, [...placement, ...self(fillsParent)], look, fillsParent, tall); if (laid) return laid }
      // 内缩的色块不当背景：照自己的位置叠在里面。
      const behind = hint?.backgrounds?.filter(id => id !== clip.mask?.id && spread(byId.get(id)!, node.box))
      return element(node, 'div', [...placement, ...(absolute ? [] : [['position', 'relative'] as Decl]), ['width', px(node.box.width)], ['height', px(node.box.height)], ...look, ...backgroundDecls(behind, node.box.x, node.box.y, node.box)],
        (node.children ?? []).filter(child => child !== clip.mask && !behind?.includes(child.id)).map(child => build(child, at(child, node.box))))
    }
    // 推断出的流式容器：纵向 flex。左右留白一致时写成容器的内边距，子项不写宽度。
    const box = visibleBox(node)
    // 能写成 background 的只有一张图或一个色块；带子层的组（带蒙版底色的内页等）仍作为压在下面的图层。
    const plain = (id: string) => !!(context.whole.get(id) ?? context.assets.get(id)) && !masking(byId.get(id)!).mask || (!byId.get(id)!.children?.length && spread(byId.get(id)!, box))
    // 蒙版形状已经写成这个容器的裁切与底色，不再当背景或图层出一遍。
    const unmasked = (ids: readonly string[] | undefined) => ids?.filter(id => id !== clip.mask?.id)
    const hint: LayoutHint = { ...plan.hint, backgrounds: unmasked(plan.hint.backgrounds)?.filter(plain), layers: [...(unmasked(plan.hint.backgrounds)?.filter(id => !plain(id)) ?? []), ...(unmasked(plan.hint.layers) ?? [])] }
    const children: SkeletonElement[] = []
    // 图层要压在内容下面：定位元素默认画在普通内容上面，所以容器自成层叠上下文（isolation），图层用负的层级。
    const beneath = (id: string, frame: Frame = box): SkeletonElement => build(byId.get(id)!, [...at(byId.get(id)!, frame), ['z-index', '-1']])
    for (const id of hint.layers ?? []) children.push(beneath(id))
    if (hint.stage) {
      const stage = hint.stage
      children.push({ tag: 'div', name: '主视觉', decls: [['position', 'relative'], ...(stage.layers?.length ? [['isolation', 'isolate'] as Decl] : []), ['display', 'flex'], ['flex-direction', 'column'], ['height', px(stage.height)], ...(stage.bottom ? [['padding-bottom', px(stage.bottom)] as Decl] : []), ...backgroundDecls(stage.backgrounds, node.box.x, node.box.y, { width: node.box.width, height: stage.height })], children: [
        ...(stage.layers ?? []).map(id => beneath(id, { ...node.box, height: stage.height })),
        ...flow(node, stage.flow, stage.gap, stage.align === 'center', node.box.width, stage.push).children,
        ...stage.items.map(id => { const child = byId.get(id)!, right = node.box.x + node.box.width - child.box.x - child.box.width; return build(child, right <= child.box.x - node.box.x ? [['position', 'absolute'], ['right', px(right)], ['top', px(child.box.y - node.box.y)]] : at(child, { ...node.box, height: stage.height })) }),
      ] })
    }
    const decls: Decl[] = [...placement, ...self(fillsParent), ...((hint.layers?.length || hint.pinned?.length) && !absolute ? [['position', 'relative'] as Decl] : []), ...(hint.layers?.length ? [['isolation', 'isolate'] as Decl] : []), ...width, ['display', 'flex'], ['flex-direction', 'column']]
    if (plan.mode === 'grid') {
      const items = (hint.flow as string[]).map(id => byId.get(id)!), columns = items.slice(0, hint.columns)
      const last = columns.at(-1)!
      const right = Math.max(0, box.x + box.width - last.box.x - last.box.width)
      const tracks = gridTracks(columns, hint.columnGap ?? 0, box.width - Number(hint.left ?? 0) - right)
      children.push({ tag: 'div', decls: [['display', 'grid'], ['grid-template-columns', tracks], ['margin-right', px(right)], ['column-gap', px(hint.columnGap ?? 0)], ['row-gap', px(hint.rowGap ?? 0)], ['margin-top', px(hint.gap?.[0] ?? 0)], ['margin-left', px(Number(hint.left ?? 0))]], children: items.map(item => build(item, [], { fill: true })) })
    } else {
      const laid = flow(node, hint.flow, hint.gap, hint.align === 'center', box.width)
      decls.push(...laid.decls)
      children.push(...laid.children)
    }
    for (const id of hint.pinned ?? []) children.push(build(byId.get(id)!, at(byId.get(id)!, box)))
    if (hint.bottom) decls.push(['padding-bottom', px(hint.bottom)])
    return element(node, 'div', [...decls, ...look, ...backgroundDecls(hint.backgrounds, node.box.x, node.box.y, box)], children)
  }

  /** 宽度由父容器决定也不走样的容器：不是文字、不是整体一幅图，稿面上它的宽度是定下来的（自动布局里「随内容」的宽度要留给内容）。 */
  const stretchable = (child: DesignTreeNode) => child.kind !== 'text' && !context.whole.has(child.id) && planOf(child).mode !== 'leaf' && !child.rotate
    && (!child.flex || (child.flex.flexDirection === 'column' ? child.flex.crossSizing === 'fixed' : child.flex.mainSizing === 'fixed'))

  /**
   * 自上而下的一列内容。返回要写在容器上的声明（内边距、间距）与各项。
   * @param width 容器宽度；@param push 从第几项起贴底。
   */
  const flow = (node: DesignTreeNode, items: LayoutHint['flow'], gaps: readonly number[] | undefined, centred: boolean, width: number, push?: number): { decls: Decl[]; children: SkeletonElement[] } => {
    const list = items ?? [], decls: Decl[] = [], children: SkeletonElement[] = []
    const singles = list.filter((item): item is string => typeof item === 'string').map(id => byId.get(id)!)
    // 只有整列都是单项时才共享左右内边距。混排的横行和叠放组已按容器原点计算偏移。
    const left = commonGap(singles.map(child => round1(child.box.x - node.box.x)))
    const right = commonGap(singles.map(child => round1(node.box.x + width - child.box.x - child.box.width)))
    const padded = singles.length === list.length && left !== undefined && right !== undefined && left + right > 0 && left + right <= width * 0.5
    const inner = padded ? width - left - right : width
    if (padded) {
      if (left) decls.push(['padding-left', px(left)])
      if (right) decls.push(['padding-right', px(right)])
    }
    // 间距：第一项到顶写成上内边距；其余间距都相等时写成 gap，否则各项写上外边距。
    const uniformGap = push === undefined ? commonGap((gaps ?? []).slice(1)) : undefined
    if ((gaps?.[0] ?? 0) > 0 && push !== 0) decls.push(['padding-top', px(gaps![0]!)])
    if (uniformGap) decls.push(['gap', px(uniformGap)])
    for (const [order, item] of list.entries()) {
      const gap = gaps?.[order] ?? 0
      const top: Decl[] = push === order ? [['margin-top', 'auto']] : order === 0 ? (gap < 0 ? [['margin-top', px(gap)]] : []) : uniformGap !== undefined || gap === 0 ? [] : [['margin-top', px(gap)]]
      if (typeof item === 'string') {
        const child = byId.get(item)!
        const before = round1(child.box.x - node.box.x), after = round1(node.box.x + width - child.box.x - child.box.width)
        const fills = padded || (before === 0 && after === 0)
        // 两侧留白相同：这一项是居中的。占了容器大半、宽度又是定下来的容器，写成两侧外边距并撑满中间——
        // 「距左 21、宽 707」读不出它是居中的，容器宽度一变它就偏到一边；随内容宽度的（胶囊、按钮）与图片用居中对齐。
        const middle = before === after
        const spans = !fills && before >= 0 && after >= 0 && (centred || middle) && stretchable(child) && child.box.width >= width * 0.6
        const side: Decl[] = fills ? [] : spans ? [['margin-left', px(before)], ['margin-right', px(after)]] : middle ? [['align-self', 'center']] : before === 0 ? [['align-self', 'flex-start']]
          : after === 0 ? [['align-self', 'flex-end']] : [['margin-left', px(before)], ['align-self', 'flex-start']]
        children.push(build(child, [...top, ...side], { innerWidth: fills || child.kind === 'text' ? inner : undefined, fill: (fills || spans) && child.kind !== 'text', centred }))
        continue
      }
      if ('row' in item) { children.push(row(node, item, top, width)); continue }
      children.push(pile(node, item, top))
    }
    return { decls, children }
  }

  /** 一行：横向 flex。整行居中时用居中对齐，各项间距相等时写 gap，各项纵向都居中时用居中对齐而不写上外边距。 */
  const row = (container: DesignTreeNode, item: LayoutRow, top: Decl[], width: number): SkeletonElement => {
    const nodes = item.row.map(id => byId.get(id)!), first = nodes[0]!, last = nodes.at(-1)!
    const rowTop = Math.min(...nodes.map(child => child.box.y)), rowBottom = Math.max(...nodes.map(child => child.box.y + child.box.height))
    const left = first.box.x - container.box.x, right = container.box.x + width - last.box.x - last.box.width
    const centredY = nodes.every(({ box }) => round1(box.y - rowTop) === round1(rowBottom - box.y - box.height))
    const decls: Decl[] = [...top, ['display', 'flex'], ['align-items', centredY ? 'center' : 'flex-start']]
    const share = context.flexibleRows?.has(container.id) && left >= 0 && right >= 0 && nodes.every(stretchable)
    if (share) decls.push(['padding-left', px(left)], ['padding-right', px(right)])
    else if (left > 0 && round1(left - right) === 0) decls.push(['justify-content', 'center'])
    else if (left > 0) decls.push(['padding-left', px(left)])
    if (typeof item.gap === 'number' && item.gap > 0) decls.push(['gap', px(item.gap)])
    // 这一行排出了容器（横向滑动的列表）：横向滚动，各项不随容器收缩——否则定宽的项被压窄，后面的整组跟着往左挪。
    const scrolls = nodes.length > 1 && right < -NEAR
    if (scrolls) decls.push(['overflow-x', 'auto'])
    return { tag: 'div', decls, children: nodes.map((child, order) => build(child, [
      ...(share ? [['flex', '1'] as Decl, ['min-width', '0'] as Decl] : []),
      ...(scrolls && child.kind !== 'text' ? [['flex', 'none'] as Decl] : []),
      ...(centredY || child.box.y === rowTop ? [] : [['margin-top', px(child.box.y - rowTop)] as Decl]),
      ...(order && typeof item.gap !== 'number' ? [['margin-left', px(child.box.x - (nodes[order - 1]!.box.x + nodes[order - 1]!.box.width))] as Decl] : []),
    ], { inRow: true, fill: share })) }
  }

  /** 互相重叠的一组：定高盒子里定位。 */
  const pile = (container: DesignTreeNode, item: LayoutPile, top: Decl[]): SkeletonElement => {
    const nodes = item.overlay.map(id => byId.get(id)!), pileTop = Math.min(...nodes.map(child => child.box.y))
    return { tag: 'div', name: '叠放组', decls: [...top, ['position', 'relative'], ['height', px(item.height)]], children: nodes.map(child => build(child, at(child, { x: container.box.x, y: pileTop, width: visibleBox(container).width, height: item.height }))) }
  }

  // 等宽且刚好排满的网格交给浏览器均分，避免小屏上仍按原稿列宽排版。
  function gridTracks(columns: DesignTreeNode[], gap: number, available: number) {
    const occupied = columns.reduce((sum, item) => sum + item.box.width, 0) + (columns.length - 1) * gap
    if (round1(occupied - available) === 0 && columns.every(item => round1(item.box.width - columns[0]!.box.width) === 0)) return 'repeat(' + columns.length + ', minmax(0, 1fr))'
    return columns.map(item => px(item.box.width)).join(' ')
  }

  const page = build(root, [['margin-left', 'auto'], ['margin-right', 'auto']])
  // 流式页面以设计宽度为上限，避免把整页锁成固定尺寸的画布。
  if (page.decls.some(([key]) => key === 'display')) {
    page.decls = page.decls.map(([key, value]) => key === 'width' ? ['max-width', value] : [key, value])
  }
  page.tag = 'main'
  // 画板会裁掉伸到外面的内容（比页面宽的光效、彩带、底纹）：页面根不裁的话，这些图层会把页面横向撑宽，手机上能左右拖动。
  if (!page.decls.some(([property]) => property === 'overflow' || property === 'overflow-x')) page.decls.push(['overflow', 'hidden'])
  if (baseFamily) page.decls.push(['font-family', fontStack(baseFamily)])
  return page
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (value: string) => escapeHtml(value).replace(/"/g, '&quot;')
/**
 * Vue 模板里的文字。模板编译会把文字里的换行连同前后的空白并成一个空格（写了 white-space: pre-line 也保不住，
 * 分两行的标题、分段的说明到了页面上成了一行），「{{」还会被当成插值：这两种写成字符串表达式，
 * 换行是字符串里的 \n，渲染到页面上才是真的换行。尖括号、& 与右花括号写成转义，免得被模板当成标签或插值的结尾。
 */
export const vueText = (value: string) => /[\n\r]|\{\{/.test(value) ? '{{ ' + JSON.stringify(value).replace(/[<>&}]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')) + ' }}' : escapeHtml(value)

/** 预览用的 HTML：行内样式、px。素材按项目内路径引用，把项目根目录当站点根就能打开。 */
export function skeletonHtml(page: SkeletonElement): string {
  const render = (element: SkeletonElement): string => {
    const attrs = [element.id ? ' data-design="' + escapeAttribute(element.id) + '"' : '', ...Object.entries(element.attrs ?? {}).map(([key, value]) => ' ' + key + '="' + escapeAttribute(value) + '"'), element.decls.length ? ' style="' + escapeAttribute(element.decls.map(([property, value]) => property + ':' + value).join(';')) + '"' : ''].join('')
    if (element.tag === 'img') return '<img' + attrs + '>'
    return '<' + element.tag + attrs + '>' + (element.text !== undefined ? escapeHtml(element.text) : element.children.map(render).join('')) + '</' + element.tag + '>'
  }
  return '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>页面骨架预览</title><style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;padding:0}p{margin:0}img{display:block;max-width:none}</style></head><body>' + render(page) + '</body></html>'
}

/** 写进 Tailwind 任意值时：空格换成下划线。 */
const arbitrary = (value: string) => value.trim().replace(/,\s+/g, ',').replace(/\s+/g, '_')
const keywords: Record<string, Record<string, string>> = {
  position: { relative: 'relative', absolute: 'absolute' },
  display: { flex: 'flex', grid: 'grid' },
  'flex-direction': { column: 'flex-col', row: 'flex-row' },
  'align-items': { center: 'items-center', 'flex-start': 'items-start', 'flex-end': 'items-end', stretch: 'items-stretch', baseline: 'items-baseline' },
  'justify-content': { center: 'justify-center', 'flex-start': 'justify-start', 'flex-end': 'justify-end', 'space-between': 'justify-between', 'space-around': 'justify-around' },
  'align-self': { center: 'self-center', 'flex-start': 'self-start', 'flex-end': 'self-end', stretch: 'self-stretch' },
  'flex-wrap': { wrap: 'flex-wrap' },
  flex: { none: 'shrink-0', '1': 'flex-1' },
  'min-width': { '0': 'min-w-0' }, 'max-width': { none: 'max-w-none' },
  width: { '100%': 'w-full' }, height: { '100%': 'h-full' },
  overflow: { hidden: 'overflow-hidden' },
  'overflow-x': { auto: 'overflow-x-auto' },
  isolation: { isolate: 'isolate' },
  'z-index': { '-1': '-z-[1]' },
  'white-space': { nowrap: 'whitespace-nowrap', 'pre-line': 'whitespace-pre-line' },
  'text-overflow': { ellipsis: 'text-ellipsis' },
  'background-clip': { text: 'bg-clip-text' }, '-webkit-background-clip': { text: '' },
  'text-align': { center: 'text-center', right: 'text-right' },
  'margin-top': { auto: 'mt-auto' }, 'margin-left': { auto: 'ml-auto' }, 'margin-right': { auto: 'mr-auto' },
}
const prefixes: Record<string, string> = {
  width: 'w', height: 'h', 'min-width': 'min-w', 'max-width': 'max-w', 'min-height': 'min-h', 'max-height': 'max-h', left: 'left', top: 'top', right: 'right', bottom: 'bottom', gap: 'gap', 'column-gap': 'gap-x', 'row-gap': 'gap-y',
  'margin-top': 'mt', 'margin-left': 'ml', 'margin-right': 'mr', 'margin-bottom': 'mb', 'padding-top': 'pt', 'padding-bottom': 'pb', 'padding-left': 'pl', 'padding-right': 'pr', padding: 'p',
  'line-height': 'leading', 'letter-spacing': 'tracking', 'border-radius': 'rounded', background: 'bg', 'box-shadow': 'shadow', opacity: 'opacity', 'grid-template-columns': 'grid-cols',
}

/**
 * 一条声明写成 Tailwind 类。
 * @param unit 把设计稿像素写成任务单位（如 28 → 28rpx）。
 */
export function declClass([property, value]: Decl, unit: (px: number) => string): string {
  const keyword = keywords[property]?.[value]
  if (keyword !== undefined) return keyword
  const converted = value.replace(/(-?\d+(?:\.\d+)?)px/g, (_match, number: string) => (Number(number) === 0 ? '0' : unit(Number(number))))
  const negative = /^-\d/.test(converted) && ['margin-top', 'margin-left', 'margin-right', 'margin-bottom', 'left', 'top', 'right', 'bottom'].includes(property)
  if (property === 'font-size') return 'text-[length:' + arbitrary(converted) + ']'
  if (property === 'color') return 'text-[' + arbitrary(converted) + ']'
  if (property === 'font-weight') return 'font-[' + converted + ']'
  if (property === 'grid-template-columns') return 'grid-cols-[' + arbitrary(converted).replace(/repeat\((\d+),/, 'repeat($1,') + ']'
  // 带图片、位置尺寸或多层的背景写成任意属性：bg-[url(…)_0_0_/_100px_50px_no-repeat] 会被 Tailwind 当成颜色，
  // 编译出 background-color: url(…) 这种无效声明，背景图在真实页面上整张丢掉（预览页用行内样式，看不出来）。
  if (property === 'background' && (/url\(/.test(value) || /\s\/\s/.test(value))) return '[background:' + arbitrary(converted) + ']'
  const prefix = prefixes[property]
  if (prefix) return (negative ? '-' : '') + prefix + '-[' + arbitrary(negative ? converted.slice(1) : converted) + ']'
  return '[' + property + ':' + arbitrary(converted) + ']'
}

/**
 * 交给项目的 Vue 模板：Tailwind 类、任务单位、每个设计节点带 data-design。
 * 图片的 src 是导出素材在项目里的原路径（以 / 开头）：复制进项目的素材目录后改成实际路径。
 */
export function skeletonVue(page: SkeletonElement, unit: (px: number) => string): string {
  const render = (element: SkeletonElement, depth: number): string => {
    const pad = '  '.repeat(depth), classes = element.decls.map(decl => declClass(decl, unit)).filter(Boolean)
    // margin-left 与 margin-right 都是 auto：合成 mx-auto。
    const merged = classes.includes('ml-auto') && classes.includes('mr-auto') ? ['mx-auto', ...classes.filter(name => name !== 'ml-auto' && name !== 'mr-auto')] : classes
    const attrs = [merged.length ? ' class="' + merged.join(' ') + '"' : '', ...Object.entries(element.attrs ?? {}).map(([key, value]) => ' ' + key + '="' + escapeAttribute(value) + '"'), element.id ? ' data-design="' + escapeAttribute(element.id) + '"' : ''].join('')
    const comment = element.name && element.children.length && element.tag !== 'span' && element.tag !== 'p' ? pad + '<!-- ' + element.name.replace(/--/g, '—') + ' -->\n' : ''
    if (element.tag === 'img') return pad + '<img' + attrs + '>\n'
    if (element.text !== undefined) return pad + '<' + element.tag + attrs + '>' + vueText(element.text) + '</' + element.tag + '>\n'
    if (!element.children.length) return pad + '<' + element.tag + attrs + ' />\n'
    return comment + pad + '<' + element.tag + attrs + '>\n' + element.children.map(child => render(child, depth + 1)).join('') + pad + '</' + element.tag + '>\n'
  }
  return '<!--\n  页面骨架：设计工作室按布局方案生成。排布方式、间距、尺寸策略与文字内容已经写好——\n  以它为起点实现页面：拆成组件、补交互与语义标签、把图片的 src 换成复制进项目后的路径；\n  不要改回绝对定位，也不要给文字和随内容走的容器补宽高。\n-->\n<template>\n' + render(page, 1) + '</template>\n'
}

/** 骨架里各类写法的数量：有多少元素定位、多少元素写了宽度或高度。 */
export function skeletonCensus(page: SkeletonElement): { elements: number; absolute: number; fixedWidth: number; fixedHeight: number; text: number } {
  const census = { elements: 0, absolute: 0, fixedWidth: 0, fixedHeight: 0, text: 0 }
  const visit = (element: SkeletonElement) => {
    census.elements += 1
    if (element.decls.some(([property, value]) => property === 'position' && value === 'absolute')) census.absolute += 1
    if (element.tag !== 'img' && element.decls.some(([property]) => property === 'width')) census.fixedWidth += 1
    if (element.tag !== 'img' && element.decls.some(([property]) => property === 'height')) census.fixedHeight += 1
    if (element.text !== undefined) census.text += 1
    for (const child of element.children) visit(child)
  }
  visit(page)
  return census
}
