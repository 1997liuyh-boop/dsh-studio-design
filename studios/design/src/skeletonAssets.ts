/**
 * 确认还原方案之后，把页面骨架用到的切图放进项目的静态资源目录，并把骨架里的图片地址改成页面能直接用的地址。
 * 以前这一步交给模型：几十张图逐张复制、逐处改 src，一张稿要花掉好几分钟，还容易漏改或改错文件名。
 * 这件事没有任何需要判断的地方，工作室自己做。
 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { COMPONENT_NAME, STYLES_IMPORT, type Stack } from './skeletonStack.ts'

export interface PlacedAssets {
  /** 素材放进了项目的哪个目录（相对项目根）。 */
  dir: string
  /** 页面里引用这些素材的地址前缀。 */
  base: string
  /** 放进去的文件数。 */
  files: number
  /** 骨架里引用了、但导出目录里没有的文件。 */
  missing: string[]
  /** uni-app：写在样式表里当背景、又不小于 40KB 的图（相对项目根）。小程序端只有 40KB 以内的本地背景图会被转成 base64，这些显示不出来。 */
  heavyBackgrounds?: string[]
}

/** 骨架里指向导出目录的图片地址：src="…" 与背景里的 url(…) 两种写法都是原样的路径。 */
const EXPORT_URL = /\/\.mastergo\/export\/[^"')\s]+?\.(?:png|jpe?g|webp|svg|gif|avif)(?=["')\s])/gi

const exists = async (path: string) => { try { await stat(path); return true } catch { return false } }

/** 目录名只留字母数字：静态资源目录里带中文的路径，有的构建工具与小程序平台不认。文件名不动——比对靠文件名认图。 */
export function assetTarget(relative: string): string {
  const parts = relative.split('/').filter(Boolean), name = parts.pop() ?? ''
  return [...parts.map(part => part.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '') || 'x'), name].join('/')
}

/** 项目的静态资源目录与对应的地址前缀：uni-app 是 static，其余（Nuxt、Vite）是 public。 */
export async function staticHome(root: string, platform: string, slug: string): Promise<{ dir: string; base: string }> {
  if (platform === 'uniapp') return { dir: (await exists(join(root, 'src/pages.json')) ? 'src/static' : 'static') + '/design/' + slug, base: '/static/design/' + slug }
  return { dir: 'public/design/' + slug, base: '/design/' + slug }
}

/**
 * 把骨架引用的导出素材复制进项目，并改写骨架里的地址。
 * 重复调用是安全的：改写过的骨架里已经没有导出目录的地址，直接返回上次放好的位置。
 * @param uniappCss 骨架是 uni-app 的写法：样式表里的背景图地址写成 @/static/…（uni-app 只对 @ 开头与相对路径的本地背景图做 base64 转换，
 *   小程序端的样式表不能直接引用本地文件）；image 的 src 仍是 /static/…。
 */
export async function placeSkeletonAssets(root: string, platform: string, rootId: string, skeleton: string, styles?: string, uniappCss = false): Promise<PlacedAssets | undefined> {
  // 样式另放一个文件的技术栈（React + CSS Modules）：背景图的地址写在样式表里，两个文件一起改。
  const files: { path: string; source: string }[] = []
  for (const path of [skeleton, ...(styles ? [styles] : [])]) {
    try { files.push({ path, source: await readFile(join(root, path), 'utf8') }) } catch { if (path === skeleton) return undefined }
  }
  const source = files.map(file => file.source).join('\n')
  const home = await staticHome(root, platform, rootId.replace(/[^A-Za-z0-9]+/g, '-'))
  const found = [...new Set(source.match(EXPORT_URL) ?? [])]
  // uni-app：当背景用的图里不小于 40KB 的，小程序端显示不出来——列出来交给还原说明。paths 相对放好的目录。
  const heavyOf = async (paths: Iterable<string>): Promise<{ heavyBackgrounds?: string[] }> => {
    const heavy: string[] = []
    if (uniappCss) for (const path of new Set(paths)) {
      try { if ((await stat(join(root, home.dir, path))).size >= 40 * 1024) heavy.push(home.dir + '/' + path) } catch { /* 读不到大小的不列 */ }
    }
    return heavy.length ? { heavyBackgrounds: heavy } : {}
  }
  if (!found.length) {
    const base = home.base.replace(/[/.]/g, '\\$&')
    const placed = new Set(source.match(new RegExp(base + '/[^"\')\\s]+', 'g')) ?? [])
    return placed.size ? { ...home, files: placed.size, missing: [], ...await heavyOf([...source.matchAll(new RegExp('url\\(@' + base + '/([^)\\s]+)\\)', 'g'))].map(match => match[1]!)) } : undefined
  }
  const targets = new Map<string, string>(), taken = new Map<string, string>(), missing: string[] = []
  for (const url of found) {
    const relative = url.replace(/^\/\.mastergo\/export\//, '')
    let target = assetTarget(relative)
    // 两个不同的导出文件落到同一个目标名（目录名去掉中文后相同）：后来的换一个目录。
    for (let index = 2; taken.has(target) && taken.get(target) !== relative; index += 1) target = assetTarget(relative).replace(/^([^/]+)/, '$1-' + index)
    const from = join(root, '.mastergo/export', relative), to = join(root, home.dir, target)
    if (!await exists(from)) { missing.push(url.slice(1)); continue }
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to)
    taken.set(target, relative)
    targets.set(url, home.base + '/' + target)
  }
  if (!targets.size) return { ...home, files: 0, missing }
  for (const file of files) {
    const rewritten = file.source.replace(EXPORT_URL, (url, offset: number) => { const to = targets.get(url); return !to ? url : uniappCss && file.source.slice(Math.max(0, offset - 4), offset) === 'url(' ? '@' + to : to })
    if (rewritten !== file.source) await writeFile(join(root, file.path), rewritten)
  }
  const backgrounds = [...source.matchAll(/url\((\/\.mastergo\/export\/[^)\s]+)\)/g)].map(match => targets.get(match[1]!)).filter((to): to is string => !!to).map(to => to.slice(home.base.length + 1))
  return { ...home, files: targets.size, missing, ...await heavyOf(backgrounds) }
}

export interface WrittenPage {
  /** 页面文件（相对项目根）。 */
  path: string
  written: boolean
  /** 没写的原因：exists = 文件已经存在（不覆盖用户的页面），invalid = 路径不在项目里或扩展名与技术栈不符，no-skeleton = 骨架读不到。 */
  reason?: 'exists' | 'invalid' | 'no-skeleton'
  /** 样式另放的文件（React + CSS Modules）：和页面写在同一个目录、与页面同名。 */
  styles?: string
}

export interface PageOptions {
  /** 骨架是按哪个技术栈写的；不给时是 Vue（原来的写法）。 */
  stack?: Pick<Stack, 'framework' | 'styles'>
  /** 骨架另放的样式表（React + CSS Modules），相对项目根。 */
  styles?: string
  /** 切图放进了项目的哪里：单页 HTML 把图片地址改成相对页面文件的路径，不起服务直接打开也能看到图。 */
  assets?: { dir: string; base: string }
}

/** 各技术栈的页面文件扩展名。 */
const PAGE_EXTENSION = { vue: /\.vue$/i, uniapp: /\.vue$/i, react: /\.[jt]sx$/i, html: /\.html?$/i }

/** React 组件名取自页面文件名（index / page 这类约定名取所在目录名）：凑不出合法标识符时沿用骨架里的名字。 */
export function componentName(path: string): string {
  const parts = path.split('/'), file = (parts.pop() ?? '').replace(/\.[^.]+$/, '')
  const source = /^(?:index|page|layout)$/i.test(file) ? [...parts].reverse().find(part => /^[A-Za-z]/.test(part) && !/^(?:src|app|pages|views|routes)$/i.test(part)) ?? '' : file
  const name = source.split(/[^A-Za-z0-9]+/).filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join('')
  return /^[A-Z][A-Za-z0-9]*$/.test(name) ? name : COMPONENT_NAME
}

/**
 * 把页面骨架直接写成页面文件。
 * 以前这一步交给模型「把骨架拷成页面」：它常常不拷，而是照着重新敲一遍——敲的过程里丢节点、改排布、把文档流改回定位。
 * 骨架本身就是能跑的页面，工作室自己落盘；模型接手时页面已经在那里，要做的只剩拆组件、接数据和补交互。
 * 已经存在的文件不覆盖：那是用户（或上一次还原）的页面。
 * 各技术栈写出来的东西：Vue 是带 <script setup> 的单文件组件；React 是函数组件（样式表是 CSS Modules 时另写一份同名的 .module.css）；
 * 单页 HTML 是整份文档，图片地址改成相对页面文件的路径。
 * @param page 页面文件路径，相对项目根（如 app/pages/activity.vue、src/pages/Activity.tsx、public/activity.html）。
 * @param title 写进文件头注释的页面名。
 */
export async function writeSkeletonPage(root: string, skeleton: string, page: string, title: string, rootId: string, options: PageOptions = {}): Promise<WrittenPage> {
  const framework = options.stack?.framework ?? 'vue'
  const path = page.trim().split('\\').join('/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')
  const target = resolve(root, path)
  if (!PAGE_EXTENSION[framework].test(path) || !(target + sep).startsWith(resolve(root) + sep) || /(?:^|\/)(?:node_modules|\.mastergo|\.git)\//.test(path)) return { path, written: false, reason: 'invalid' }
  if (await exists(target)) return { path, written: false, reason: 'exists' }
  let source: string
  try { source = await readFile(join(root, skeleton), 'utf8') } catch { return { path, written: false, reason: 'no-skeleton' } }
  const about = title.replace(/\s+/g, ' ').replace(/--/g, '—').replace(/\*\//g, '* /').slice(0, 60) + '：设计工作室按设计稿（节点 ' + rootId + '）生成的页面结构，排布、尺寸、文字与切图地址都已经写好。'
  const keep = '在这份文件上拆组件、接数据、补交互；不要重新排版。data-design 是比对用的节点标记，保留。'
  if (framework === 'vue' || framework === 'uniapp') {
    // 模板之后的内容原样带上：样式写在 <style scoped> 里的技术栈，样式表就在模板后面。
    const template = source.slice(Math.max(0, source.indexOf('<template>')))
    const head = ['<script setup lang="ts">', '// ' + about, '// ' + keep, '</script>', ''].join('\n')
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, head + '\n' + template)
    return { path, written: true }
  }
  if (framework === 'react') {
    // 骨架开头的说明换成页面的说明；组件名按页面文件名起。
    let body = source.replace(/^(?:\/\/[^\n]*\n)+/, '').replace('export default function ' + COMPONENT_NAME + '(', 'export default function ' + componentName(path) + '(')
    let styles: string | undefined
    if (options.styles) {
      // 样式表跟着页面走：写在页面旁边，文件名与页面同名。
      const sheet = path.replace(/\.[jt]sx$/i, '.module.css')
      if (await exists(resolve(root, sheet))) return { path: sheet, written: false, reason: 'exists' }
      let css: string
      try { css = await readFile(join(root, options.styles), 'utf8') } catch { return { path, written: false, reason: 'no-skeleton' } }
      await mkdir(dirname(target), { recursive: true })
      await writeFile(resolve(root, sheet), '/* ' + about + ' */\n\n' + css)
      body = body.replace("'" + STYLES_IMPORT + "'", "'./" + sheet.split('/').pop() + "'")
      styles = sheet
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, '// ' + about + '\n// ' + keep + '\n' + (styles ? '// 样式在同名的 .module.css 里：拆组件时把用到的规则一起搬走。\n' : '') + body)
    return { path, written: true, ...(styles ? { styles } : {}) }
  }
  // 单页 HTML：整份文档原样写出，只换开头的说明；图片地址改成相对页面文件的路径。
  const note = ['<!--', '  ' + about, '  在这份文件上补交互（可点击的元素换成 button / a，脚本写在页面里）；不要重新排版。data-design 是比对用的节点标记，保留。', ...(source.includes('@tailwindcss/browser') ? ['  Tailwind 用的是浏览器里即时生成样式的 Play CDN，只适合开发与预览；上线前换成构建出来的样式表。'] : []), '-->'].join('\n')
  let body = source.replace(/^(<!DOCTYPE html>\n)<!--[\s\S]*?-->\n/, (_match, doctype: string) => doctype + note + '\n')
  if (options.assets) {
    const folder = relative(dirname(target), resolve(root, options.assets.dir)).split(sep).join('/')
    body = body.split(options.assets.base + '/').join((folder || '.') + '/')
  }
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, body)
  return { path, written: true }
}
