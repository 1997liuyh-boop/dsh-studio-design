/**
 * 几层铺满的色块合成容器的外观：每层的描边、阴影都要留下；字间距的百分比按字号换算。
 * 真实稿的情形：日期胶囊是两层一样大的圆角矩形，底下一层 5px 浅色外描边，上面一层 3px 深色外描边，再压一行字间距 -2% 的字。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSkeleton, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'

type Node = Parameters<typeof buildSkeleton>[0]
const make = (id: string, kind: Node['kind'], box: [number, number, number, number], children?: Node[], extra: Partial<Node> = {}): Node => ({ id, name: id, kind, box: { x: box[0], y: box[1], width: box[2], height: box[3] }, ...(children ? { children } : {}), ...extra })
const find = (page: SkeletonElement, id: string): SkeletonElement | undefined => page.id === id ? page : page.children.map(child => find(child, id)).find(Boolean)
const value = (element: SkeletonElement, property: string) => element.decls.find(([name]) => name === property)?.[1]
const text = (id: string, box: [number, number, number, number], letterSpacing?: string) => make(id, 'text', box, undefined, { text: '2026.12.24', runs: [{ text: '2026.12.24', size: 26, ...(letterSpacing ? { letterSpacing } : {}) }] })
const build = (pill: Node) => buildSkeleton(make('root', 'frame', [0, 0, 750, 400], [pill, text('note', [0, 200, 100, 30])], { flex: { flexDirection: 'column' } }), { assets: new Map(), whole: new Map() })
const layer = (id: string, fill: string, extra: Partial<Node> = {}) => make(id, 'shape', [0, 0, 391, 40], undefined, { fill, radius: '232px', ...extra })

test('两层铺满的色块都有外描边：上面一层的写成 outline，下面更宽的那一圈写成向外扩的阴影；下面的不比上面宽就看不见，不写', () => {
  const pill = (lower: number, upper: number) => make('pill', 'group', [0, 0, 391, 40], [
    layer('lower', '#DF2F2F', { stroke: { color: '#FAD789', width: lower, align: 'outside' } }),
    layer('upper', '#E8492E', { stroke: { color: '#641310', width: upper, align: 'outside' } }),
    text('label', [14, 2, 363, 36], '-2%'),
  ])
  const wide = find(build(pill(5, 3)), 'pill')!
  assert.equal(value(wide, 'outline'), '3px solid #641310'); assert.equal(value(wide, 'box-shadow'), '0 0 0 5px #FAD789'); assert.equal(value(wide, 'background'), '#E8492E')
  assert.equal(wide.decls.filter(([name]) => name === 'outline').length, 1)
  const hidden = find(build(pill(2, 3)), 'pill')!
  assert.equal(value(hidden, 'outline'), '3px solid #641310'); assert.equal(value(hidden, 'box-shadow'), undefined)
  // 只有一层有描边：照旧
  const single = find(build(make('pill', 'group', [0, 0, 391, 40], [layer('lower', '#DF2F2F', { stroke: { color: '#FAD789', width: 5, align: 'outside' } }), layer('upper', '#E8492E'), text('label', [14, 2, 363, 36])])), 'pill')!
  assert.equal(value(single, 'outline'), '5px solid #FAD789'); assert.equal(value(single, 'box-shadow'), undefined)
})

test('上面一层的内描边和下面一层的投影都留下；被上面不透明底色盖住的内描边不画', () => {
  const both = find(build(make('pill', 'group', [0, 0, 391, 40], [
    layer('lower', '#DF2F2F', { effects: ['box-shadow: 0px 2px 6px 0px rgba(0, 0, 0, 0.15);'] }),
    layer('upper', '#E8492E', { stroke: { color: '#111111', width: 2, align: 'inside' } }),
    text('label', [14, 2, 363, 36]),
  ])), 'pill')!
  assert.equal(value(both, 'box-shadow'), 'inset 0 0 0 2px #111111, 0px 2px 6px 0px rgba(0, 0, 0, 0.15)')
  const covered = find(build(make('pill', 'group', [0, 0, 391, 40], [
    layer('lower', '#DF2F2F', { stroke: { color: '#222222', width: 4, align: 'inside' }, effects: ['box-shadow: 0px 2px 6px 0px rgba(0, 0, 0, 0.15);'] }),
    layer('upper', '#FFFFFF'),
    text('label', [14, 2, 363, 36]),
  ])), 'pill')!
  assert.equal(value(covered, 'box-shadow'), '0px 2px 6px 0px rgba(0, 0, 0, 0.15)')
})

test('字间距：百分比是字号的百分之几，换成像素；纯数字照旧是像素；小到看不出来的不写', () => {
  const spacing = (letterSpacing: string) => value(find(build(make('pill', 'group', [0, 0, 391, 40], [layer('lower', '#DF2F2F'), text('label', [14, 2, 363, 36], letterSpacing)])), 'label')!, 'letter-spacing')
  assert.equal(spacing('-2%'), '-0.5px')
  assert.equal(spacing('4%'), '1px')
  assert.equal(spacing('2'), '2px')
  assert.equal(spacing('0.1%'), undefined)
})
