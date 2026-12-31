/**
 * 还原过程日志：工作室把每一步做了什么、结果如何、报了什么错，按时间追加到项目里的一份文件。
 * 还原不理想时，用户与排查的人不必再靠模型的事后转述——哪一步没做、哪一步报错、相似度怎么变的，都在这里。
 * 工作室只能看到经过它的调用；模型自己在命令行里遇到的报错（构建失败、脚本出错），由模型用 design_review(stage=note) 补记。
 */
import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const JOURNAL_PATH = 'docs/design/journal.md'
/** 日志超过这个大小就从头另起，旧的留一份。 */
const MAX_BYTES = 400_000

const stamp = (now: Date) => now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0') + ' ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0')
const oneLine = (text: string, max: number) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? flat.slice(0, max) + '…' : flat }

/**
 * 追加一条。写不进去（目录只读等）不影响主流程。
 * @param kind step = 一步的结果；error = 报错；note = 模型补记的报错或说明。
 */
export async function appendJournal(root: string, kind: 'step' | 'error' | 'note', title: string, detail = '', now = new Date()): Promise<void> {
  try {
    const file = join(root, JOURNAL_PATH)
    let size = -1
    try { size = (await stat(file)).size } catch (error) { /* 还没有日志 */ }
    if (size < 0 || size > MAX_BYTES) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, '# 还原过程日志\n\n设计工作室自动记录：每一步的结果与报错按时间追加。「补记」是模型自己记下的命令行报错。\n')
    }
    const mark = kind === 'error' ? '❌ 报错' : kind === 'note' ? '📝 补记' : '▸'
    await appendFile(file, '\n- `' + stamp(now) + '` ' + mark + ' **' + oneLine(title, 120) + '**' + (detail ? '：' + oneLine(detail, 900) : ''))
  } catch (error) { /* 日志写不了不拦流程 */ }
}

/** 把一次检查或比对的结果压成日志里的一句话。 */
export function describeOutcome(stage: string, result: Record<string, unknown>): string {
  const issues = Array.isArray(result.issues) ? result.issues as unknown[] : []
  const parts: string[] = []
  if (typeof result.ready === 'boolean') parts.push(result.ready ? '通过' : '未通过')
  if (issues.length) parts.push(issues.length + ' 个问题，如：' + issues.slice(0, 3).map(item => oneLine(String(item), 140)).join('；'))
  const summary = result.summary as { failures?: number; pageSimilarity?: number; blocking?: { field: string; count: number }[] } | undefined
  if (summary) parts.push('第 ' + String(result.round ?? '?') + ' 轮，失败 ' + (summary.failures ?? 0) + ' 条' + (summary.pageSimilarity === undefined ? '' : '，整页相似度 ' + summary.pageSimilarity) + (summary.blocking?.length ? '，不能放行的 ' + summary.blocking.map(item => item.field + '×' + item.count).join('、') : ''))
  const pixels = (result.page ?? result.fidelity) as { exact?: { mismatched: number; total: number } } | undefined
  if (pixels?.exact) parts.push('原尺寸差异 ' + pixels.exact.mismatched + ' / ' + pixels.exact.total + ' 像素')
  const history = result.history as { restored?: { round: number; files: string[] } } | undefined
  if (history?.restored) parts.push('比最好的一轮差得多，已把 ' + history.restored.files.length + ' 个文件恢复到第 ' + history.restored.round + ' 轮')
  const fidelity = result.fidelity as { status?: string; verdict?: string; pageSimilarity?: number; failures?: number; reason?: string } | undefined
  if (fidelity) parts.push(fidelity.status === 'compared' ? '自动比对：' + (fidelity.verdict === 'restored' ? '已还原' : '未还原') + (fidelity.pageSimilarity === undefined ? '' : '，整页相似度 ' + fidelity.pageSimilarity) + '，差异 ' + (fidelity.failures ?? 0) + ' 处' : '自动比对没做成：' + oneLine(String(fidelity.reason ?? ''), 160))
  return parts.join('；') || stage
}
