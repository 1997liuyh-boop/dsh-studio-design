/**
 * christmas 回放夹具：2026-11-30 对 MasterGo「主会场」（33:7714，750×4216 的移动端活动页）的一次真实预读。
 * 根结构与各区块导出 HTML 原样保留，素材只保留像素尺寸（位图按尺寸现造）。
 * 这份稿集中了 Vibe 导出的各种缺口：实例没有坐标、翻转件丢变换、蒙版裁切后的位图与样式几何不一致、
 * 文件名带括号、描边转成 border 后挤掉文字、专用字体。
 */
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { encodePng } from '../studios/design/src/compare.ts'
import type { ToolCallInput, ToolCallOutcome } from '../studios/design/src/host.ts'

const fixture = (name: string) => new URL('./fixtures/christmas/' + name, import.meta.url)
export const rootHtml = await readFile(fixture('root.html'), 'utf8')
export const assetTable = JSON.parse(await readFile(fixture('assets.json'), 'utf8')) as Record<string, { path: string; width?: number; height?: number; alpha?: number }[]>
export const blockNames = JSON.parse(await readFile(fixture('names.json'), 'utf8')) as Record<string, string>
/** Magic 区块清单（getDesignSections 的目录）：整页绝对坐标，作为几何真值。 */
export const magicSections = JSON.parse(await readFile(fixture('magic-sections.json'), 'utf8')) as { id: string; name: string; type: string; x: string; y: string; width: string; height: string }[]

const slug = (id: string) => id.replace(/[^A-Za-z0-9]+/g, '-')
export const blockHtml = (id: string) => readFile(fixture('blocks/' + slug(id) + '.html'), 'utf8')
/** MasterGo 节点数据接口返回的整份设计数据（2026-12-01 读取，矢量路径数据已去掉）。比导出结构晚一天，个别图层已被设计师调整过。 */
export const christmasDslText = await readFile(fixture('dsl.json'), 'utf8')

/** 只含尺寸所需字节的 PNG / JPEG 头。 */
function pngHead(width: number, height: number): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8); head.write('IHDR', 12); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20)
  return head
}
function jpegHead(width: number, height: number): Buffer {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03, 0x01, 0x11, 0x00])
}
/** 整张图同一透明度的真实 PNG：用来验证「不透明度已画进文件」的判断。 */
function translucentPng(width: number, height: number, alpha: number): Buffer {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) { data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = alpha }
  return encodePng({ width, height, data })
}

export interface Canvas { calls: { name: string; args: Record<string, unknown> }[]; /** 模拟画布截图失败。 */ noScreenshots?: boolean }

function targetId(value: unknown): string {
  const target = String(value)
  return target.startsWith('https://') ? new URL(target).searchParams.get('layer_id') ?? '' : target
}

/** 假画布：get_selection_node 返回根结构，get_frontend_code 按节点写出当时的导出 HTML 与同尺寸素材。 */
export function christmasHost(root: string, canvas: Canvas = { calls: [] }) {
  let clock = 0
  const execute = async (input: ToolCallInput): Promise<ToolCallOutcome> => {
    const args = input.arguments as Record<string, unknown>
    const tool = input.name.replace('mcp__design_mastergo__', '')
    canvas.calls.push({ name: tool, args })
    if (tool === 'get_selection_node') return { isError: false, content: [{ type: 'text', text: '- 节点: 主会场 (33:7714)\n代码内容：\n' + rootHtml }] }
    if (tool === 'get_variables') return { isError: false, content: [{ type: 'text', text: '✅ 变量 3 个' }] }
    if (tool === 'get_screenshot') {
      // 节点截图：按请求的倍数写一张带尺寸的图；canvas.noScreenshots 为真时模拟截图失败。
      if (canvas.noScreenshots) return { isError: true, error: { message: '截图失败' }, content: [] }
      const id = targetId(args.targetNodeId), scale = Number(args.scale ?? 1)
      const path = join(root, 'shots', id.replace(/[^A-Za-z0-9]+/g, '-') + '@' + scale + '.png')
      // 根节点的截图是整页参考图：按设计稿尺寸给一张真实可解码的图。
      await mkdir(join(root, 'shots'), { recursive: true }); await writeFile(path, id === '33:7714' ? translucentPng(Math.round(750 * scale), Math.round(4216 * scale), 255) : pngHead(120 * scale, 60 * scale))
      return { isError: false, content: [{ type: 'text', text: '- [' + id + '] ' + path }] }
    }
    const id = targetId((args.targetNodeIds as string[])[0]!)
    const dir = join(root, String(args.outDir))
    let html: string
    try { html = await blockHtml(id) } catch (error) { return { isError: true, error: { message: '❌ 获取失败: 节点 ' + id + ' 不在夹具里' }, content: [] } }
    const file = join(dir, (blockNames[id] ?? 'block').replace(/[\\/:*?"<>|\s]+/g, '-') + '.html')
    await mkdir(dir, { recursive: true }); await writeFile(file, html, 'utf8')
    for (const asset of assetTable[id] ?? []) {
      const target = join(dir, asset.path)
      await mkdir(dirname(target), { recursive: true })
      const width = asset.width ?? 16, height = asset.height ?? 16
      if (/\.svg$/i.test(asset.path)) await writeFile(target, '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '"></svg>')
      else if (/\.png$/i.test(asset.path)) await writeFile(target, asset.alpha ? translucentPng(width, height, asset.alpha) : pngHead(width, height))
      else await writeFile(target, jpegHead(width, height))
    }
    return { isError: false, content: [{ type: 'text', text: '✅ 已导出 HTML（共 1 个文件）\n- [1] ' + file + '（图片 0，图标 0，图形 0）' }] }
  }
  assert.ok(rootHtml.includes('data-node-id="33:7714"'))
  return { canvas, host: { execute, signal: new AbortController().signal, now: () => clock, sleep: async (ms: number) => { clock += ms } } }
}

export const christmasTarget = { fileId: '209137020368417', pageId: '33:03', nodeId: '33:7714' }
