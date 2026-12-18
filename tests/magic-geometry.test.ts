import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Connections, instructionLimits } from '../studios/design/src/connections.ts'
import { fetchSectionGeometry } from '../studios/design/src/magicGeometry.ts'

const reply = (status: number, body: string) => (async () => new Response(body, { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch

test('区块坐标：一次 HTTP 请求读取，令牌只进请求头、只发往 mastergo.com', async () => {
  const calls: { url: string; headers: Record<string, string>; redirect?: string }[] = []
  const fetcher = (async (input: URL | string, init?: RequestInit) => {
    calls.push({ url: String(input), headers: init?.headers as Record<string, string>, redirect: init?.redirect })
    return new Response(JSON.stringify({ sections: [{ id: '53:3326', name: '按钮', x: 146, y: 1223, width: 280, height: 92 }, { id: '55:4446', x: 585, y: 1479, width: 118, height: 130 }, { id: 'bad', x: 'a' }] }), { status: 200 })
  }) as unknown as typeof fetch
  const boxes = await fetchSectionGeometry({ fileId: '209137020368417', layerId: '33:7714', token: 'mg_secret', fetcher })
  assert.deepEqual(boxes?.get('53:3326'), { x: 146, y: 1223, width: 280, height: 92 })
  assert.equal(boxes?.size, 2)
  assert.equal(calls[0]!.url, 'https://mastergo.com/mcp/design-sections?fileId=209137020368417&layerId=33%3A7714')
  assert.equal(calls[0]!.headers['X-MG-UserAccessToken'], 'mg_secret'); assert.equal(calls[0]!.redirect, 'error')
  assert.ok(!calls[0]!.url.includes('mg_secret'), '令牌不进地址')
  // 包了一层 { code, data } 的返回同样能读
  assert.equal((await fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: 't', fetcher: reply(200, '{"code":0,"data":{"sections":[{"id":"1:2","x":1,"y":2,"width":3,"height":4}]}}') }))?.get('1:2')?.height, 4)
  assert.equal(await fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: 't', fetcher: reply(200, '{"sections":[]}') }), undefined)
})

test('区块坐标：令牌无效、接口报错、网络不通都给出原因且不带令牌；别的站点一律拒绝', async () => {
  await assert.rejects(fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: 'mg_secret', fetcher: reply(401, '{}') }), /令牌无效，或没有这个文件的权限（HTTP 401）/)
  await assert.rejects(fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: 'mg_secret', fetcher: reply(500, '{"code":"20003","message":"DSL数据转换异常"}') }), /HTTP 500：.*DSL数据转换异常/)
  const offline = (async () => { throw new Error('connect ECONNREFUSED mg_secret') }) as unknown as typeof fetch
  await assert.rejects(fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: 'mg_secret', fetcher: offline }), error => error instanceof Error && /无法访问 https:\/\/mastergo\.com/.test(error.message) && !error.message.includes('mg_secret'))
  await assert.rejects(fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: 'mg_secret', address: 'https://example.com', fetcher: reply(200, '{}') }), /只从 https:\/\/mastergo\.com 读取/)
  await assert.rejects(fetchSectionGeometry({ fileId: '1', layerId: '1:1', token: '', fetcher: reply(200, '{}') }), /没有填写/)
})

test('MasterGo 连接放宽服务说明上限，连接失败时带出宿主给的真实原因', async () => {
  const configs: Record<string, unknown>[] = []
  let fail = true
  const connections = new Connections(async config => {
    configs.push(config)
    return { async await() { if (fail) throw new Error('mcp-client(design_mastergo): initial connection or tool synchronization failed', { cause: new Error('mcp-client(design_mastergo): server instructions exceed maxInstructionBytes (32768)') }) }, async dispose() {} }
  }, () => true)
  try {
    // Magic 适配器的服务说明有四万多字节：按宿主默认的 32768 会被直接拒绝
    assert.ok(instructionLimits.mastergo > 47018)
    await assert.rejects(connections.connect('mastergo', { command: 'npx', args: ['-y', '@mastergo/magic-mcp@latest', '--url=https://mastergo.com'] }, '/project'), /tool synchronization failed（.*server instructions exceed maxInstructionBytes/)
    assert.equal(configs[0]!.maxInstructionBytes, instructionLimits.mastergo)
    fail = false
    await connections.connect('reborn', { command: 'node', args: [] }, '/project')
    assert.equal(configs[1]!.maxInstructionBytes, 32768)
  } finally { await connections.dispose() }
})
