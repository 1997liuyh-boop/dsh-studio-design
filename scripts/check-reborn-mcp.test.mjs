import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

for (const [name, directory] of [['根目录安装包', '../'], ['工作室安装包', '../studios/design/']]) {
  const root = new URL(directory, import.meta.url)
  const tool = 'match_design_nodes'
  const call = (id, padding) => ({
    jsonrpc: '2.0', id, method: 'tools/call',
    params: { name: tool, arguments: { nodes: [{ name: '按钮', style: { padding } }] } },
  })

  test(`${name}公布兼容的 padding Schema，并验证四边内边距`, () => {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      call(2, [8, 16, 8, 16]),
      call(3),
      call(4, [8, 16, 8]),
      call(5, [8, 16, 8, 16, 8]),
      call(6, [8, '16', 8, 16]),
    ]
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('lib/reborn-mcp.js', root)),
      '--kb-dir', fileURLToPath(new URL('reborn/knowledge', root)),
    ], {
      input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, result.stderr)
    const responses = new Map(result.stdout.trim().split(/\r?\n/).map(line => {
      const response = JSON.parse(line)
      return [response.id, response]
    }))
    const schema = responses.get(1).result.tools.find(entry => entry.name === tool).inputSchema
    const padding = schema.properties.nodes.items.properties.style.properties.padding
    assert.equal(padding.type, 'array')
    assert.deepEqual(padding.items, { type: 'number' })
    assert.equal(padding.minItems, 4)
    assert.equal(padding.maxItems, 4)
    for (const id of [2, 3]) {
      const response = responses.get(id)
      assert.ok(response?.result && !response.result.isError, JSON.stringify(response))
    }
    for (const id of [4, 5, 6]) {
      const response = responses.get(id)
      assert.equal(response?.error?.code, -32602, JSON.stringify(response))
    }
  })
}
