import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designPrompt } from '../studios/design/src/prompt.ts'
import type { Project, Workspace } from '../studios/design/src/types.ts'

test('图片能力未知或不支持时不向文本模型注入截图，保留视觉待验收状态', () => {
  const project: Project = { root: '/test', name: 'fixture', framework: 'Vue', platform: 'web', packageManager: 'pnpm', dependencies: { vue: '3' }, scripts: {}, config: {}, configFiles: [], components: [], warnings: [] }
  const workspace: Workspace = { schemaVersion: 1, root: '/test', revision: '', sessionId: '', mappings: [], previewUrl: '' }
  for (const policy of ['unsupported', 'unknown', 'supported'] as const) {
    const instructions = designPrompt(project, workspace, '还原链接中的页面', 'generate', undefined, [], policy)
    assert.ok(instructions.includes('图片输入：' + policy))
    assert.match(instructions, /只有 supported 时才调用会向会话返回图片的/)
    assert.match(instructions, /视觉验收明确保持待完成/)
    assert.match(instructions, /不要.*删除历史图片/)
    assert.match(instructions, /reborn-fab/)
    assert.match(instructions, /design_review\(stage=plan\)/)
    assert.doesNotMatch(instructions, /才可临时裁切/)
  }
})
