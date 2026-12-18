import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { childDirectory, inside } from '../studios/design/src/childDirectory.ts'

const packageRoot = fileURLToPath(new URL('../studios/design/', import.meta.url))

test('inside 只认目录本身和它的下级', () => {
  const root = resolve('/studio/install')
  assert.equal(inside(root, root), true)
  assert.equal(inside(root, join(root, 'reborn')), true)
  assert.equal(inside(root, join(root, 'reborn', 'knowledge')), true)
  assert.equal(inside(root, resolve('/studio')), false)
  assert.equal(inside(root, resolve('/studio/install-next')), false)
  assert.equal(inside(root, resolve('/elsewhere/data')), false)
})

test('工作目录用数据目录并按需创建，不落在安装目录里', async () => {
  const base = await mkdtemp(join(tmpdir(), 'design-cwd-'))
  try {
    const install = join(base, 'node_modules', 'dsh-studio-design'), data = join(base, 'home', 'studio', 'design')
    await mkdir(install, { recursive: true })
    assert.equal(await childDirectory(data, install), resolve(data))
    assert.equal((await stat(data)).isDirectory(), true)
    // 数据目录被配到安装目录里时不能用，退到系统临时目录
    const fallback = await childDirectory(join(install, 'data'), install)
    assert.equal(fallback, resolve(tmpdir()))
    assert.equal(inside(install, fallback), false)
    await assert.rejects(stat(join(install, 'data')), { code: 'ENOENT' })
  } finally { await rm(base, { recursive: true, force: true }) }
})

/** 按工作室的方式启动内置 Reborn MCP，等它答复一次 tools/list（说明知识库已读完）后返回。 */
async function startMcp(install: string, cwd: string): Promise<ChildProcessWithoutNullStreams> {
  const child = spawn(process.execPath, [join(install, 'lib', 'reborn-mcp.js'), '--kb-dir', join(install, 'reborn', 'knowledge'), '--spec-dir', join(install, 'reborn', 'spec')], { cwd, windowsHide: true })
  let output = '', errors = ''
  child.stderr.on('data', chunk => { errors += chunk })
  const answered = new Promise<void>((resolveAnswer, reject) => {
    child.stdout.on('data', chunk => { output += chunk; if (output.includes('"id":1')) resolveAnswer() })
    child.once('exit', code => reject(new Error(`Reborn MCP 提前退出（${code}）：${errors}`)))
    child.once('error', reject)
  })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n')
  await answered
  return child
}

async function stop(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill()
  await exited
}

/** 把运行内置 MCP 需要的文件拷成一份独立的「安装目录」。 */
async function installCopy(base: string): Promise<string> {
  const install = join(base, 'node_modules', 'dsh-studio-design')
  await mkdir(join(install, 'lib'), { recursive: true })
  await cp(join(packageRoot, 'lib', 'reborn-mcp.js'), join(install, 'lib', 'reborn-mcp.js'))
  await cp(join(packageRoot, 'reborn'), join(install, 'reborn'), { recursive: true })
  return install
}

test('内置 Reborn MCP 运行期间，安装目录可以被改名和删除', async () => {
  const base = await mkdtemp(join(tmpdir(), 'design-upgrade-'))
  let child: ChildProcessWithoutNullStreams | undefined
  try {
    const install = await installCopy(base)
    child = await startMcp(install, await childDirectory(join(base, 'home', 'studio', 'design'), install))
    // 插件管理器升级时做的两件事：把旧目录挪走或删掉，再把新目录改名过来
    const replaced = install + '_old'
    await rename(install, replaced)
    await rm(replaced, { recursive: true })
    await mkdir(install + '_tmp')
    await rename(install + '_tmp', install)
    assert.equal(child.exitCode, null, 'MCP 应仍在运行')
  } finally {
    if (child) await stop(child)
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('对照：工作目录设在安装目录里时，Windows 上换不掉安装目录', { skip: process.platform !== 'win32' && '只有 Windows 会持有工作目录' }, async () => {
  const base = await mkdtemp(join(tmpdir(), 'design-upgrade-'))
  let child: ChildProcessWithoutNullStreams | undefined
  try {
    const install = await installCopy(base)
    child = await startMcp(install, join(install, 'reborn'))
    await assert.rejects(rename(install, install + '_old'), (error: NodeJS.ErrnoException) => ['EPERM', 'EBUSY', 'EACCES'].includes(error.code ?? ''))
  } finally {
    if (child) await stop(child)
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
