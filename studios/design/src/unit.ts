/**
 * 基础单位：一次还原任务里所有尺寸用什么单位写。
 * rpx = 移动端稿，设计稿宽度记为 750rpx，随屏幕宽度等比缩放；px = 桌面稿，稿面像素原样写。
 * 单位必须由用户给出：需求里写了就用，没写时工作室先问，不替用户选，也不沿用上次的选择。
 * 纯数据与判断逻辑，提示词查看页也会打包它，不能引入 node 模块。
 */

export type DesignUnit = 'rpx' | 'px'

/** 一次任务的单位取值及换算。 */
export interface UnitPlan {
  unit: DesignUnit
  /** 单位从哪来：request = 需求原文里写了；answer = 工作室提问后用户回答的。 */
  source: 'request' | 'answer'
  /** 设计稿根节点宽度（px）；预读之前不知道，换算系数随之缺省。 */
  designWidth?: number
  /** 稿面 1px 等于多少个单位：rpx 时为 750 / 设计稿宽度（750 稿是 1，375 稿是 2），px 时恒为 1。 */
  factor?: number
  /** 项目里是否已经有把 rpx 换成浏览器长度的构建配置；px 时不涉及。 */
  projectReady?: boolean
}

/** rpx 的基准：整张设计稿的宽度等于这么多 rpx。 */
export const RPX_BASE = 750
/** 小屏复测的视口宽度：compare 在设计稿宽度之外再用它测一轮，核对页面是否等比缩放。 */
export const NARROW_WIDTH = 375

export const unitOptions: readonly { value: DesignUnit; label: string; description: string }[] = [
  { value: 'rpx', label: 'rpx', description: '移动端稿：设计稿宽度记为 750rpx，页面随屏幕宽度等比缩放' },
  { value: 'px', label: 'px', description: '桌面稿：按稿面像素原样实现，不随屏幕缩放' },
]

/** 校验并归一工具参数里的取值；空值返回 undefined。 */
export function unitValue(value: unknown): DesignUnit | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const text = String(value).trim().toLowerCase()
  if (text !== 'rpx' && text !== 'px') throw new Error('基础单位只能是 rpx 或 px')
  return text
}

const token = '(?<![A-Za-z0-9])(rpx|px)(?![A-Za-z0-9])'
/** 需求里指明单位的写法：「单位 rpx」「单位：px」「基础单位用 rpx」「使用 rpx」「按 px 实现」「rpx 单位」「unit: rpx」。 */
const statements = [
  new RegExp('(?:单位|單位|unit)\\s*(?:[:：=]|为|為|是|用|使用|采用|採用)?\\s*' + token, 'gi'),
  new RegExp('(?:使用|采用|採用|改用|用|按)\\s*' + token + '(?!\\s*[*×xX]\\s*\\d)', 'gi'),
  new RegExp(token + '\\s*(?:单位|單位|为单位|為單位|作单位|方案|适配|適配)', 'gi'),
]

/**
 * 需求原文里指明的基础单位；没有提到，或同时提到两种时返回 undefined（交给提问）。
 * 只认带「单位 / 使用 / 按」这类说法的写法：「容差 2px」「间距改成 24px」里的 px 是数值，不是单位选择。
 */
export function requestedUnit(request: string): DesignUnit | undefined {
  const found = new Set<DesignUnit>()
  for (const pattern of statements) for (const match of request.matchAll(pattern)) found.add(match[1]!.toLowerCase() as DesignUnit)
  return found.size === 1 ? [...found][0] : undefined
}

/**
 * 决定本次任务的单位。需求原文里写了的直接用；工具参数只有在「工作室刚问过」之后才算数——
 * 否则参数是模型自己填的，等于替用户做了选择。
 * @param asked 本会话上一次调用是否刚返回过单位提问。
 */
export function resolveUnit(options: { explicit?: unknown; request?: string; asked?: boolean }): { unit: DesignUnit; source: UnitPlan['source'] } | undefined {
  const requested = requestedUnit(options.request ?? '')
  if (requested) return { unit: requested, source: 'request' }
  const explicit = unitValue(options.explicit)
  if (explicit && options.asked) return { unit: explicit, source: 'answer' }
  return undefined
}

/**
 * 没带单位时返回给模型、由它原样转述给用户的提问。
 * @param last 本项目上次用的单位：只用来把它排在第一位，不代替用户回答。
 */
export function unitQuestion(last?: DesignUnit): { question: string; options: typeof unitOptions[number][]; instructions: string } {
  const options = [...unitOptions].sort((a, b) => Number(b.value === last) - Number(a.value === last))
  return {
    question: '本次设计稿使用哪种基础单位？',
    options,
    instructions: '还没有开始读取设计稿。本次任务缺少基础单位：把 question 和 options 原样问用户（rpx = 移动端稿、随屏幕等比缩放；px = 桌面稿、原样像素），不要自己替用户选，也不要根据设计稿宽度、项目类型或上次的选择推断。'
      + '用户回答后重新调用 design_workspace：request 保持用户原来的需求原文，unit 传用户选的值。在此之前不要读取 MasterGo、不要修改任何文件。',
  }
}

/** 预读得到设计稿宽度后补全换算系数。 */
export function withDesignWidth(plan: UnitPlan, designWidth: number | undefined): UnitPlan {
  if (!designWidth) return plan
  return { ...plan, designWidth, factor: plan.unit === 'rpx' ? Math.round(RPX_BASE / designWidth * 10000) / 10000 : 1 }
}

/** 把稿面像素换成本次任务的写法，如 343 → 343rpx（750 稿）或 686rpx（375 稿）。 */
export function toUnit(px: number, plan: UnitPlan): string {
  const value = Math.round(px * (plan.factor ?? 1) * 100) / 100
  return value + plan.unit
}

/** 项目配置文件里是否已经出现 rpx 的转换（构建插件或自写的 PostCSS / Vite 处理）。只看文本，不执行项目代码。uni-app 原生支持 rpx，不用配置。 */
export function projectConvertsRpx(config: Readonly<Record<string, unknown>>, dependencies: Readonly<Record<string, string>>): boolean {
  if (Object.keys(dependencies).some(name => name === '@dcloudio/uni-app' || /rpx/i.test(name))) return true
  return Object.entries(config).some(([name, value]) => /(?:nuxt|vite|postcss)\.config\./.test(name) && typeof value === 'string' && /rpx/i.test(value))
}

/**
 * rpx 的接入方式：浏览器不认识 rpx，需要在构建时换成按视口宽度计算的长度。
 * 给出的是一段可以直接放进项目的 PostCSS 插件，换算基准是「视口宽度与上限中较小的一个」，桌面端因此限宽。
 * @param maxWidth 桌面端的最大页面宽度（px），默认等于 rpx 基准 750。
 */
export function rpxSetup(maxWidth = RPX_BASE): { file: string; code: string; register: string; note: string } {
  const code = [
    '/**',
    ' * 把样式里的 rpx 换成随视口缩放的长度：750rpx 等于视口宽度，桌面端最多放大到 ' + maxWidth + 'px。',
    ' * 写法：Nrpx → calc(N * var(--rpx))；--rpx 在 :root 上定义，一处即可改上限。',
    ' */',
    'const rpx = () => ({',
    "  postcssPlugin: 'design-rpx',",
    '  Declaration(decl) {',
    "    if (decl.value.includes('rpx')) decl.value = decl.value.replace(/(-?\\d*\\.?\\d+)rpx\\b/g, (_, n) => (Number(n) === 0 ? '0' : 'calc(' + n + ' * var(--rpx))'))",
    '  },',
    '})',
    'rpx.postcss = true',
    'export default rpx',
  ].join('\n')
  return {
    file: 'postcss/rpx.mjs',
    code,
    register: "nuxt.config.ts：postcss: { plugins: { [fileURLToPath(new URL('./postcss/rpx.mjs', import.meta.url))]: {} } }；纯 Vite 项目：vite.config.ts 的 css.postcss.plugins 里加 rpx()。全局样式入口加一行 :root { --rpx: calc(min(100vw, " + maxWidth + 'px) / ' + RPX_BASE + ') }',
    note: '接入后先确认生效：在浏览器里量页面根元素（w-[750rpx]）的宽度，375 宽的视口下应为 375px。design_review(stage=compare) 会做同样的核对，没生效时直接报「rpx 没有被转换」。',
  }
}

/** 实现文件里不该出现的尺寸写法。check 用它核对模板、样式与页面头部设置。 */
export function unitIssues(file: string, source: string, plan: Pick<UnitPlan, 'unit'>): string[] {
  if (plan.unit !== 'rpx') return []
  const issues: string[] = []
  const code = source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  // 一、写死的像素长度：Tailwind 任意值、内联 style、<style> 块。0 与 1px 的发丝线放行。
  const pixels = new Map<string, number>()
  const note = (value: string) => { if (!/^(?:0|0?\.\d+|1)px$/.test(value.replace(/^-/, ''))) pixels.set(value, (pixels.get(value) ?? 0) + 1) }
  for (const [, body] of code.matchAll(/\[([^\]\n]*\d(?:px)[^\]\n]*)\]/g)) for (const [value] of body!.matchAll(/-?\d*\.?\d+px\b/g)) note(value)
  for (const [, , body] of code.matchAll(/\bstyle=(["'])([^"']*)\1/g)) for (const [value] of body!.matchAll(/-?\d*\.?\d+px\b/g)) note(value)
  for (const [, body] of code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) for (const [value] of body!.matchAll(/-?\d*\.?\d+px\b/g)) note(value)
  if (pixels.size) {
    const list = [...pixels].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([value, count]) => value + (count > 1 ? '×' + count : '')).join('、')
    issues.push(file + '：本次基础单位是 rpx，却写了 ' + [...pixels.values()].reduce((sum, count) => sum + count, 0) + ' 处固定像素（' + list + (pixels.size > 8 ? ' 等' : '') + '）；按换算系数改成 rpx，只有 0 与 1px 的细线可以保留')
  }
  // 二、rem / vw 另起一套缩放：同一页面里两套单位混用，小屏下各走各的比例。
  const others = [...code.matchAll(/\[[^\]\n]*?(-?\d*\.?\d+(?:rem|vw))[^\]\n]*\]/g)].map(match => match[1]!)
  for (const [, body] of code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) for (const [value] of body!.matchAll(/-?\d*\.?\d+(?:rem|vw)\b/g)) others.push(value)
  if (others.length > 3) issues.push(file + '：本次基础单位是 rpx，却有 ' + others.length + ' 处用 rem / vw 写尺寸（如 ' + [...new Set(others)].slice(0, 4).join('、') + '）；统一改成 rpx，不要另起一套缩放')
  // 三、靠根字号或整体缩放适配屏幕：文字容器会继承被放大的根字号，行框被撑高；缩放后的点击区域与滚动高度也不对。
  if (/font-size\s*:\s*(?:min|max|clamp|calc)\([^)]*vw|htmlAttrs\s*:\s*\{[^}]*font-size/.test(code)) issues.push(file + '：用根字号（html 的 font-size 随视口变化）做整页缩放；本次基础单位是 rpx，去掉根字号设置，尺寸直接写 rpx')
  if (/\bscale\(\s*(?:calc|var)\(|transform\s*:\s*scale\([^)]*(?:vw|innerWidth)/.test(code)) issues.push(file + '：用 transform: scale 做整页缩放；本次基础单位是 rpx，尺寸直接写 rpx')
  // 四、图片只有 width / height 属性：属性是固定像素，不随屏幕缩放，小屏下图片比周围内容大。
  let fixedImages = 0
  for (const [, attrs] of code.matchAll(/<img\b([^>]*)>/g)) {
    if (!/\s(?:width|height)=["']?\d/.test(attrs!)) continue
    // 尺寸写在哪都算：Tailwind 尺寸类、内联样式、动态绑定，或文件自己的 <style> 里按类名写（有 class 且文件带样式块时不深究）。
    const sized = /\bclass="[^"]*\b(?:w|h|size|min-w|max-w)-(?:\[|full|auto|screen|\d)/.test(attrs!) || /\bstyle="[^"]*\b(?:width|height)\s*:/.test(attrs!) || /\s:(?:class|style)=/.test(attrs!) || (/\bclass="/.test(attrs!) && /<style\b/.test(code))
    if (!sized) fixedImages += 1
  }
  if (fixedImages) issues.push(file + '：' + fixedImages + ' 张图片只写了 width / height 属性、没有在 class 或样式里写尺寸；属性是固定像素，不随屏幕缩放，改成 w-[…rpx] h-[…rpx]（属性可以保留，用来占位）')
  return issues
}
