import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Connections } from '../studios/design/src/connections.ts'

test('失败握手释放子插件，断线后不再显示已连接', async () => {
  let online = false, disposed = 0, fail = true
  const connections = new Connections(async () => ({ async await() { if (fail) throw new Error('offline'); online = true }, async dispose() { online = false; disposed++ } }), () => online)
  try {
    await assert.rejects(connections.connect('reborn', { command: 'node', args: [] }, '/project'), /offline/)
    assert.equal(disposed, 1)
    assert.equal(connections.snapshot().reborn.state, 'error')
    fail = false
    await connections.connect('reborn', { command: 'node', args: [] }, '/project')
    assert.equal(connections.snapshot().reborn.state, 'connected')
    online = false
    assert.equal(connections.snapshot().reborn.state, 'error')
    await connections.disconnect()
    assert.equal(disposed, 2)
  } finally { await connections.dispose() }
})

test('卸载中止正在握手的连接，并拒绝后续连接', async () => {
  let entered!: () => void, release!: () => void
  const barrier = new Promise<void>(resolve => { entered = resolve })
  const handshake = new Promise<void>(resolve => { release = resolve })
  const connections = new Connections(async () => ({ async await() { entered(); await handshake }, async dispose() { release() } }), () => true)
  const connecting = connections.connect('mastergo', { command: 'node', args: [] }, '/project')
  const rejected = assert.rejects(connecting, /已卸载/)
  await barrier
  await connections.dispose()
  await rejected
  assert.equal(connections.snapshot().mastergo.state, 'disconnected')
  await assert.rejects(connections.connect('mastergo', { command: 'node', args: [] }, '/project'), /已卸载/)
})

test('切换项目释放 MasterGo，Reborn 连接不被一起重启', async () => {
  const disposed: string[] = [], specifications: Record<string, unknown>[] = []
  const connections = new Connections(async config => {
    specifications.push(config)
    return { async await() {}, async dispose() { disposed.push(String(config.serverName)) } }
  }, () => true)
  try {
    await connections.connect('mastergo', { command: 'npx', args: [] }, '/selected-project')
    await connections.connect('reborn', { command: 'node', args: [] }, '/plugin-owned')
    await connections.disconnect('mastergo')
    assert.deepEqual(disposed, ['design_mastergo'])
    assert.equal(specifications[0].cwd, '/selected-project')
    // MasterGo 整页解析常超过一分钟，读取超时放宽；Reborn 只读本地知识库维持默认
    assert.equal(specifications[0].toolCallTimeoutMs, 180_000)
    assert.equal(specifications[1].toolCallTimeoutMs, 60_000)
    assert.equal(connections.snapshot().reborn.state, 'connected')
    assert.equal(connections.snapshot().mastergo.state, 'disconnected')
  } finally { await connections.dispose() }
})

test('识别实际登记的新版 Vibe 和 Magic 工具，不依赖旧文档名称', async () => {
  // Magic 适配器的工具名自带 mcp__ 前缀（tools/list 实际返回 mcp__getDsl），宿主登记成 mcp__design_mastergo__mcp__getDsl；没有前缀与旧的单下划线写法也认。
  for (const [raw, args] of [['get_frontend_code', ['-y', '@mastergo/vibe-mcp@1.0.32']], ['mcp__getDsl', ['-y', '@mastergo/magic-mcp@latest']], ['mcp__getDesignSections', ['-y', '@mastergo/magic-mcp@latest']], ['getDsl', ['/custom/magic/index.js']], ['mcp_getDsl', ['/custom/magic/index.js']]] as const) {
    let online = true
    const connection = new Connections(async () => ({ async await() {}, async dispose() {} }), name => online && name === 'mcp__design_mastergo__' + raw)
    await connection.connect('mastergo', { command: 'node', args: [...args] }, '/project')
    assert.equal(connection.snapshot().mastergo.state, 'connected')
    assert.deepEqual(connection.snapshot().mastergo.tools, [raw])
    online = false
    assert.equal(connection.snapshot().mastergo.state, 'error')
    await connection.dispose()
  }
})

test('仅截图工具不能代表设计读取已就绪，握手失败会释放连接', async () => {
  let disposed = 0
  const connection = new Connections(async () => ({ async await() {}, async dispose() { disposed++ } }), name => name === 'mcp__design_mastergo__get_screenshot')
  await assert.rejects(connection.connect('mastergo', { command: 'node', args: ['/custom/index.js'] }, '/project'), /未提供设计读取工具/)
  assert.equal(connection.snapshot().mastergo.state, 'error')
  assert.equal(disposed, 1)
  await connection.dispose()
})

test('Magic 适配器 0.2.24 实际返回的工具列表能被识别为可读取，工具清单按真实名字给出', async () => {
  // 取自 @mastergo/magic-mcp@0.2.24 的 tools/list
  const real = ['version_0_2_24', 'mcp__getDesignSections', 'mcp__getPageLayers', 'mcp__getDsl', 'mcp__getD2c', 'mcp__C2d', 'mcp__getComponentLink', 'mcp__getMeta', 'mcp__getComponentGenerator', 'mcp__getFlutterGenerator', 'mcp__extractSvg', 'mcp__applyDesign', 'mcp__downloadExportAssets', 'mcp__renderLayers', 'mcp__getExportList']
  const registered = new Set(real.map(name => 'mcp__design_mastergo__' + name))
  const connection = new Connections(async () => ({ async await() {}, async dispose() {} }), name => registered.has(name))
  try {
    await connection.connect('mastergo', { command: 'npx', args: ['-y', '@mastergo/magic-mcp@latest', '--url=https://mastergo.com'] }, '/project')
    const status = connection.snapshot().mastergo
    assert.equal(status.state, 'connected')
    assert.ok(status.tools!.includes('mcp__getDesignSections') && status.tools!.includes('mcp__getDsl') && status.tools!.includes('mcp__extractSvg') && status.tools!.includes('mcp__applyDesign'))
    assert.equal(status.tools!.includes('mcp_getDsl'), false)
  } finally { await connection.dispose() }
})
