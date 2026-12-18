import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designTree, parseDsl } from '../studios/design/src/designDsl.ts'
import { layoutOutline, layoutWireframe } from '../studios/design/src/layoutDocument.ts'
import { christmasDslText } from './christmas-fixture.ts'

test('布局方案：逐个容器写明排布方式；纯图形组与缩放过的实例不展开（圣诞页真实数据）', () => {
  const { root } = designTree(parseDsl(christmasDslText)!)
  const outline = layoutOutline(root, new Map([['55:09477', '内容区「曬出你的聖」']]))
  const line = (pattern: RegExp) => outline.split('\n').find(item => pattern.test(item)) ?? ''
  assert.match(outline, /^# 布局方案/)
  assert.match(line(/33:7714/), /主会场（33:7714） 750×4216 → \*\*文档流（自上而下）\*\*，高度由内容撑开/)
  // 主视觉：定高的 flex 纵向盒子，主视觉图是它的背景；操作区贴底，只有贴边的悬浮按钮定位
  assert.match(line(/^ +- 〔主视觉〕/), /〔主视觉〕定高盒子：高 1430，\*\*flex 纵向\*\*，下内边距 45；内容照常自上而下排，中间隔着画面的那一组贴底，只有贴边的悬浮件绝对定位/)
  assert.match(outline, /〔一行〕flex 横向，贴底（margin-top: auto，从这一项起沿底部往上排），左 15，项间距 19/)
  assert.match(line(/53:9469）/), /〔悬浮·绝对定位 right 0 top 357〕/)
  assert.match(outline, /〔背景〕7（55:19635）：写成这个盒子自己的 background/)
  // 奖品区：面板是主体进文档流，标题条钉住；面板里的内容栏是稿面的自动布局
  assert.match(line(/55:2031）/), /〔流式，上间距 47，左 45\.3〕 蒙版组 9（55:2031） 662×644 → \*\*文档流/)
  assert.match(line(/55:1376）/), /〔钉住·绝对定位 left 213\.3 top 0〕/)
  assert.match(line(/55:2561）/), /容器 31（55:2561） 642×548 → \*\*grid 3 列\*\*，列距 0，行距 48（稿面是纵向 flex 套 2 行横向 flex，各行等列对齐：写成 grid，子项平铺，不需要行容器）/)
  // 别名优先；规则区的文字栏居中
  assert.match(line(/55:09477）/), /内容区「曬出你的聖」（55:09477）/)
  assert.match(line(/55:21735）/), /〔流式，上间距 97，水平居中〕/)
  assert.match(outline, /图形组（\d+ 层，不含文字：整组当一幅图摆放）/)
  assert.match(outline, /缩放过的实例（内部坐标与外框不成比例）：整体当一幅图，用节点整图/)
  assert.ok(outline.length < 40_000, String(outline.length))
})

test('线框预览：每个节点一个带标记的盒子，流式内容不用绝对定位；自动布局缺的对齐与内边距按几何关系补上', () => {
  const { root } = designTree(parseDsl(christmasDslText)!)
  const html = layoutWireframe(root)
  assert.match(html, /^<!doctype html>/)
  const tagOf = (id: string) => html.match(new RegExp('<div data-design="' + id.replace(/[/]/g, '\/') + '"[^>]*>'))?.[0] ?? ''
  // 页面根：文档流，不写死高度
  assert.match(tagOf('33:7714'), /display:flow-root/); assert.doesNotMatch(tagOf('33:7714'), /[^-]height:/)
  // 奖品面板进文档流（外边距），标题条钉住（绝对定位）
  assert.match(tagOf('55:2031'), /style="margin-top:47px;margin-left:45\.3px;/)
  assert.match(tagOf('55:1376'), /position:absolute;left:213\.3px;top:0px;/)
  assert.match(tagOf('55:2561'), /display:grid;grid-template-columns:214px 214px 214px;column-gap:0px;row-gap:48px;/)
  // 稿面没写对齐与内边距的自动布局：胶囊里的字居中、提示条上下留白
  assert.match(tagOf('53:9485'), /align-items:center;/)
  assert.match(tagOf('55:10629'), /padding:10px 0px 10px 0px;/)
  // 主视觉：按钮在贴底的一行里，不定位；只有贴边的悬浮按钮定位
  assert.doesNotMatch(tagOf('49:3903'), /position:absolute/)
  assert.match(html, /<div class="k-stage" style="position:relative;display:flex;flex-direction:column;height:1430px;padding-bottom:45px;/)
  assert.match(html, /<div style="display:flex;align-items:flex-start;width:max-content;flex:none;margin-top:auto;margin-left:15px;">/)
  assert.match(tagOf('53:9469'), /class="k-stage"[^>]*position:absolute;left:644px;top:357px;/)
})
