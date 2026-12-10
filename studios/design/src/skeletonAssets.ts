/**
 * 确认还原方案之后，把页面骨架用到的切图放进项目的静态资源目录，并把骨架里的图片地址改成页面能直接用的地址。
 * 以前这一步交给模型：几十张图逐张复制、逐处改 src，一张稿要花掉好几分钟，还容易漏改或改错文件名。
 * 这件事没有任何需要判断的地方，工作室自己做。
 */
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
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
  /** 覆盖了已有的页面：旧文件备份到了哪里（相对项目根）。 */
  replaced?: string
}

export interface PageOptions {
  /** 骨架是按哪个技术栈写的；不给时是 Vue（原来的写法）。 */
  stack?: Pick<Stack, 'framework' | 'styles'>
  /** 骨架另放的样式表（React + CSS Modules），相对项目根。 */
  styles?: string
  /** 切图放进了项目的哪里：单页 HTML 把图片地址改成相对页面文件的路径，不起服务直接打开也能看到图。 */
  assets?: { dir: string; base: string }
  /** 页面文件已经存在时：给了备份目录（相对项目根）就先把旧文件拷进去再覆盖；不给就不动它。 */
  backup?: string
}

/** 页面路径写成相对项目根、正斜杠的样子：比较两个路径是不是同一个文件时用。 */
export const pagePathOf = (page: string): string => page.trim().split('\\').join('/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '')

/** 这个页面路径上是不是已经有文件。 */
export const pageExists = (root: string, page: string): Promise<boolean> => exists(resolve(root, pagePathOf(page)))

/** 这张稿上一次还原留在项目里的文件。 */
export interface PreviousRestore {
  /** 带着页面根节点标记的那份文件：上次的页面。 */
  page?: string
  /** 上次从页面拆出去的文件：里面的节点标记大半是这张稿的，又没有别的文件引用它。 */
  parts: string[]
  /** 同样带着这张稿的节点标记，但被别的文件引用着：不动。 */
  shared: string[]
}

/**
 * 找出这张稿上一次还原留下的文件：页面（带根节点的 data-design）和从它拆出去的组件。
 * 重新生成时它们要整套让位——旧页面留着不动，模型只能把新骨架一点点合并进去，
 * 合并出来的是两套写法各留一半：整图上又叠一层文字、旧的定位图层和新的整图并排、模块互相压住。
 * 只看常见源码目录，文件数与大小都有上限。
 * @param ids 这张稿的节点 ID（页面骨架里出现的那些）。
 */
export async function previousRestore(root: string, rootId: string, ids: ReadonlySet<string>): Promise<PreviousRestore> {
  const files: { path: string; text: string; own: number; total: number; isPage: boolean }[] = []
  let budget = 800
  const visit = async (dir: string, depth: number, extension: RegExp = /\.(?:vue|[jt]sx?|html?)$/): Promise<void> => {
    if (depth > 6 || budget <= 0) return
    let entries
    try { entries = await readdir(join(root, dir), { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (budget <= 0) return
      const path = dir ? dir + '/' + entry.name : entry.name
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      if (entry.isDirectory()) { if (dir) await visit(path, depth + 1, extension); continue }
      if (!entry.isFile() || !extension.test(entry.name)) continue
      budget -= 1
      try {
        if ((await stat(join(root, path))).size > 2_000_000) continue
        const text = await readFile(join(root, path), 'utf8')
        const marks = [...text.matchAll(/data-design=["']([^"']+)["']/g)].map(match => match[1]!)
        files.push({ path, text, own: marks.filter(id => ids.has(id)).length, total: marks.length, isPage: marks.includes(rootId) })
      } catch { /* 读不了的文件不管 */ }
    }
  }
  for (const dir of ['app', 'src', 'pages', 'components', 'layouts']) await visit(dir, 0)
  await visit('public', 0, /\.html?$/)
  await visit('', 0, /\.html?$/)
  // 有几份都带根节点标记时，节点最多的那份是页面，其余按拆出去的文件算。
  const page = files.filter(file => file.isPage).sort((a, b) => b.own - a.own)[0]
  const marked = files.filter(file => file !== page && file.own > 0 && file.own * 2 >= file.total)
  const mine = new Set([...(page ? [page.path] : []), ...marked.map(file => file.path)])
  // 别的文件（不是这次要让位的那些）里提到了它的名字：还有人在用，不动；被这样的文件引用着的也一样，一轮轮算到不再变化。
  const mentions = new Map<string, RegExp | undefined>()
  for (const file of marked) {
    // 名字有两种：文件名本身（手写 import 时用），和 Nuxt 按目录拼出来的（components/christmas/Hero.vue 是 ChristmasHero，前缀重复的部分只算一次）；各带短横线写法，前面可以有 Lazy。
    const name = (file.path.split('/').pop() ?? '').replace(/\.[^.]+$/, ''), kebab = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
    const pascal = (value: string) => value.split(/[-_\s]+/).filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join('')
    const folders = file.path.split('/').slice(0, -1), from = folders.lastIndexOf('components')
    const prefixed = from < 0 ? name : [...folders.slice(from + 1), name].map(pascal).reduce((full, part) => full.toLowerCase().endsWith(part.toLowerCase()) ? full : part.toLowerCase().startsWith(full.toLowerCase()) ? part : full + part, '')
    const names = [...new Set([name, kebab(name), prefixed, kebab(prefixed)].filter(Boolean))]
    const mention = /^(?:index|page)$/i.test(name) ? undefined : new RegExp('(?<![A-Za-z0-9_-])(?:Lazy|lazy-)?(?:' + names.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![A-Za-z0-9_-])')
    mentions.set(file.path, mention)
  }
  const kept = new Set<string>()
  for (let changed = true; changed;) {
    changed = false
    for (const file of marked) {
      if (kept.has(file.path)) continue
      const mention = mentions.get(file.path)
      if (mention && !files.some(other => other !== file && (!mine.has(other.path) || kept.has(other.path)) && mention.test(other.text))) continue
      kept.add(file.path); changed = true
    }
  }
  const parts = marked.filter(file => !kept.has(file.path)).map(file => file.path), shared = marked.filter(file => kept.has(file.path)).map(file => file.path)
  return { ...(page ? { page: page.path } : {}), parts: parts.slice(0, 60), shared: shared.slice(0, 20) }
}

/** 备份目录名：按本地时间，docs/design/backup/20261210-153012。 */
export function backupDir(now = new Date()): string {
  const two = (value: number) => String(value).padStart(2, '0')
  return 'docs/design/backup/' + now.getFullYear() + two(now.getMonth() + 1) + two(now.getDate()) + '-' + two(now.getHours()) + two(now.getMinutes()) + two(now.getSeconds())
}

/**
 * 把上一次还原留下的文件移进备份目录（保持原来的相对路径）：先拷过去，拷成了才删原文件。
 * @returns 移走了的文件（相对项目根）。
 */
export async function retireFiles(root: string, files: readonly string[], backup: string): Promise<string[]> {
  const moved: string[] = []
  for (const file of files) {
    const from = resolve(root, file), to = resolve(root, backup, file)
    if (!(from + sep).startsWith(resolve(root) + sep) || !await exists(from)) continue
    try { await mkdir(dirname(to), { recursive: true }); await copyFile(from, to); await rm(from); moved.push(file) } catch { /* 移不走的留在原处 */ }
  }
  return moved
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
 * 已经存在的文件默认不覆盖：那是用户（或上一次还原）的页面。调用方给了备份目录（用户确认过整页重做）时，先把旧文件拷进备份目录再覆盖。
 * 各技术栈写出来的东西：Vue 是带 <script setup> 的单文件组件；React 是函数组件（样式表是 CSS Modules 时另写一份同名的 .module.css）；
 * 单页 HTML 是整份文档，图片地址改成相对页面文件的路径。
 * @param page 页面文件路径，相对项目根（如 app/pages/activity.vue、src/pages/Activity.tsx、public/activity.html）。
 * @param title 写进文件头注释的页面名。
 */
export async function writeSkeletonPage(root: string, skeleton: string, page: string, title: string, rootId: string, options: PageOptions = {}): Promise<WrittenPage> {
  const framework = options.stack?.framework ?? 'vue'
  const path = pagePathOf(page)
  const target = resolve(root, path)
  if (!PAGE_EXTENSION[framework].test(path) || !(target + sep).startsWith(resolve(root) + sep) || /(?:^|\/)(?:node_modules|\.mastergo|\.git)\//.test(path)) return { path, written: false, reason: 'invalid' }
  // 已有的文件：有备份目录就拷一份过去（拷不成就不覆盖），没有就不动。
  const replace = async (existing: string): Promise<string | false | undefined> => {
    if (!await exists(resolve(root, existing))) return undefined
    if (!options.backup) return false
    const kept = options.backup + '/' + existing
    try { await mkdir(dirname(resolve(root, kept)), { recursive: true }); await copyFile(resolve(root, existing), resolve(root, kept)); return kept } catch { return false }
  }
  const replaced = await replace(path)
  if (replaced === false) return { path, written: false, reason: 'exists' }
  const kept = replaced ? { replaced } : {}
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
    return { path, written: true, ...kept }
  }
  if (framework === 'react') {
    // 骨架开头的说明换成页面的说明；组件名按页面文件名起。
    let body = source.replace(/^(?:\/\/[^\n]*\n)+/, '').replace('export default function ' + COMPONENT_NAME + '(', 'export default function ' + componentName(path) + '(')
    let styles: string | undefined
    if (options.styles) {
      // 样式表跟着页面走：写在页面旁边，文件名与页面同名。
      const sheet = path.replace(/\.[jt]sx$/i, '.module.css')
      if (await replace(sheet) === false) return { path: sheet, written: false, reason: 'exists' }
      let css: string
      try { css = await readFile(join(root, options.styles), 'utf8') } catch { return { path, written: false, reason: 'no-skeleton' } }
      await mkdir(dirname(target), { recursive: true })
      await writeFile(resolve(root, sheet), '/* ' + about + ' */\n\n' + css)
      body = body.replace("'" + STYLES_IMPORT + "'", "'./" + sheet.split('/').pop() + "'")
      styles = sheet
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, '// ' + about + '\n// ' + keep + '\n' + (styles ? '// 样式在同名的 .module.css 里：拆组件时把用到的规则一起搬走。\n' : '') + body)
    return { path, written: true, ...(styles ? { styles } : {}), ...kept }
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
  return { path, written: true, ...kept }
}
