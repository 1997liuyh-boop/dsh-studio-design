import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, relative, resolve } from 'node:path'

/** 判断 target 是否就是 parent，或位于 parent 之内。 */
export function inside(parent: string, target: string): boolean {
  const path = relative(resolve(parent), resolve(target))
  return path === '' || !path.startsWith('..') && !isAbsolute(path)
}

/**
 * 长驻子进程（如内置 Reborn MCP）的工作目录，保证落在安装目录之外。
 *
 * Windows 上进程会一直持有自己工作目录的句柄，这个目录和它的各级上级目录都无法改名或删除。
 * 工作目录设在安装目录里时，插件管理器升级工作室换不掉安装目录（pnpm 报 EPERM），
 * 旧文件已经删掉、新文件没换上，留下一个缺 package.json 的残缺安装。
 *
 * @param dataDir - 工作室数据目录，优先使用；不存在时创建。
 * @param installRoot - 工作室安装目录，返回值不会落在它里面。
 * @returns 可用作子进程工作目录的绝对路径。
 * @throws 数据目录与系统临时目录都不可用时。
 */
export async function childDirectory(dataDir: string, installRoot: string): Promise<string> {
  for (const candidate of [dataDir, tmpdir()]) {
    if (inside(installRoot, candidate)) continue
    try { await mkdir(candidate, { recursive: true }); return resolve(candidate) }
    catch { /* 这个候选建不出来，换下一个 */ }
  }
  throw new Error('找不到安装目录之外可用的工作目录')
}
