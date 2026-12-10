/**
 * 技术栈：同一棵页面骨架写成哪种代码。
 * 以前只有一种写法——Vue 模板加 Tailwind 类。项目里没装 Tailwind 时页面照样是一堆 Tailwind 类（等于没有样式），
 * 还原方案里却写着「样式写在 <style scoped> 里」，这中间的转写全压在模型身上；React 项目、要一份独立 HTML 的时候则完全用不了。
 * 现在骨架的元素树（排布、尺寸、文字、切图地址）不变，按用户选的技术栈写出来：
 *   框架  Vue 单文件组件 / uni-app 页面（view、text、image）/ React 函数组件（TSX）/ 单页 HTML
 *   样式  Tailwind 类 / 样式表（Vue 是 <style scoped>，React 是 CSS Modules，HTML 是 <style>）
 * 这里是纯计算：识别用户选的技术栈、按项目给默认值、把元素树写成各技术栈的源码。
 */
import { declClass, skeletonVue, vueText, type SkeletonElement } from './layoutSkeleton.ts'

type Decl = [property: string, value: string]

export type StackId = 'vue-tailwind' | 'vue-css' | 'uniapp-css' | 'react-tailwind' | 'react-css' | 'html-tailwind' | 'html-css'
export interface Stack {
  id: StackId
  /** 给用户看的名字。 */
  label: string
  /** uniapp 也是 Vue 单文件组件，只是标签换成 uni-app 的内置组件（小程序里没有 div / span / img）。 */
  framework: 'vue' | 'uniapp' | 'react' | 'html'
  styles: 'tailwind' | 'css'
  /** 骨架与页面文件的扩展名。 */
  extension: '.vue' | '.tsx' | '.html'
}
export const STACKS: readonly Stack[] = [
  { id: 'vue-tailwind', label: 'Vue + Tailwind', framework: 'vue', styles: 'tailwind', extension: '.vue' },
  { id: 'vue-css', label: 'Vue + CSS', framework: 'vue', styles: 'css', extension: '.vue' },
  { id: 'uniapp-css', label: 'uni-app + CSS', framework: 'uniapp', styles: 'css', extension: '.vue' },
  { id: 'react-tailwind', label: 'React + Tailwind', framework: 'react', styles: 'tailwind', extension: '.tsx' },
  { id: 'react-css', label: 'React + CSS Modules', framework: 'react', styles: 'css', extension: '.tsx' },
  { id: 'html-tailwind', label: 'HTML + Tailwind', framework: 'html', styles: 'tailwind', extension: '.html' },
  { id: 'html-css', label: 'HTML + CSS', framework: 'html', styles: 'css', extension: '.html' },
]
/** 旧清单没有记技术栈：那时只有这一种写法。 */
export const LEGACY_STACK: StackId = 'vue-tailwind'
export const stackOf = (value: unknown): Stack | undefined => STACKS.find(stack => stack.id === value)
export const stackIds = STACKS.map(stack => stack.id)

/**
 * 需求里写的技术栈：「技术栈 React + Tailwind」「用 Vue + CSS 实现」「HTML＋Tailwind」「uniapp / css」。
 * 只认「框架 + 样式」连着写的，或以「技术栈」开头的一句；单独出现的 Vue、CSS 这些词不算（需求里到处都是）。
 */
export function requestedStack(request: string): StackId | undefined {
  const framework = '(vue|nuxt|uni-?app|react|next(?:\\.js)?|html|单页|單頁|静态页|靜態頁)', styles = '(tailwind|css\\s*modules?|scoped|样式表|樣式表|css)'
  const pick = (first: string | undefined, second: string | undefined): StackId | undefined => {
    if (!first) return undefined
    const name = first.toLowerCase(), kind = /^uni/.test(name) ? 'uniapp' : /^(?:vue|nuxt)/.test(name) ? 'vue' : /^(?:react|next)/.test(name) ? 'react' : 'html'
    if (!second) return undefined
    const id = kind + '-' + (/tailwind/i.test(second) ? 'tailwind' : 'css')
    // uni-app 配 Tailwind 没有单独的写法：按 Vue + Tailwind 写（H5 的标签）。
    return stackOf(id)?.id ?? (kind === 'uniapp' ? 'vue-tailwind' : undefined)
  }
  // 前面不能紧挨着字母、斜杠或点：网址里的 …/html/css/… 不算。
  const joined = request.match(new RegExp('(?<![\\w/.-])' + framework + '(?:\\s*(?:单文件组件|函数组件|组件))?\\s*(?:\\+|＋|/|／|加|配|搭配)\\s*' + styles, 'i'))
  if (joined) return pick(joined[1], joined[2])
  for (const [, body] of request.matchAll(/(?:技术栈|技術棧|tech\s*stack|stack)\s*(?:用|选|選|改成|换成|換成|为|為|是)?\s*[:：]?\s*([^\n。；;]+)/gi)) {
    const first = body!.match(new RegExp(framework, 'i'))?.[1], second = body!.match(new RegExp(styles, 'i'))?.[1]
    const found = pick(first, second)
    if (found) return found
  }
  return undefined
}

/**
 * 按项目给的默认技术栈：框架看依赖里是 Vue 还是 React，样式看有没有装 Tailwind。
 * uni-app 项目没装 Tailwind 时用 uni-app 的写法（view / text / image）；装了的保持 Vue + Tailwind。
 * 两样都认不出来的项目仍按 Vue（工作室一直是这么做的，依赖写在上层工作区的 Vue 项目也在这一类）；要一份独立的 HTML 由用户点名。
 */
export function defaultStack(project: { framework: string; dependencies: Readonly<Record<string, string>> }): StackId {
  const names = Object.keys(project.dependencies ?? {})
  const tailwind = names.some(name => name === 'tailwindcss' || name.startsWith('@tailwindcss/') || name === '@nuxtjs/tailwindcss')
  const framework = /^(?:nuxt|vue)$/i.test(project.framework) || names.includes('vue') || names.includes('nuxt') ? 'vue' : /^(?:react|next\.js)$/i.test(project.framework) || names.includes('react') ? 'react' : 'vue'
  if (names.includes('@dcloudio/uni-app') && !tailwind) return 'uniapp-css'
  return (framework + '-' + (tailwind ? 'tailwind' : 'css')) as StackId
}

/** 这个项目里说得通的技术栈：项目自己的框架两种样式写法（uni-app 项目再加 uni-app 的写法），加上哪儿都能放的单页 HTML。 */
export function stackChoices(project: { framework: string; dependencies: Readonly<Record<string, string>> }): Stack[] {
  const own = stackOf(defaultStack(project))!.framework, uni = '@dcloudio/uni-app' in (project.dependencies ?? {})
  return STACKS.filter(stack => stack.framework === 'html' || (uni ? stack.framework === 'vue' || stack.framework === 'uniapp' : stack.framework === own))
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (value: string) => escapeHtml(value).replace(/"/g, '&quot;')
/** 样式表里的数值：设计稿像素写成任务单位，0 不带单位——和 Tailwind 任意值里是同一条规矩。 */
const convert = (value: string, unit: (px: number) => string) => value.replace(/(-?\d+(?:\.\d+)?)px/g, (_match, number: string) => (Number(number) === 0 ? '0' : unit(Number(number))))

function tailwindClasses(element: SkeletonElement, unit: (px: number) => string): string[] {
  const classes = element.decls.map(decl => declClass(decl, unit)).filter(Boolean)
  // margin-left 与 margin-right 都是 auto：合成 mx-auto。
  return classes.includes('ml-auto') && classes.includes('mr-auto') ? ['mx-auto', ...classes.filter(name => name !== 'ml-auto' && name !== 'mr-auto')] : classes
}

export interface StyleSheet {
  /** 每个元素用哪个类（没有样式的元素没有）。 */
  names: ReadonlyMap<SkeletonElement, string>
  rules: { name: string; lines: string[] }[]
}

/**
 * 元素树的样式整理成样式表：一个元素一条规则，声明完全相同的元素共用一条（列表里的各项、成对的按钮）。
 * 类名按元素的种类起：页面根是 page，容器 box、文字 text、图片 pic，后面是序号——拆组件时可以换成有意义的名字，规则内容不动。
 * @param selfContained 规则自己带上需要的重置（带内边距或边框的盒子写 box-sizing、段落去掉默认外边距、图片按块级排）：
 *   Vue 的 scoped 样式与 CSS Modules 拆到别的组件里之后，页面级的重置规则够不着它们；独立 HTML 有整页的重置，不用带。
 * @param uniapp 标签是 uni-app 的 view / text / image：没有默认外边距要去掉。
 */
export function styleSheet(page: SkeletonElement, unit: (px: number) => string, selfContained: boolean, uniapp = false): StyleSheet {
  const names = new Map<SkeletonElement, string>(), rules: StyleSheet['rules'] = [], byBody = new Map<string, string>(), counters = new Map<string, number>()
  const visit = (element: SkeletonElement, root: boolean) => {
    const lines = element.decls.map(([property, value]) => property + ': ' + convert(value, unit) + ';')
    if (selfContained) {
      const has = (pattern: RegExp) => element.decls.some(([property]) => pattern.test(property))
      if (element.tag === 'img' && !has(/^display$/)) lines.unshift('display: block;')
      // 浏览器给段落、标题、列表这些标签带了默认外边距。
      if (!uniapp && /^(?:p|h[1-6]|ul|ol|dl|dd|figure|blockquote|pre)$/.test(element.tag) && !has(/^margin$/)) lines.unshift('margin: 0;')
      if (has(/^(?:padding|border(?!-radius|-collapse|-spacing))/) && !has(/^box-sizing$/)) lines.unshift('box-sizing: border-box;')
    }
    if (lines.length || root) {
      const kind = root ? 'page' : element.tag === 'img' ? 'pic' : element.text !== undefined || element.tag === 'p' || element.tag === 'span' ? 'text' : 'box', body = kind + '|' + lines.join('')
      let name = root ? undefined : byBody.get(body)
      if (!name) {
        const order = (counters.get(kind) ?? 0) + 1
        counters.set(kind, order)
        name = root ? 'page' : kind + order
        if (!root) byBody.set(body, name)
        rules.push({ name, lines })
      }
      names.set(element, name)
    }
    for (const child of element.children) visit(child, false)
  }
  visit(page, true)
  return { names, rules }
}

const cssText = (sheet: StyleSheet, indent = '') => sheet.rules.filter(rule => rule.lines.length).map(rule => indent + '.' + rule.name + ' {\n' + rule.lines.map(line => indent + '  ' + line + '\n').join('') + indent + '}\n').join('\n')

/** 骨架文件开头的说明：各技术栈一个意思，注释的写法不同。 */
const NOTE = ['页面骨架：设计工作室按布局方案生成。排布方式、间距、尺寸策略与文字内容已经写好——', '以它为起点实现页面：拆成组件、补交互与语义标签、把图片的地址换成复制进项目后的路径；', '不要改回绝对定位，也不要给文字和随内容走的容器补宽高。']
const comment = (name: string | undefined) => (name ?? '').replace(/--/g, '—').replace(/\*\//g, '* /')

/**
 * HTML / Vue 模板：class 的内容由调用方给。
 * @param tight 行内元素（span）的兄弟之间不留空白。Vue 的模板编译会去掉标签之间带换行的空白，JSX 也会；
 *   原样交给浏览器的 HTML 不会——分段样式的文字各段之间会多出空格，white-space: pre-line 的文字还会多出换行。
 *   'runs' 只收紧子元素全是行内文字的那些（分段样式的文字）：uni-app 的模板同样经过 Vue 编译，这里只是不去赌各端编译器对 text 之间空白的处理。
 * @param vue 输出是 Vue 模板（会经过模板编译）：带换行的文字写成字符串表达式，见 vueText。
 * @param uniapp 标签换成 uni-app 的内置组件：容器与成段的文字是 view，行内文字是 text（text 里只能再套 text），图片是 image。
 *   image 没写宽高时是 320×240，mode 默认 scaleToFill（拉伸填满）——骨架里的图宽高都写了，和 img 一致；只写了一边的用 widthFix / heightFix。
 */
function markup(page: SkeletonElement, classOf: (element: SkeletonElement) => string, depth: number, tight: boolean | 'runs' = false, uniapp = false, vue = false): string {
  const render = (element: SkeletonElement, level: number, bare = false): string => {
    const pad = '  '.repeat(level), name = classOf(element)
    const tag = !uniapp ? element.tag : element.tag === 'img' ? 'image' : element.tag === 'span' ? 'text' : 'view'
    const sized = (property: string) => element.decls.some(([key]) => key === property)
    const mode = uniapp && element.tag === 'img' ? (sized('width') && !sized('height') ? ' mode="widthFix"' : sized('height') && !sized('width') ? ' mode="heightFix"' : '') : ''
    const attrs = [name ? ' class="' + escapeAttribute(name) + '"' : '', ...Object.entries(element.attrs ?? {}).filter(([key]) => !(uniapp && key === 'alt')).map(([key, value]) => ' ' + key + '="' + escapeAttribute(value) + '"'), mode, element.id ? ' data-design="' + escapeAttribute(element.id) + '"' : ''].join('')
    const label = !bare && element.name && element.children.length && element.tag !== 'span' && element.tag !== 'p' ? pad + '<!-- ' + comment(element.name) + ' -->\n' : ''
    if (element.tag === 'img') return pad + (uniapp ? '<image' + attrs + ' />\n' : '<img' + attrs + '>\n')
    if (element.text !== undefined) return pad + '<' + tag + attrs + '>' + (vue ? vueText(element.text) : escapeHtml(element.text)) + '</' + tag + '>\n'
    if (!element.children.length) return pad + '<' + tag + attrs + '></' + tag + '>\n'
    if (tight && (tight === 'runs' ? element.children.every(child => child.tag === 'span') : element.children.some(child => child.tag === 'span'))) return label + pad + '<' + tag + attrs + '>' + element.children.map(child => render(child, level + 1, true).trim()).join('') + '</' + tag + '>\n'
    return label + pad + '<' + tag + attrs + '>\n' + element.children.map(child => render(child, level + 1)).join('') + pad + '</' + tag + '>\n'
  }
  return render(page, depth)
}

/** JSX 里的文字：有花括号、尖括号、引号、换行或首尾空白的写成字符串表达式（JSX 会吃掉换行与连续空白）。 */
const jsxText = (text: string) => /[{}<>&"'\n\r\t\\]|^\s|\s$|\s{2}/.test(text) ? '{' + JSON.stringify(text) + '}' : text
const JSX_ATTRIBUTE: Record<string, string> = { class: 'className', for: 'htmlFor', tabindex: 'tabIndex', srcset: 'srcSet', crossorigin: 'crossOrigin' }

/** JSX：className 由调用方给（字符串字面量或 styles.xxx 表达式）。 */
function jsx(page: SkeletonElement, classOf: (element: SkeletonElement) => string, depth: number): string {
  const render = (element: SkeletonElement, level: number): string => {
    const pad = '  '.repeat(level), name = classOf(element)
    const attrs = [name ? ' className=' + name : '', ...Object.entries(element.attrs ?? {}).map(([key, value]) => ' ' + (JSX_ATTRIBUTE[key] ?? key) + '=' + (/["{}\\\n]/.test(value) ? '{' + JSON.stringify(value) + '}' : '"' + value + '"')), element.id ? ' data-design="' + escapeAttribute(element.id) + '"' : ''].join('')
    // 根元素前面不能放 JSX 注释（return 的括号里只能有一个表达式）：页面名已经在文件开头的说明里。
    const label = element !== page && element.name && element.children.length && element.tag !== 'span' && element.tag !== 'p' ? pad + '{/* ' + comment(element.name) + ' */}\n' : ''
    if (element.tag === 'img' || (element.text === undefined && !element.children.length)) return pad + '<' + element.tag + attrs + ' />\n'
    if (element.text !== undefined) return pad + '<' + element.tag + attrs + '>' + jsxText(element.text) + '</' + element.tag + '>\n'
    return label + pad + '<' + element.tag + attrs + '>\n' + element.children.map(child => render(child, level + 1)).join('') + pad + '</' + element.tag + '>\n'
  }
  return render(page, depth)
}

export interface RenderedSkeleton {
  /** 骨架文件的内容。 */
  main: string
  /** 另放一个文件的样式表（React + CSS Modules）：骨架里按 STYLES_IMPORT 引入，写成页面时换成页面自己的样式文件名。 */
  styles?: string
}
/** React + CSS Modules 的骨架引入样式表的那一行里的文件名：写成页面时整行换掉。 */
export const STYLES_IMPORT = './layout-skeleton.module.css'
/** React 骨架里的组件名：写成页面时按页面文件名换。 */
export const COMPONENT_NAME = 'DesignPage'

/**
 * 把页面骨架写成某个技术栈的源码。
 * @param unit 把设计稿像素写成任务单位（如 28 → 28rpx）。
 * @param meta.title 页面名（HTML 的标题）；meta.width 设计稿宽度（单页 HTML 是移动端稿时，视口按它等比缩放）。
 */
export function renderSkeleton(page: SkeletonElement, stack: Stack, unit: (px: number) => string, meta: { title?: string; width?: number } = {}): RenderedSkeleton {
  // 原来的写法原样保留：同一张稿、同一个技术栈，骨架一个字都不变。
  if (stack.id === 'vue-tailwind') return { main: skeletonVue(page, unit) }
  const sheet = stack.styles === 'css' ? styleSheet(page, unit, stack.framework !== 'html', stack.framework === 'uniapp') : undefined
  const tailwind = (element: SkeletonElement) => tailwindClasses(element, unit).join(' ')
  if (stack.framework === 'uniapp') {
    // 分段样式的文字各段之间不留空白：小程序的 text 会把内容里的换行原样显示。
    return { main: '<!--\n' + NOTE.map(line => '  ' + line + '\n').join('') + '  这是 uni-app 的写法：容器是 view、文字是 text、图片是 image，不要换回 div / span / img。\n  样式在下面的 <style scoped> 里：类名是工作室按元素种类起的（box 容器、text 文字、pic 图片），拆组件时把用到的规则一起搬走。\n-->\n<template>\n' + markup(page, element => sheet!.names.get(element) ?? '', 1, 'runs', true, true) + '</template>\n\n<style scoped>\n' + cssText(sheet!) + '</style>\n' }
  }
  if (stack.framework === 'vue') {
    return { main: '<!--\n' + NOTE.map(line => '  ' + line + '\n').join('') + '  样式在下面的 <style scoped> 里：类名是工作室按元素种类起的（box 容器、text 文字、pic 图片），拆组件时把用到的规则一起搬走。\n-->\n<template>\n' + markup(page, element => sheet!.names.get(element) ?? '', 1, false, false, true) + '</template>\n\n<style scoped>\n' + cssText(sheet!) + '</style>\n' }
  }
  if (stack.framework === 'react') {
    const head = NOTE.map(line => '// ' + line + '\n').join('')
    const body = (classOf: (element: SkeletonElement) => string) => 'export default function ' + COMPONENT_NAME + '() {\n  return (\n' + jsx(page, classOf, 2) + '  )\n}\n'
    if (!sheet) return { main: head + body(element => { const names = tailwind(element); return names ? '"' + escapeAttribute(names) + '"' : '' }) }
    return {
      main: head + '// 样式在同名的 .module.css 里：类名是工作室按元素种类起的（box 容器、text 文字、pic 图片），拆组件时把用到的规则一起搬走。\n' + "import styles from '" + STYLES_IMPORT + "'\n\n" + body(element => { const name = sheet.names.get(element); return name ? '{styles.' + name + '}' : '' }),
      styles: cssText(sheet),
    }
  }
  // 单页 HTML：移动端稿（不超过 800 宽）把视口宽度定成设计稿宽度，手机上整页等比缩放，页面里照稿面像素写。
  const narrow = !!meta.width && meta.width > 0 && meta.width <= 800
  const reset = '*, *::before, *::after { box-sizing: border-box; }\n    html, body { margin: 0; padding: 0; }\n    p { margin: 0; }\n    img { display: block; max-width: none; }\n'
  return { main: [
    '<!DOCTYPE html>',
    '<!--', ...NOTE.map(line => '  ' + line),
    ...(sheet ? [] : ['  Tailwind 用的是浏览器里即时生成样式的 Play CDN，只适合开发与预览；上线前换成构建出来的样式表。']), '-->',
    '<html lang="zh-CN">', '<head>', '  <meta charset="utf-8">',
    '  <meta name="viewport" content="' + (narrow ? 'width=' + Math.round(meta.width!) + ', user-scalable=no' : 'width=device-width, initial-scale=1') + '">',
    '  <title>' + escapeHtml((meta.title ?? '页面').replace(/\s+/g, ' ').slice(0, 60)) + '</title>',
    ...(sheet ? [] : ['  <script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>']),
    // 用 Tailwind 时不另写重置：它自带一套，而且写在层外面的规则会压过工具类（p { margin: 0 } 会盖掉文字上的 mt-[…]）。
    ...(sheet ? ['  <style>', '    ' + reset.trimEnd(), '', cssText(sheet, '    ').trimEnd(), '  </style>'] : []),
    '</head>', '<body>',
    markup(page, element => sheet ? sheet.names.get(element) ?? '' : tailwind(element), 1, true).trimEnd(),
    '</body>', '</html>', '',
  ].join('\n') }
}
