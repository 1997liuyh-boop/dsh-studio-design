import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { inside, readOptional } from './project.ts'
import { skeletonHtml, type SkeletonElement } from './layoutSkeleton.ts'
import { MANIFEST_PATH, writeJsonAtomic, type Manifest } from './reader.ts'
import { describeSelfCheck } from './skeletonCheck.ts'
import { appendJournal } from './journal.ts'

export interface Wireframe {
  id: string
  status: 'pending' | 'approved' | 'rejected'
  title: string
  width: number
  review: string
  feedback?: string
  risks: string[]
  html: string
  references: { label: string; path: string }[]
}

function assessManifest(manifest: Manifest) {
  const nodes = manifest.blocks.flatMap(block => block.spec ?? [])
  const positioned = nodes.filter(node => node.absolute || node.left !== undefined || node.top !== undefined).length
  const fixed = nodes.filter(node => node.tag !== 'img' && (node.width !== undefined || node.height !== undefined)).length
  const risks: string[] = []
  if (positioned) risks.push(positioned + ' 个节点带坐标。只在图层确需叠放时保留定位。')
  if (fixed) risks.push(fixed + ' 个非图片节点带尺寸。文字和内容容器优先随内容伸缩。')
  if (manifest.visualPlan) risks.push(...manifest.visualPlan.decisions.slice(0, 4))
  const plan = manifest.layoutPlan
  if (plan?.selfCheck) risks.push(...describeSelfCheck(plan.selfCheck))
  return { risks, visualPlan: manifest.visualPlan, outline: plan?.outline, layout: plan?.path, skeleton: plan?.skeletonCensus, reference: manifest.root.screenshot?.path }
}

// 没有设计树时仅用成功读取的区块和节点恢复顺序，不照抄导出坐标。
function flow(manifest: Manifest): SkeletonElement | undefined {
  const blocks = manifest.blocks.filter(block => block.status === 'ok')
  if (!blocks.length) return
  const column: SkeletonElement['decls'] = [['display', 'flex'], ['flex-direction', 'column'], ['gap', '8px']]
  return { tag: 'main', name: manifest.root.name, id: manifest.root.nodeId, decls: column, children: blocks.map(block => {
    const items = (block.spec ?? []).filter(node => node.id !== block.nodeId || node.text)
    const row = items.length > 1 && items.every(item => item.top !== undefined && Math.abs(item.top - items[0]!.top!) < 4)
    return { tag: 'section', name: block.name, id: block.nodeId, decls: row ? [['display', 'flex'], ['flex-wrap', 'wrap'], ['gap', '8px']] : column,
      children: items.map(node => ({ tag: node.tag, id: node.id, name: node.name, text: node.text, decls: [['max-width', '100%']], children: [] })) }
  }) }
}

// 只沿用布局声明。标签、资源地址、事件和原始 HTML 都不进入面板。
function preview(page: SkeletonElement) {
  const strip = (node: SkeletonElement): SkeletonElement => ({
    tag: node.text !== undefined ? 'span' : 'div', id: node.id, text: node.text,
    attrs: { 'data-label': node.name || node.text?.slice(0, 40) || (node.graphic || node.tag === 'img' ? '图片' : '容器') },
    decls: node.decls.filter(([key, value]) =>
      /^(?:position|inset|top|bottom|right|left|z-index|display|flex(?:-[a-z-]+)?|grid-[a-z-]+|(?:align|justify|place)-[a-z-]+|(?:row-|column-)?gap|(?:margin|padding)(?:-[a-z-]+)?|(?:min-|max-)?(?:width|height)|aspect-ratio|font-size|font-weight|line-height|text-align|white-space|overflow|transform|box-sizing|border-radius)$/.test(key)
      && !/[;{}\\]|url\s*\(|fixed|sticky/i.test(value)),
    children: node.children.map(strip),
  })
  const styles = 'body{font:14px/1.4 system-ui;color:#34445c;background:#fff}body *{outline:1px solid #95a7be88;outline-offset:-1px;cursor:pointer;background:#7895b40d}body :empty{min-height:12px;background:repeating-linear-gradient(135deg,#e9eef4 0 6px,#dde5ee 6px 8px)}body [data-current]{outline:3px solid #1164de;outline-offset:-3px;background:#bfdbfe}'
  return skeletonHtml(strip(page)).replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">').replace('</style>', styles + '</style>')
}

async function wireframeInputs(root: string, manifest: Manifest) {
  const plan = manifest.layoutPlan
  const tree = plan?.skeletonTree ? await readOptional(root, plan.skeletonTree, 16_000_000) : null
  const hash = createHash('sha256').update(JSON.stringify(manifest)).update(tree ?? '')
  for (const path of [plan?.skeleton, plan?.skeletonStyles]) if (path) hash.update(await readOptional(root, path, 16_000_000) ?? '')
  const reference = manifest.root.screenshot
  if (reference?.status === 'ok' && reference.path) hash.update(await readFile(await inside(root, reference.path)))
  return { tree, digest: hash.digest('hex') }
}

interface Entry {
  task: string
  node: string
  digest: string
  sheet?: Wireframe
  notify?: () => void
}

/** 审批只认宿主当前会话内的决定，项目内的 JSON 只供复查。 */
export class Wireframes {
  private entries = new WeakMap<object, Entry>()

  node(agent: object, task: string) {
    const entry = this.entries.get(agent)
    return entry?.task === task ? entry.node : undefined
  }

  view(agent?: object) { return agent && this.entries.get(agent)?.sheet }

  async decide(agent: object, root: string, id: string, approve: boolean, feedback: string) {
    const entry = this.entries.get(agent)
    if (!entry?.sheet || entry.sheet.id !== id || entry.sheet.status !== 'pending') throw new Error('白膜已更新或已处理，请刷新后再试')
    const sheet: Wireframe = { ...entry.sheet, status: approve ? 'approved' : 'rejected', feedback: feedback.trim() }
    await writeJsonAtomic(root, 'docs/design/wireframe.json', sheet)
    entry.sheet = sheet
    entry.notify?.()
  }

  async prepare(agent: object, root: string, task: string, manifest: Manifest, args: Record<string, unknown>, signal: AbortSignal) {
    const { tree, digest } = await wireframeInputs(root, manifest)
    let entry = this.entries.get(agent)
    const fresh = !entry || entry.task !== task || entry.digest !== digest
    if (!entry || fresh) {
      entry?.notify?.()
      entry = { task, node: manifest.source.nodeId || manifest.root.nodeId, digest }
      this.entries.set(agent, entry)
    }
    const assessment = assessManifest(manifest)
    const review = typeof args.layoutReview === 'string' ? args.layoutReview.trim().slice(0, 2000) : ''
    if (!fresh && review && (!entry.sheet || entry.sheet.status === 'rejected' && args.waitForApproval !== true)) {
      const page = tree ? JSON.parse(tree).page : flow(manifest)
      if (!page) return { ready: false, needs: 'design', instructions: '没有可用的设计节点，先重新读取设计稿，禁止生成页面。' }
      const references = manifest.root.screenshot?.status === 'ok' && manifest.root.screenshot.path
        ? [{ label: '整页设计稿', path: manifest.root.screenshot.path }]
        : manifest.blocks.flatMap(block => block.screenshot?.status === 'ok' && block.screenshot.path ? [{ label: block.name, path: block.screenshot.path }] : [])
      const sheet: Wireframe = { id: randomUUID(), status: 'pending', title: manifest.root.name, width: manifest.root.width || 375,
        review, risks: assessment.risks, html: preview(page), references }
      await writeJsonAtomic(root, 'docs/design/wireframe.json', sheet)
      await appendJournal(root, 'step', '白膜已生成，等待审批', review)
      entry.sheet = sheet
    }
    if (entry.sheet?.status === 'pending' && args.waitForApproval === true && args.confirm === true) {
      signal.throwIfAborted()
      // 等待期间释放配置队列，面板仍能处理通过、退回和切换会话。
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); entry!.notify = undefined; resolve() }
        const timer = setTimeout(done, 90_000)
        entry!.notify?.()
        entry!.notify = done
        signal.addEventListener('abort', done, { once: true })
      })
      signal.throwIfAborted()
      if (this.entries.get(agent) !== entry) throw new Error('白膜已过期，请按当前任务重新评估')
      const current = await readOptional(root, MANIFEST_PATH, 8_000_000)
      if (!current || JSON.stringify(JSON.parse(current)) !== JSON.stringify(manifest) || (await wireframeInputs(root, manifest)).digest !== digest) {
        this.entries.delete(agent)
        return { ready: false, needs: 'layout-review', instructions: '审批期间稿件已改变，请重新调用 design_workspace，按最新稿件评估。' }
      }
    }
    const sheet = entry.sheet
    if (!sheet || sheet.status === 'rejected') return {
      ready: false, needs: 'layout-review', assessment, feedback: sheet?.feedback, source: manifest.source,
      instructions: '先自行评估布局方案、定位、固定尺寸和自检差异，结合退回意见明确哪些改用自然流、flex 或 grid，哪些需要叠放。不要询问样式、写页面或安装组件。保持原参数再次调用 design_workspace，在 layoutReview 中写出针对本稿的判断和实施方案。'
    }
    if (sheet.status === 'pending' || args.confirm !== true) return {
      ready: false, needs: 'wireframe', id: sheet.id, status: sheet.status,
      instructions: '请打开设计工作室的「设计白膜」面板。只有用户在面板通过后才能继续。保持原参数，带 confirm=true、waitForApproval=true 再调用 design_workspace 等待审批。若已等待超时，暂停并在用户通知继续后重试。'
    }
    return { ready: true, sheet }
  }

  consume(agent: object, id: string) {
    const sheet = this.view(agent)
    if (sheet?.status !== 'approved' || sheet.id !== id) throw new Error('白膜审批已失效，请重新评估')
    this.entries.delete(agent)
  }
}
