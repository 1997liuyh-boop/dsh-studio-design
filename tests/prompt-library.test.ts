import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { builtInPrompts, designTaskRequest, designTasks, workspaceInstructions } from '../studios/design/src/prompt.ts'

test('可查看提示词与实际生成器共用规则，优化模板记录原图、节点和验收要求', async () => {
  const prompts=builtInPrompts()
  assert.equal(prompts.find(item=>item.id==='workspace')?.content,workspaceInstructions)
  assert.equal(prompts.find(item=>item.id==='optimize')?.content+'\n',await readFile(new URL('./fixtures/optimize-prompt.snapshot.txt',import.meta.url),'utf8'))
  assert.match(prompts.find(item=>item.id==='prepared')!.content,/【设计稿已预读】/)
  assert.match(prompts.find(item=>item.id==='read')!.content,/禁止修改项目文件/)
  assert.doesNotMatch(prompts.map(item=>item.content).join('\n'),/优先用项目已接入的图标库/)
})

test('节点优化保留用户指定链接，缺少节点或不可信来源时拒绝静默改读当前选区', () => {
  const link='https://mastergo.com/file/200435353859581?page_id=M&layer_id=3%3A30181'
  assert.match(designTaskRequest('optimize',link),/通过 MCP 重新读取节点原始素材/)
  assert.ok(designTaskRequest('optimize',link).endsWith(link))
  assert.match(designTaskRequest('read'),/当前选区/)
  assert.throws(()=>designTaskRequest('optimize','https://mastergo.com/file/123'),/layer_id/)
  assert.throws(()=>designTaskRequest('generate','https://example.org/file/123?layer_id=x'))
  assert.throws(()=>designTaskRequest('optimize','https://mastergo.com/goto/abc'),/完整/)
})

test('聊天快捷任务与页面按钮共用同一份任务文案，并已写入 studio.json', async () => {
  const tasks=designTasks()
  assert.deepEqual(tasks.map(task=>task.id),['generate','read','rules','optimize','revise'])
  assert.deepEqual(tasks.map(task=>task.label),['实现设计稿','查看当前选区','生成设计规则','优化对应节点','按批注调整'])
  for (const task of tasks) assert.equal(task.text,designTaskRequest(task.id),task.id)
  assert.ok(tasks.every(task=>!task.text.includes('\n')),'快捷任务文本单行，链接由用户写在标题后面')
  const studio=JSON.parse(await readFile(new URL('../studios/design/studio.json',import.meta.url),'utf8'))
  // studio.json 里设计任务在前，后面接着项目研发的快捷任务（见 eng-merge.test.ts）。
  assert.deepEqual(studio.tasks.slice(0,tasks.length),tasks)
})
