/**
 * 生成实现前的白膜。白膜只使用预读清单中的结构和几何数据，
 * 通过布局启发式生成可调整的 CSS 方案，不复制 MasterGo 导出的定位样式。
 */
import { readOptional } from './project.ts'
import { writeJsonAtomic, type BlockRecord, type Manifest } from './reader.ts'
import type { NodeSpec } from './spec.ts'

export type WireframeLayout = 'stack' | 'row' | 'column' | 'grid'
export type WireframeStatus = 'pending' | 'approved' | 'rejected'

export interface WireframeElement {
  id: string
  name: string
  tag: string
  block: string
  x: number
  y: number
  width: number
  height: number
  layout: WireframeLayout
  css: string[]
  reason: string
  copyMessage: string
}

export interface WireframeBlock {
  nodeId: string
  name: string
  width?: number
  height?: number
  layout: WireframeLayout
  elements: WireframeElement[]
  screenshot?: string
}

export interface WireframeAssessment {
  status: 'reasonable' | 'needs-review'
  score: number
  summary: string
  issues: string[]
  decisions: string[]
  explicitPositionRatio: number
  fixedDimensionRatio: number
}

export interface WireframeDocument {
  schemaVersion: 1
  id: string
  status: WireframeStatus
  generatedAt: string
  approvedAt?: string
  feedback?: string
  jsonPath: 'docs/design/wireframe.json'
  htmlPath: 'docs/design/wireframe.html'
  source: { generatedAt: string; fileId: string; pageId: string; nodeId: string }
  root: { name: string; width?: number; height?: number }
  assessment: WireframeAssessment
  cssPlan: string[]
  blocks: WireframeBlock[]
  comparisonImages: string[]
}

const round = (value: number) => Math.round(value * 10) / 10
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const safe = (value: unknown, fallback: string) => String(value ?? fallback).replace(/[<>"'&]/g, char => ({ '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '&': '&amp;' }[char]!))

function dimensions(block: BlockRecord, root: Manifest['root']): { width: number; height: number } {
  return {
    width: Math.max(1, block.width ?? block.spec?.[0]?.width ?? root.width ?? 1),
    height: Math.max(1, block.height ?? block.spec?.[0]?.height ?? root.height ?? 1),
  }
}

function normalizedPosition(spec: NodeSpec, width: number, height: number): [number, number, number, number] {
  const x = clamp(spec.left ?? 0, 0, width), y = clamp(spec.top ?? 0, 0, height)
  const w = clamp(spec.width ?? Math.max(80, width * 0.28), 1, width), h = clamp(spec.height ?? Math.max(32, height * 0.08), 1, height)
  return [round(x), round(y), round(w), round(h)]
}

function inferLayout(specs: NodeSpec[], width: number, height: number): { layout: WireframeLayout; ratio: number; fixedRatio: number; issues: string[]; decisions: string[] } {
  const children = specs.slice(1)
  if (!children.length) return { layout: 'stack', ratio: 0, fixedRatio: 0, issues: [], decisions: ['没有可测量子节点，保留自然流布局'] }
  const positioned = children.filter(item => item.left !== undefined || item.top !== undefined).length
  const fixed = children.filter(item => item.width !== undefined || item.height !== undefined).length
  const ratio = positioned / children.length, fixedRatio = fixed / children.length
  const issues: string[] = [], decisions: string[] = []
  // MasterGo 导出的绝对位置适合做测量参照，不能直接变成实现代码。
  if (ratio >= 0.6) issues.push('预读节点中有 ' + Math.round(ratio * 100) + '% 带 left/top，白膜改用流式布局，避免把画布坐标固化为绝对定位')
  if (fixedRatio >= 0.6) issues.push('预读节点中有 ' + Math.round(fixedRatio * 100) + '% 带固定宽高，文本和容器优先使用内容尺寸、min-width 或 max-width')
  const rows = new Map<number, number>()
  for (const item of children) if (item.top !== undefined) {
    const row = Math.round(item.top / Math.max(1, height) * 20)
    rows.set(row, (rows.get(row) ?? 0) + 1)
  }
  const maxRow = Math.max(0, ...rows.values())
  const xSpread = children.filter(item => item.left !== undefined).map(item => item.left!).sort((a, b) => a - b)
  let layout: WireframeLayout = 'column'
  if (maxRow >= 2) { layout = 'grid'; decisions.push('节点在同一水平带出现，建议使用 grid 保持列对齐') }
  else if (xSpread.length >= 2 && xSpread[xSpread.length - 1]! - xSpread[0]! > width * 0.3) { layout = 'row'; decisions.push('节点横向展开，建议使用 flex row 和 gap') }
  else if (ratio >= 0.6) { layout = 'column'; decisions.push('虽然稿面坐标密集，白膜按纵向内容流重排，保留视觉顺序') }
  else { layout = 'column'; decisions.push('未发现可靠的横向分组，先用纵向内容流，交给实现阶段按真实组件调整') }
  return { layout, ratio, fixedRatio, issues, decisions }
}

function cssFor(spec: NodeSpec, layout: WireframeLayout, width: number, height: number): string[] {
  const text = spec.text !== undefined
  const image = spec.tag === 'img'
  const css = layout === 'row'
    ? ['display: flex', 'flex-direction: row', 'gap: var(--wire-gap, 16px)', 'align-items: center']
    : layout === 'grid'
      ? ['display: grid', 'grid-template-columns: repeat(auto-fit, minmax(160px, 1fr))', 'gap: var(--wire-gap, 16px)']
      : ['display: flex', 'flex-direction: column', 'gap: var(--wire-gap, 16px)']
  if (text) css.push('max-width: 100%', 'min-height: 1.5em')
  else if (image) css.push('max-width: 100%', 'height: auto', 'aspect-ratio: ' + round((spec.width ?? width * 0.28) / Math.max(1, spec.height ?? height * 0.2)) + ' / 1')
  else css.push('width: 100%', 'min-height: 0')
  return css
}

function copyMessage(element: Omit<WireframeElement, 'copyMessage'>, assessment: WireframeAssessment): string {
  return [
    '请调整白膜元素「' + element.name + '」（节点 ' + element.id + '）。',
    '目标区域约为 x=' + element.x + 'px、y=' + element.y + 'px、宽=' + element.width + 'px、高=' + element.height + 'px，建议布局为 ' + element.layout + '。',
    '保留自然流布局，不把 MasterGo 的 left/top 或固定宽高直接复制进实现。',
    '当前合理性评估：' + assessment.status + '，评分 ' + assessment.score + '。',
    '具体建议：' + element.css.join('；') + '。',
    element.reason,
  ].join('\n')
}

function blockWireframe(block: BlockRecord, root: Manifest['root'], assessment: WireframeAssessment): WireframeBlock {
  const { width, height } = dimensions(block, root)
  const specs = block.spec ?? []
  const inferred = inferLayout(specs, width, height)
  const elements = specs.map(spec => {
    const [x, y, w, h] = normalizedPosition(spec, width, height)
    const element = {
      id: spec.id, name: spec.name ?? spec.text ?? spec.tag, tag: spec.tag, block: block.nodeId,
      x, y, width: w, height: h, layout: inferred.layout,
      css: cssFor(spec, inferred.layout, width, height),
      reason: spec.left !== undefined || spec.top !== undefined
        ? '位置来自稿面测量，只作为近似参考；实现时按父容器和内容流重新计算。'
        : '节点没有可靠的显式坐标，按语义和内容流推断位置。',
    } satisfies Omit<WireframeElement, 'copyMessage'>
    return { ...element, copyMessage: copyMessage(element, assessment) }
  })
  return { nodeId: block.nodeId, name: block.name, width, height, layout: inferred.layout, elements, ...(block.screenshot?.path ? { screenshot: block.screenshot.path } : {}) }
}

export function assessManifest(manifest: Manifest): WireframeAssessment {
  const blocks = manifest.blocks.filter(block => block.status === 'ok')
  const totals = blocks.reduce((sum, block) => {
    const specs = block.spec ?? [], dimensions = specs.slice(1)
    return { nodes: sum.nodes + dimensions.length, positioned: sum.positioned + dimensions.filter(item => item.left !== undefined || item.top !== undefined).length, fixed: sum.fixed + dimensions.filter(item => item.width !== undefined || item.height !== undefined).length }
  }, { nodes: 0, positioned: 0, fixed: 0 })
  const explicitPositionRatio = totals.nodes ? round(totals.positioned / totals.nodes) : 0
  const fixedDimensionRatio = totals.nodes ? round(totals.fixed / totals.nodes) : 0
  const issues: string[] = [], decisions: string[] = []
  if (explicitPositionRatio >= 0.6) issues.push('整体定位比例过高，白膜不会照搬绝对定位。')
  if (fixedDimensionRatio >= 0.6) issues.push('整体固定宽高比例过高，容器与文本将改用自适应尺寸。')
  if (!manifest.blocks.some(block => block.screenshot?.path)) issues.push('预读没有可用区块截图，整体对比图需要用户补充视觉证据。')
  decisions.push('优先复用项目与 Reborn 组件，再用 flex/grid 组织页面。')
  decisions.push('图片保留宽高比，文本和容器不默认写死 width/height。')
  decisions.push('白膜中的坐标只用于讨论位置，最终 CSS 由实现阶段按真实父容器调整。')
  const penalty = Math.round(Math.max(explicitPositionRatio, fixedDimensionRatio) * 35)
  const score = clamp(100 - penalty - (issues.some(issue => issue.includes('截图')) ? 10 : 0), 40, 100)
  return { status: issues.length && (explicitPositionRatio >= 0.6 || fixedDimensionRatio >= 0.6) ? 'needs-review' : 'reasonable', score, summary: issues.length ? '检测到需要人工确认的布局风险，白膜已改用更适合实现的流式建议。' : '布局结构可用，白膜按内容流和组件语义生成。', issues, decisions, explicitPositionRatio, fixedDimensionRatio }
}

export function buildWireframe(manifest: Manifest, now = new Date().toISOString()): WireframeDocument {
  const assessment = assessManifest(manifest)
  const blocks = manifest.blocks.filter(block => block.status === 'ok').map(block => blockWireframe(block, manifest.root, assessment))
  const cssPlan = [
    '页面根节点：max-width: 100%; margin-inline: auto; padding-inline: clamp(16px, 4vw, 48px)',
    '区块容器：优先使用 flex / grid，根据内容换行，不复制 MasterGo 的绝对坐标',
    '文本节点：使用 max-width: 100% 和自然行高，避免固定高度造成截断',
    '媒体节点：保留原始宽高比，使用 max-width: 100%; height: auto',
    '响应式：窄屏下将横向区块改为 column，间距使用统一变量',
  ]
  return {
    schemaVersion: 1, id: 'wire-' + manifest.generatedAt.replace(/[^0-9]/g, '').slice(-14), status: 'pending', generatedAt: now,
    jsonPath: 'docs/design/wireframe.json', htmlPath: 'docs/design/wireframe.html',
    source: { generatedAt: manifest.generatedAt, fileId: manifest.source.fileId, pageId: manifest.source.pageId, nodeId: manifest.source.nodeId },
    root: { name: manifest.root.name, width: manifest.root.width, height: manifest.root.height }, assessment, cssPlan, blocks,
    comparisonImages: manifest.blocks.flatMap(block => block.screenshot?.path ? [block.screenshot.path] : []),
  }
}

function relativeWireframeAsset(path: string): string {
  const normalized = path.replaceAll('\\', '/')
  return normalized.startsWith('.mastergo/') ? '../../' + normalized : '../../' + normalized.replace(/^\//, '')
}

export function wireframeHtml(document: WireframeDocument): string {
  const rootWidth = document.root.width ?? 1200, rootHeight = document.root.height ?? 800
  const blocks = document.blocks.map(block => {
    const width = block.width ?? rootWidth, height = block.height ?? rootHeight
    const elements = block.elements.map(element => '<div class="wire-element" style="left:' + (element.x / width * 100).toFixed(2) + '%;top:' + (element.y / height * 100).toFixed(2) + '%;width:' + (element.width / width * 100).toFixed(2) + '%;height:' + (element.height / height * 100).toFixed(2) + '%"><strong>' + safe(element.name, element.tag) + '</strong><small>' + safe(element.layout, 'stack') + ' · ' + element.width + '×' + element.height + '</small></div>').join('')
    return '<article><h2>' + safe(block.name, block.nodeId) + '</h2><div class="wire-canvas" style="aspect-ratio:' + width + '/' + height + '">' + elements + '</div></article>'
  }).join('')
  const images = document.comparisonImages.map(path => '<figure><img src="' + safe(relativeWireframeAsset(path), '') + '" alt="MasterGo 区块参考图"><figcaption>' + safe(path, '') + '</figcaption></figure>').join('')
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>设计白膜</title><style>body{margin:0;background:#f6f7f9;color:#18212f;font:14px/1.5 system-ui,sans-serif}main{max-width:1440px;margin:auto;padding:32px}header,section,article{background:#fff;border:1px solid #dfe3ea;border-radius:16px;padding:20px;margin-bottom:16px}h1,h2{margin:0 0 8px}.muted{color:#687386}.wire-canvas{position:relative;background:linear-gradient(90deg,#eef1f5 1px,transparent 1px),linear-gradient(#eef1f5 1px,transparent 1px);background-size:24px 24px;border:1px dashed #8ea0b5;overflow:hidden}.wire-element{position:absolute;box-sizing:border-box;border:1px solid #4c7dff;background:#dce7ffcc;border-radius:6px;padding:4px;overflow:hidden}.wire-element strong,.wire-element small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wire-element small{color:#405a8a;font-size:11px} .images{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}.images img{max-width:100%;height:auto;border:1px solid #dfe3ea;border-radius:8px}figure{margin:0}</style><main><header><h1>设计白膜</h1><p class="muted">这是实现前的布局讨论稿。坐标来自预读测量，只作为近似参考，不会直接复制成最终 CSS。</p><p>合理性：' + safe(document.assessment.status, '') + ' · 评分 ' + document.assessment.score + '</p></header><section><h2>布局评估</h2><p>' + safe(document.assessment.summary, '') + '</p><ul>' + document.assessment.issues.map(issue => '<li>' + safe(issue, '') + '</li>').join('') + '</ul><h2>CSS 建议</h2><ul>' + document.cssPlan.map(item => '<li><code>' + safe(item, '') + '</code></li>').join('') + '</ul></section><section><h2>元素位置</h2>' + blocks + '</section><section><h2>整体对比图</h2><div class="images">' + (images || '<p class="muted">暂时没有可用参考图</p>') + '</div></section></main></html>'
}

export async function writeWireframe(root: string, document: WireframeDocument): Promise<WireframeDocument> {
  await writeJsonAtomic(root, document.jsonPath, document)
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  await mkdir(join(root, 'docs/design'), { recursive: true })
  await writeFile(join(root, document.htmlPath), wireframeHtml(document), 'utf8')
  return document
}

export async function readWireframe(root: string): Promise<WireframeDocument | undefined> {
  const content = await readOptional(root, 'docs/design/wireframe.json', 4_000_000)
  if (!content) return undefined
  try {
    const value = JSON.parse(content) as WireframeDocument
    return value.schemaVersion === 1 && ['pending', 'approved', 'rejected'].includes(value.status) && Array.isArray(value.blocks) ? value : undefined
  } catch { return undefined }
}

export async function updateWireframeStatus(root: string, status: WireframeStatus, feedback?: string): Promise<WireframeDocument> {
  const current = await readWireframe(root)
  if (!current) throw new Error('当前项目没有待审核的白膜')
  const next: WireframeDocument = { ...current, status, ...(feedback ? { feedback: feedback.slice(0, 4000) } : {}), ...(status === 'approved' ? { approvedAt: new Date().toISOString() } : {}) }
  return writeWireframe(root, next)
}

