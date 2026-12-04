/**
 * 确认还原方案之后，把页面骨架用到的切图放进项目的静态资源目录，并把骨架里的图片地址改成页面能直接用的地址。
 * 以前这一步交给模型：几十张图逐张复制、逐处改 src，一张稿要花掉好几分钟，还容易漏改或改错文件名。
 * 这件事没有任何需要判断的地方，工作室自己做。
 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface PlacedAssets {
  /** 素材放进了项目的哪个目录（相对项目根）。 */
  dir: string
  /** 页面里引用这些素材的地址前缀。 */
  base: string
  /** 放进去的文件数。 */
  files: number
  /** 骨架里引用了、但导出目录里没有的文件。 */
  missing: string[]
}

/** 骨架里指向导出目录的图片地址：src="…" 与 bg-[url(…)] 两种写法都是原样的路径。 */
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
 */
export async function placeSkeletonAssets(root: string, platform: string, rootId: string, skeleton: string): Promise<PlacedAssets | undefined> {
  let source: string
  try { source = await readFile(join(root, skeleton), 'utf8') } catch { return undefined }
  const home = await staticHome(root, platform, rootId.replace(/[^A-Za-z0-9]+/g, '-'))
  const found = [...new Set(source.match(EXPORT_URL) ?? [])]
  if (!found.length) {
    const placed = new Set(source.match(new RegExp(home.base.replace(/[/.]/g, '\\$&') + '/[^"\')\\s]+', 'g')) ?? [])
    return placed.size ? { ...home, files: placed.size, missing: [] } : undefined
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
  await writeFile(join(root, skeleton), source.replace(EXPORT_URL, url => targets.get(url) ?? url))
  return { ...home, files: targets.size, missing }
}
