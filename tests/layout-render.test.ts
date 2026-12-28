import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import postcss from 'postcss'
import tailwind from '@tailwindcss/postcss'
import type { DesignTreeNode, RawNode } from '../studios/design/src/designDsl.ts'
import { encodePng } from '../studios/design/src/compare.ts'
import { MagicCanvas } from '../studios/design/src/magicCanvas.ts'
import { preRead } from '../studios/design/src/reader.ts'
import { rpxSetup } from '../studios/design/src/unit.ts'
import { buildSkeleton, skeletonHtml, skeletonVue } from '../studios/design/src/layoutSkeleton.ts'
import { loadChromium, locatePlaywright } from '../studios/design/src/measure.ts'

function card(id: string, x: number, y: number, width: number): DesignTreeNode {
  return {
    id, name: id, kind: 'frame', box: { x, y, width, height: 32 },
    flex: { flexDirection: 'row', mainSizing: 'fixed', crossSizing: 'fixed', alignItems: 'center' },
    children: [{
      id: id + '-text', name: '文字', kind: 'text', box: { x, y: y + 6, width: 24, height: 20 },
      text: '示例', runs: [{ text: '示例', size: 12, lineHeight: '20px' }],
    }],
  }
}

// 两种输出分别对照设计坐标，防止它们同时偏移却相互验证通过。
test('浏览器实测页面骨架和 Vue/Tailwind 的布局', async t => {
  const module = await locatePlaywright({ explicit: process.env.DSH_PLAYWRIGHT_MODULE, roots: [process.cwd()] })
  if (!module) {
    assert.ok(!process.env.DSH_PLAYWRIGHT_MODULE, '请检查 DSH_PLAYWRIGHT_MODULE 路径')
    return t.skip('未安装可选的 Playwright')
  }
  const browser = await (await loadChromium(module)).launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 360, height: 900 } })
  const page = await context.newPage()
  const vue = await readFile(createRequire(import.meta.url).resolve('vue/dist/vue.global.prod.js'), 'utf8')

  async function verify(root: DesignTreeNode, preview: string, component: string, mobile = false) {
    const { width } = root.box
    const template = component.split('<template>')[1]!.split('</template>')[0]!
    const classes = [...template.matchAll(/class="([^"]+)"/g)].map(match => match[1]).join(' ')
    const styles = await postcss([tailwind()]).process(
      '@import "tailwindcss" source(none); @source inline("' + classes + '");',
      { from: 'layout-render.css' },
    )
    let css = styles.css
    if (mobile) {
      const rpx = await import('data:text/javascript;base64,' + Buffer.from(rpxSetup().code).toString('base64'))
      css = (await postcss([rpx.default()]).process(css, { from: undefined })).css + ':root{--rpx:calc(min(100vw, 750px) / 750)}'
    }
    const app = '<!doctype html><style>' + css + '</style><div id="app"></div><script>' + vue
      + '</script><script>Vue.createApp({template:' + JSON.stringify(template) + '}).mount("#app")</script>'
    const outputs = [['骨架', preview, width], ['Vue/Tailwind', app, width]] as const
    for (const [format, html, viewport] of [...outputs, ...(mobile ? [['移动端', app, 375] as const] : [])]) {
      await t.test(root.name + ' · ' + format, async () => {
        await page.setViewportSize({ width: viewport, height: 900 })
        await page.setContent(html)
        const boxes = await page.evaluate(() => {
          const result: Record<string, number[]> = {}
          for (const el of document.querySelectorAll('[data-design]')) {
            const { x, y, width, height } = el.getBoundingClientRect()
            result[el.getAttribute('data-design')!] = [x, y, width, height]
          }
          return result
        })
        for (const { id, box } of [...root.children!, root]) {
          const expected = [box.x, box.y, box.width, box.height].map(n => n * viewport / width)
          assert.deepEqual(boxes[id], expected, id + ' 的位置与尺寸')
        }
      })
    }
  }

  async function check(name: string, cards: DesignTreeNode[], width = 360) {
    const height = Math.max(...cards.map(item => item.box.y + item.box.height))
    const root: DesignTreeNode = { id: 'page', name, kind: 'frame', box: { x: 0, y: 0, width, height }, children: cards }
    const layout = buildSkeleton(root, { assets: new Map(), whole: new Map() })
    await verify(root, skeletonHtml(layout), skeletonVue(layout, n => n + 'px'))
  }

  // 独立生成参考图和原始设计数据。故意打乱图层顺序，保留过期的布局声明。
  for (const width of [360, 361, 750]) {
    const height = 64, cell = Math.floor((width - 48) / 2)
    // 奇数宽度的容器在末尾多留 1px，不应把这 1px 平摊给卡片。
    const padding = width % 2 ? '12px 16px 20px' : '4px'
    const cards = [16, 32 + cell].map((x, i) => card('2:' + i, x, 12, cell))
    const data = Buffer.alloc(width * height * 4, 255)
    const children: RawNode[] = cards.map(({ id, box, flex }, i) => {
      for (let y = 12; y < 44; y++) for (let x = box.x; x < box.x + cell; x++) data.set([32, 96, 192], (y * width + x) * 4)
      return {
        id, name: '卡片', type: 'FRAME', fill: 'blue', flexContainerInfo: flex,
        layoutStyle: { relativeX: box.x, relativeY: 12, width: cell, height: 32 },
        children: [{ id: '3:' + i, type: 'TEXT', text: [{ text: '示例', font: 'body' }],
          layoutStyle: { relativeX: 0, relativeY: 6, width: 24, height: 20 } }],
      }
    })
    const target = { fileId: '7', pageId: '2', nodeId: '1:1' }
    const canvas = new MagicCanvas({
      render: async () => encodePng({ width, height, data }),
      dsl: async () => ({
        styles: { blue: { value: ['#2060C0'] }, body: { value: { size: 12, lineHeight: '20' } } },
        nodes: [{ id: target.nodeId, type: 'FRAME', name: '页面', layoutStyle: { width, height },
          flexContainerInfo: { flexDirection: 'column', mainSizing: 'fixed', crossSizing: 'fixed', padding, gap: '36px' },
          children: children.reverse() }],
      }),
      vectors: async () => ({ svgs: new Map(), props: new Map(), sections: 0, unresolved: 0 }),
      image: async () => Buffer.alloc(0),
    })
    const root = await realpath(await mkdtemp(join(tmpdir(), 'layout-render-')))
    t.after(() => rm(root, { recursive: true, force: true }))
    const result = await preRead({ execute: canvas.execute, signal: t.signal }, {
      root, target, readVariables: false, dsl: () => canvas.dsl(), magic: () => canvas.summary(),
      stack: 'vue-tailwind', unit: { unit: width === 750 ? 'rpx' : 'px' },
    })
    assert.ok(result.ok, JSON.stringify(result))
    const plan = result.manifest.layoutPlan
    assert.ok(plan?.skeletonPreview && plan.skeleton)
    const expected: DesignTreeNode = { id: target.nodeId, name: width + 'px 首图与逆序图层', kind: 'frame', box: { x: 0, y: 0, width, height }, children: cards }
    await verify(expected, await readFile(join(root, plan.skeletonPreview), 'utf8'), await readFile(join(root, plan.skeleton), 'utf8'), width === 750)
  }

  // 由宽度、列数和间距生成独立样本，反转图层顺序，避免依赖导出顺序或特定画板。
  for (const width of [320, 375, 750, 1440]) {
    for (const columns of [2, 3, 4]) {
      const inset = 12, gap = 8
      const cell = Math.floor((width - 2 * inset - (columns - 1) * gap) / columns)
      const rows = [48, 88, 129].flatMap(y => Array.from({ length: columns }, (_, i) =>
        card('cell-' + y + '-' + i, inset + i * (cell + gap), y, cell),
      ))
      await check(width + 'px 混排 ' + columns + ' 列', [
        card('title', inset, 0, width - 2 * inset), ...rows.reverse(),
      ], width)
    }
  }

  await check('标题和非居中的卡片行混排', [
    card('heading', 16, 0, 328), card('left', 16, 44, 120), card('right', 152, 44, 144),
  ])
  await check('长列表保留 8px 和 9px 的间距差异', [
    card('first', 0, 0, 360),
    ...Array.from({ length: 16 }, (_, i) => card('item-' + i, 0, 40 + i * 41, 360)),
  ])
  await check('连续卡片比内容高 1px 时保留每项的高度', Array.from({ length: 24 }, (_, i) => {
    const item = card('item-' + i, 0, i * 41, 360)
    item.box.height = 33
    item.flex!.padding = '6px 0'
    return item
  }))
  await check('列表保留 1px 留白与轻微叠放', [
    card('a', 0, 0, 360), card('b', 0, 33, 360), card('c', 0, 64, 360), card('d', 0, 104, 360),
  ])
  await check('卡片横向间距只差 1px 也不累积', [
    card('a', 0, 0, 80), card('b', 88, 0, 80), card('c', 177, 0, 80), card('d', 266, 0, 80),
  ])
  await check('多行卡片的列距和行距都不相等', [0, 40, 96].flatMap(y =>
    [8, 120, 252].map(x => card('card-' + x + '-' + y, x, y, 100)),
  ))
  await check('列距固定但行距不同', [0, 40, 96].flatMap(y =>
    [16, 188].map(x => card('card-' + x + '-' + y, x, y, 156)),
  ))
  await check('两列宽度仅差 1px', [0, 40].flatMap(y =>
    [card('left-' + y, 16, y, 156), card('right-' + y, 188, y, 155)],
  ))
  await check('横排保留 1px 的非对称留白', [
    card('a', 1, 0, 160), card('b', 180, 0, 180),
  ])
  await check('同列卡片的左右留白相差 1px', [
    card('a', 16, 0, 328), card('b', 17, 40, 328), card('c', 16, 80, 327),
  ])
  await check('接近通栏的卡片保留 1px 边距', [
    card('a', 0, 0, 360), card('b', 1, 40, 359), card('c', 0, 80, 359),
  ])
  await check('同一行卡片顶部相差 1px 时保留后续行的位置', [
    card('a', 16, 0, 156), card('b', 188, 1, 156), card('c', 16, 41, 328),
  ])
  await check('等距网格保留左右留白', [0, 40].flatMap(y =>
    [16, 188].map(x => card('card-' + x + '-' + y, x, y, 156)),
  ))
})
