/**
 * 比对轮次记录：每一次整页比对都把结果摘要与当时的实现文件存一份。
 * 修复往往是「改好一处、碰坏两处」——整段重写组件时，把上一轮已经还原对的内容删掉或改坏；
 * 只看当前这一轮的差异清单发现不了这一点。这里拿本轮与之前各轮比：
 *   · 上一轮页面上有、这一轮没有了的节点（被删掉的内容）；
 *   · 整页图片对比里相似度明显下降的区块（被改坏的内容）；
 * 并指明哪一轮的文件快照里是好的版本，让修复者恢复它而不是重新摸索。
 * 记录写在项目的 docs/design/compare/ 下，换会话也接得上；重新预读设计稿后从头记。
 */
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const ROUNDS_DIR = 'docs/design/compare/rounds'
export const HISTORY_PATH = 'docs/design/compare/history.json'
/** 区块相似度比历史最好的一轮低这么多，算被改坏。 */
export const REGRESSION_DROP = 0.08
/** 整页相似度比历史最好的一轮低这么多，工作室自动把实现文件恢复到那一轮。 */
export const RESTORE_DROP = 0.05
/** 快照只留最近几轮，外加整页相似度最高的那一轮。 */
const KEEP_ROUNDS = 3

export interface RoundRecord {
  round: number
  at: string
  pageSimilarity?: number
  failures: number
  /** 区块节点 ID → 这个区块在整页图片对比里的相似度。 */
  blocks: Record<string, number>
  /** 这一轮页面上量到的全部节点 ID。 */
  measured: string[]
  /** 快照里的实现文件（项目内相对路径）。 */
  files: string[]
}
export interface RoundHistory { design: string; rounds: RoundRecord[] }

export interface Regression {
  /** removed = 上一轮有、这一轮没有的节点；regressed = 相似度明显下降的区块。 */
  kind: 'removed' | 'regressed'
  block: string
  node: string
  name?: string
  expected: string
  actual: string
  /** 好的版本在哪一轮的快照里。 */
  round: number
  nodes?: string[]
}

/**
 * 页面的实现文件：带着这次设计稿节点标记的源码——Vue 单文件组件、React 组件（.tsx / .jsx）、单页 HTML。
 * 只看常见源码目录（单页 HTML 还可能放在 public 或项目根），文件数与大小有上限。
 * @param ids 设计稿根与各区块的节点 ID。
 */
export async function implementationFiles(root: string, ids: readonly string[]): Promise<string[]> {
  const found: string[] = []
  let budget = 800
  const visit = async (dir: string, depth: number, extension: RegExp = /\.(?:vue|[jt]sx|html?)$/): Promise<void> => {
    if (depth > 6 || budget <= 0) return
    let entries
    try { entries = await readdir(join(root, dir), { withFileTypes: true }) } catch (error) { return }
    for (const entry of entries) {
      if (budget <= 0) return
      const path = dir ? dir + '/' + entry.name : entry.name
      if (entry.isSymbolicLink() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      // 项目根只看摆在那里的 .html，不往下走（下面的目录由后面点名的几个各自去看）。
      if (entry.isDirectory()) { if (dir) await visit(path, depth + 1, extension); continue }
      if (!entry.isFile() || !extension.test(entry.name)) continue
      budget -= 1
      try {
        if ((await stat(join(root, path))).size > 2_000_000) continue
        const text = await readFile(join(root, path), 'utf8')
        if (ids.some(id => text.includes('data-design="' + id + '"') || text.includes("data-design='" + id + "'"))) found.push(path)
      } catch (error) { /* 读不了的文件不管 */ }
    }
  }
  for (const dir of ['app', 'src', 'pages', 'components', 'layouts']) await visit(dir, 0)
  await visit('public', 0, /\.html?$/)
  await visit('', 0, /\.html?$/)
  return found.slice(0, 60)
}

/**
 * 把实现文件恢复成某一轮快照里的样子。只动那一轮快照里有的文件；这一轮新建的文件留着不删。
 * @returns 恢复了的文件；那一轮没有快照时为空。
 */
export async function restoreRound(root: string, design: string, round: number): Promise<string[]> {
  const record = (await readHistory(root, design)).rounds.find(item => item.round === round)
  const restored: string[] = []
  for (const file of record?.files ?? []) {
    try { await copyFile(join(root, ROUNDS_DIR, String(round), file), join(root, file)); restored.push(file) }
    catch (error) { /* 快照里缺这个文件：跳过 */ }
  }
  return restored
}

/**
 * 页面被整份换掉（重新生成）之后，之前各轮的记录与快照不再作数。
 * 不清掉的话，新页面只要比旧页面最好的一轮差一点，就会被「恢复」成旧页面的文件。
 */
export async function resetRounds(root: string): Promise<void> {
  await rm(join(root, HISTORY_PATH), { force: true }).catch(() => undefined)
  await rm(join(root, ROUNDS_DIR), { recursive: true, force: true }).catch(() => undefined)
}

async function readHistory(root: string, design: string): Promise<RoundHistory> {
  try {
    const history = JSON.parse(await readFile(join(root, HISTORY_PATH), 'utf8')) as RoundHistory
    if (history.design === design && Array.isArray(history.rounds)) return history
  } catch (error) { /* 没有记录或已损坏：从头记 */ }
  return { design, rounds: [] }
}

/**
 * 记下这一轮，并与之前各轮比较。
 * @param input.design 这次预读的标识（清单的生成时间）：重新预读后是另一份设计数据，不与旧记录比。
 * @param input.expected 规格表里要求能量到的节点 ID → 所在区块与名称；只有它们被删才报。
 * @returns 回退清单，与本轮在记录里的轮次。
 */
export async function trackRound(root: string, input: {
  design: string
  pageSimilarity?: number
  failures: number
  blocks: Record<string, number>
  blockNames: Record<string, string>
  measured: readonly string[]
  expected: ReadonlyMap<string, { block: string; name?: string }>
  ids: readonly string[]
}): Promise<{ round: number; regressions: Regression[]; best?: { round: number; pageSimilarity: number } }> {
  const history = await readHistory(root, input.design)
  const previous = history.rounds.at(-1), round = (previous?.round ?? 0) + 1
  const regressions: Regression[] = []
  if (previous) {
    // 被删掉的内容：上一轮量到、这一轮量不到。按区块归并成一条。
    const now = new Set(input.measured), gone = previous.measured.filter(id => !now.has(id) && input.expected.has(id))
    const byBlock = new Map<string, string[]>()
    for (const id of gone) { const block = input.expected.get(id)!.block; byBlock.set(block, [...(byBlock.get(block) ?? []), id]) }
    for (const [block, ids] of byBlock) {
      regressions.push({
        kind: 'removed', block, node: ids[0]!, name: input.blockNames[block], round: previous.round, nodes: ids.slice(0, 12),
        expected: '第 ' + previous.round + ' 轮页面上有这 ' + ids.length + ' 个节点（' + ids.slice(0, 5).map(id => input.expected.get(id)!.name ?? id).join('、') + (ids.length > 5 ? ' 等' : '') + '）',
        actual: '这一轮找不到了：这一轮的修改把它们删掉了，或删掉了它们的 data-design。从 ' + ROUNDS_DIR + '/' + previous.round + '/ 的文件快照里把这几处恢复回来；修复只改差异清单点名的地方，不要整段重写组件',
      })
    }
    // 被改坏的区块：与历史上最好的一轮比。
    for (const [block, similarity] of Object.entries(input.blocks)) {
      let best: RoundRecord | undefined
      for (const record of history.rounds) if (record.blocks[block] !== undefined && (!best || record.blocks[block]! > best.blocks[block]!)) best = record
      if (!best || best.blocks[block]! - similarity < REGRESSION_DROP) continue
      regressions.push({
        kind: 'regressed', block, node: block, name: input.blockNames[block], round: best.round,
        expected: '第 ' + best.round + ' 轮这个区块与设计稿的相似度 ' + best.blocks[block],
        actual: '这一轮降到 ' + similarity + '：这一轮的修改把它改坏了。对照 ' + ROUNDS_DIR + '/' + best.round + '/ 的文件快照，把这个区块恢复成那一轮的写法，再只处理差异清单里点名的地方',
      })
    }
  }
  // 存快照：实现文件按原路径拷进本轮目录。
  const files = await implementationFiles(root, input.ids)
  for (const file of files) {
    try { const target = join(root, ROUNDS_DIR, String(round), file); await mkdir(dirname(target), { recursive: true }); await copyFile(join(root, file), target) }
    catch (error) { /* 个别文件拷不了不影响比对 */ }
  }
  history.rounds.push({ round, at: new Date().toISOString(), ...(input.pageSimilarity === undefined ? {} : { pageSimilarity: input.pageSimilarity }), failures: input.failures, blocks: input.blocks, measured: [...input.measured], files })
  // 只留最近几轮与整页相似度最高的一轮的快照；摘要全留（最多 40 轮）。
  const scored = history.rounds.filter(record => record.pageSimilarity !== undefined)
  const top = scored.length ? scored.reduce((a, b) => (b.pageSimilarity! > a.pageSimilarity! ? b : a)) : undefined
  const keep = new Set([...history.rounds.slice(-KEEP_ROUNDS).map(record => record.round), ...(top ? [top.round] : [])])
  for (const record of history.rounds) if (!keep.has(record.round) && record.files.length) { await rm(join(root, ROUNDS_DIR, String(record.round)), { recursive: true, force: true }).catch(() => undefined); record.files = [] }
  history.rounds = history.rounds.slice(-40)
  await mkdir(join(root, dirname(HISTORY_PATH)), { recursive: true })
  await writeFile(join(root, HISTORY_PATH), JSON.stringify(history))
  const earlier = scored.filter(record => record.round !== round)
  const best = earlier.length ? earlier.reduce((a, b) => (b.pageSimilarity! > a.pageSimilarity! ? b : a)) : undefined
  return { round, regressions, ...(best ? { best: { round: best.round, pageSimilarity: best.pageSimilarity! } } : {}) }
}
