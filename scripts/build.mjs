/** 构建源码后同步运行文件；Git 安装直接使用已提交的运行文件。 */
import { cp, rm, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
await import('./source-build.mjs')
for (const path of ["lib","static","skills","reborn","app","upstream","patches","adapters","studio.json","dsh.plugin.json","sources.json","LIVE2D.md","THIRD-PARTY-LIVE2D.txt"]) {
  const source = join(root, 'studios/design', path)
  if (!(await access(source).then(() => true, () => false))) continue
  // 技能目录先清空再拷贝：源码里删掉的技能不留在根目录。
  if (path === 'skills') await rm(join(root, path), { recursive: true, force: true })
  await cp(source, join(root, path), { recursive: true })
}
console.log('根目录安装文件已同步：design')
