import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, realpath, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../studios/design/src/index.ts'
import { ManifestSeals } from '../studios/design/src/manifestSeal.ts'
import { mastergoSpec, mastergoTarget } from '../studios/design/src/mastergo.ts'
import { defaults, Store } from '../studios/design/src/storage.ts'
import { encodePng } from '../studios/design/src/compare.ts'

const request = 'https://mastergo.com/file/123?page_id=1%3A0&layer_id=3%3A1'
const source = mastergoTarget(request)!
const task = { request, task: 'generate', library: 'none', stack: 'html-css', page: 'index.html' }
const review = { ...task, layoutReview: '标题随内容撑开，主体纵向排列，避免绝对定位。' }

async function studio(t: import('node:test').TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-wireframe-')))
  const env = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, '.dsh')
  t.after(async () => {
    if (env) process.env.DSH_HOME = env
    else delete process.env.DSH_HOME
    await rm(root, { recursive: true, force: true })
  })
  await new Store().saveSettings({ ...defaults(), mastergo: mastergoSpec('https://mastergo.com', 'latest', 'magic'), mastergoToken: 'mock', reborn: { command: 'mock', args: [] } })
  const dir = 'docs/design', html = dir + '/root.html'
  await mkdir(join(root, dir), { recursive: true })
  await writeFile(join(root, 'package.json'), '{"name":"sample"}')
  await writeFile(join(root, html), '<div data-node-id="3:1"><span data-node-id="3:2">首页</span></div>')
  await writeFile(join(root, dir, 'ref.png'), encodePng({ width: 1, height: 1, data: Buffer.from([255, 255, 255, 255]) }))
  const page = { id: '3:1', tag: 'main', name: '页面', decls: [['display', 'flex'], ['flex-direction', 'column']], children: [
    { id: '3:2', tag: 'span', name: '标题', text: '首页', decls: [['font-size', '20px']], children: [] },
  ] }
  await writeFile(join(root, dir, 'layout-skeleton.json'), JSON.stringify({ schemaVersion: 1, page }))
  await writeFile(join(root, dir, 'layout-skeleton.html'), '<main data-design="3:1">首页</main>')
  const manifest = {
    schemaVersion: 1, source, generatedAt: new Date().toISOString(), variables: { status: 'ok' }, timing: { calls: 1 }, magic: true, signals: [], anomalies: [], pending: [],
    root: { nodeId: '3:1', name: '测试页面', width: 375, height: 100, html, screenshot: { status: 'ok', path: dir + '/ref.png' } },
    blocks: [{ index: 1, nodeId: '3:1', name: '页面', dir, html, status: 'ok', assets: [], spec: [
      { id: '3:1', tag: 'div' }, { id: '3:2', name: '标题', tag: 'span', left: 30, top: 10, width: 40, height: 20, text: '首页' },
    ] }],
    layoutPlan: { path: dir + '/layout-plan.md', skeletonTree: dir + '/layout-skeleton.json', skeleton: dir + '/layout-skeleton.html', stack: 'html-css', unit: { unit: 'px', factor: 1 }, census: { flex: 1, stack: 0, row: 0, grid: 0, overlay: 0 } },
  }
  await writeFile(join(root, dir, 'mastergo-manifest.json'), JSON.stringify(manifest))
  await new ManifestSeals().seal(root)
  assert.ok(await (await import('../studios/design/src/reader.ts')).reusableManifest(root, source.nodeId, request, source, [], 'magic'))
  const session = { id: 'test', header: { cwd: root } }
  const agent = { session, ctx: { effect() {} } }
  const registered = new Map()
  let handle: Function
  Object.assign(globalThis, { STUDIO_PROJECT: { name: 'test', tasks: [] } })
  await apply({
    get: (name: string) => name === 'sessions' ? { get: () => session } : name === 'agents' ? { get: () => agent } : undefined,
    effect: (fn: Function) => fn(), plugin() {},
    sessionProjections: { register() {} }, systemPrompt: { section() {} },
    tools: { get: (name: string) => registered.get(name), register(tool: any) { registered.set(tool.name, tool) } },
    studioProjects: { register(project: any) { handle = project.handle } },
  } as never)
  const fetchOriginal = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => { if (!String(url).startsWith('http://127.0.0.1:')) throw new Error('意外联网 ' + url); return fetchOriginal(url, init) })
  const call = async (input: object) => JSON.parse(await registered.get('design_workspace').execute(input, { agent, signal: AbortSignal.timeout(5000) }))
  const server = createServer((req, res) => {
    const path = req.url!.split('?')[0]!.replace('/studio-projects/design/', '')
    if (['api', 'annot/image', 'annot'].includes(path)) return void handle(req, res, path)
    res.writeHead(404); res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = 'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/studio-projects/design/'
  const api = async (action = 'snapshot', id?: string) => (await fetch(url + 'api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: session.id, action, id, feedback: '保留标题' }) })).json() as Promise<any>
  return { call, api, root, url }
}

test('白膜评估、退回与审批只对当前稿生效，confirm 不能代替审批', async t => {
  const { call, api, root } = await studio(t)
  const start = await call({ ...task, preRead: false, confirm: true })
  assert.equal(start.needs, 'layout-review', JSON.stringify(start).slice(0, 400))
  assert.equal(start.question, undefined)
  assert.ok(!(await api()).wireframe)
  const pending = await call(review)
  assert.equal(pending.needs, 'wireframe')
  const { wireframe } = await api()
  assert.equal(wireframe.status, 'pending')
  assert.equal((await call({ ...task, confirm: true })).ready, false)
  await assert.rejects(readFile(join(root, 'index.html')), /ENOENT/)
  await api('wireframe-reject', wireframe.id)
  const rejected = await call(task)
  assert.equal(rejected.needs, 'layout-review')
  assert.equal(rejected.feedback, '保留标题')
  await call(review)
  const next = (await api()).wireframe
  assert.notEqual(next.id, wireframe.id)
  assert.ok((await api('wireframe-approve', wireframe.id)).error)
  assert.equal((await api('wireframe-approve', next.id)).wireframe.status, 'approved')
  const done = await call({ ...task, confirm: true })
  assert.equal(done.ready, true)
  assert.match(await readFile(join(root, 'index.html'), 'utf8'), /首页/)
  assert.equal((await call({ ...task, confirm: true })).needs, 'layout-review')
})

test('等待审批时骨架发生变化，过期审批不能写入页面', async t => {
  const { call, root, api } = await studio(t)
  await call(task)
  const pending = await call(review)
  const waiting = call({ ...task, confirm: true, waitForApproval: true })
  await new Promise(resolve => setTimeout(resolve, 100))
  await writeFile(join(root, 'docs/design/layout-skeleton.html'), '已变化')
  await api('wireframe-approve', pending.id)
  const result = await waiting
  assert.equal(result.ready, false)
  assert.equal(result.needs, 'layout-review')
  await assert.rejects(readFile(join(root, 'index.html')), /ENOENT/)
})

test('审批不能授权覆盖已有页面，保留后仍能继续', async t => {
  const { call, root, api } = await studio(t)
  await writeFile(join(root, 'index.html'), '已有内容')
  await call(task)
  const pending = await call(review)
  await api('wireframe-approve', pending.id)
  assert.equal((await call({ ...task, confirm: true })).needs, 'overwrite')
  const done = await call({ ...task, confirm: true, overwrite: false })
  assert.equal(done.ready, true)
  assert.equal(await readFile(join(root, 'index.html'), 'utf8'), '已有内容')
})

test('浏览器实测整页并排、点选和复制，退回后更新稿件，审批唤醒等待中的工具', { skip: !process.env.DSH_PLAYWRIGHT_MODULE }, async t => {
  const { pathToFileURL } = await import('node:url')
  const module = await import(pathToFileURL(process.env.DSH_PLAYWRIGHT_MODULE!).href)
  const { chromium } = module.default ?? module
  const browser = await chromium.launch({ executablePath: process.env.DSH_TEST_CHROME })
  t.after(() => browser.close())
  const { root, call, url } = await studio(t)
  await call(task)
  await call(review)
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'], viewport: { width: 1160, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  page.on('pageerror', (err: Error) => errors.push(err.message))
  await page.route(url + 'host', (route: any) => route.fulfill({ contentType: 'text/html', body:
    '<script>addEventListener("message", e => { if (e.data.kind === "context") e.source.postMessage({ type: "dsh:design:directory-result", requestId: e.data.requestId, context: { sessionId: "test", root: ' + JSON.stringify(root) + ' } }, location.origin) })</script><iframe style="width:100%;height:860px" src="./app"></iframe>' }))
  await page.route(url + 'app', (route: any) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<link rel="stylesheet" href="./app.css"><div id="app"></div><script type="module" src="./app.js"></script>' }))
  for (const file of ['app.js', 'app.css']) await page.route(url + file, (route: any) => route.fulfill({ path: join(process.cwd(), 'static', file) }))
  await page.goto(url + 'host')
  const frame = page.frameLocator('iframe')
  const board = frame.getByRole('region', { name: '设计白膜' })
  await board.getByAltText('整页设计稿').waitFor()
  assert.ok(await board.getByAltText('整页设计稿').evaluate((img: HTMLImageElement) => img.naturalWidth > 0))
  await board.frameLocator('iframe').getByText('首页').click()
  await board.getByRole('button', { name: '复制调整消息' }).click()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert.match(copied, /标题.*3:2/)
  assert.match(copied, /font-size: 20px/)
  assert.match(copied, /x=0.*y=0/)
  assert.doesNotMatch(copied, /position: absolute|width: 40px/)
  await board.getByRole('textbox').fill('缩小边距')
  await board.getByRole('button', { name: '退回重评' }).click()
  await board.getByText('已退回').waitFor()
  assert.equal((await call(task)).feedback, '缩小边距')
  await call({ ...task, layoutReview: '标题随内容排列，缩小边距。' })
  await page.reload()
  await board.getByText('标题随内容排列，缩小边距。').waitFor()
  await page.setViewportSize({ width: 400, height: 850 })
  assert.ok(await board.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1))
  const pending = call({ ...task, confirm: true, waitForApproval: true })
  await board.getByRole('button', { name: '通过并继续' }).click()
  assert.equal((await pending).ready, true)
  assert.deepEqual(errors, [])
})
