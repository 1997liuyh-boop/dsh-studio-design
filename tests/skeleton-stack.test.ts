/**
 * 技术栈可选：同一棵页面骨架按用户选的技术栈写出来——Vue / React / 单页 HTML，样式写 Tailwind 类或样式表。
 * 以前只有 Vue + Tailwind 一种写法：项目没装 Tailwind 时页面上是一堆不生效的类，React 项目与独立 HTML 则完全用不了。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseDsl } from '../studios/design/src/designDsl.ts'
import { skeletonVue, type SkeletonElement } from '../studios/design/src/layoutSkeleton.ts'
import { STACKS, defaultStack, renderSkeleton, requestedStack, stackChoices, stackOf, styleSheet } from '../studios/design/src/skeletonStack.ts'
import { componentName, placeSkeletonAssets, writeSkeletonPage } from '../studios/design/src/skeletonAssets.ts'
import { LAYOUT_SKELETON_STYLES_PATH, LAYOUT_SKELETON_TREE_PATH, preRead, restackSkeleton, reusableManifest } from '../studios/design/src/reader.ts'
import { restoreBrief } from '../studios/design/src/brief.ts'
import { restorePrompt } from '../studios/design/src/restorePrompt.ts'
import { implementationFiles } from '../studios/design/src/rounds.ts'
import { inspectProject } from '../studios/design/src/project.ts'
import { projectConvertsRpx } from '../studios/design/src/unit.ts'
import { christmasDslText, christmasHost, christmasTarget } from './christmas-fixture.ts'

async function temporaryRoot(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-stack-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const exists = async (path: string) => { try { await stat(path); return true } catch { return false } }
const px = (value: number) => value + 'px'

/** 一张小页面：带内边距的卡片、分段样式的文字、带花括号的文字、背景图、图片、两个一模一样的按钮。 */
const page = (): SkeletonElement => ({
  tag: 'main', id: '1:1', name: '活动页', decls: [['width', '750px'], ['display', 'flex'], ['flex-direction', 'column'], ['overflow', 'hidden']], children: [
    { tag: 'div', id: '1:2', name: '卡片', decls: [['padding', '24px 32px'], ['background', 'url(/.mastergo/export/1-2/card.png) 0px 0px / 100% 100% no-repeat']], children: [
      { tag: 'p', id: '1:3', decls: [['font-size', '28px'], ['white-space', 'pre-line']], children: [
        { tag: 'span', decls: [['color', '#FF0000']], text: '累计', children: [] },
        { tag: 'span', decls: [['font-weight', '600']], text: '100 分', children: [] },
      ] },
      { tag: 'span', id: '1:4', decls: [['font-size', '24px']], text: '满 {n} 元 <立减>', children: [] },
      { tag: 'img', id: '1:5', decls: [['width', '120px'], ['height', '120px']], attrs: { src: '/.mastergo/export/1-5/gift.png', alt: '' }, children: [] },
    ] },
    { tag: 'div', id: '1:6', name: '按钮', decls: [['height', '80px'], ['border', '2px solid #FFFFFF']], children: [] },
    { tag: 'div', id: '1:7', name: '按钮', decls: [['height', '80px'], ['border', '2px solid #FFFFFF']], children: [] },
  ],
})

test('技术栈的识别：只认「框架 + 样式」连着写或「技术栈…」一句；默认值看项目依赖', () => {
  assert.equal(requestedStack('用 React + Tailwind 实现这张页面'), 'react-tailwind')
  assert.equal(requestedStack('技术栈用 Vue，样式写 scoped CSS'), 'vue-css')
  assert.equal(requestedStack('技术栈：Next.js + CSS Modules'), 'react-css')
  assert.equal(requestedStack('做成单页 HTML + CSS'), 'html-css')
  assert.equal(requestedStack('HTML＋Tailwind'), 'html-tailwind')
  // 单独出现的词不算：需求里到处都是
  assert.equal(requestedStack('实现主会场，按钮用 Vue 的写法，注意 CSS 变量'), undefined)
  assert.equal(requestedStack('实现主会场 https://mastergo.com/file/1?layer_id=1%3A2'), undefined)

  assert.equal(defaultStack({ framework: 'Nuxt', dependencies: { nuxt: '4', '@nuxtjs/tailwindcss': '6' } }), 'vue-tailwind')
  assert.equal(defaultStack({ framework: 'Vue', dependencies: { vue: '3' } }), 'vue-css')
  assert.equal(defaultStack({ framework: 'React', dependencies: { react: '19', '@tailwindcss/vite': '4' } }), 'react-tailwind')
  assert.equal(defaultStack({ framework: 'Next.js', dependencies: { next: '15', react: '19' } }), 'react-css')
  // 认不出框架的项目仍按 Vue：要独立的 HTML 由用户点名
  assert.equal(defaultStack({ framework: '未知', dependencies: {} }), 'vue-css')
  // UnoCSS 不当成 Tailwind：没开对应预设时任意属性的写法不通
  assert.equal(defaultStack({ framework: 'Vue', dependencies: { vue: '3', unocss: '0.6' } }), 'vue-css')
  // 可以换成的：项目自己的框架两种样式写法，加上单页 HTML
  assert.deepEqual(stackChoices({ framework: 'Vue', dependencies: { vue: '3' } }).map(stack => stack.id), ['vue-tailwind', 'vue-css', 'html-tailwind', 'html-css'])
  assert.deepEqual(stackChoices({ framework: 'React', dependencies: { react: '19' } }).map(stack => stack.id), ['react-tailwind', 'react-css', 'html-tailwind', 'html-css'])
  assert.equal(stackOf('svelte'), undefined)
})

test('Vue + Tailwind 与原来一字不差；Vue + CSS 把样式整理成 <style scoped>', () => {
  assert.equal(renderSkeleton(page(), stackOf('vue-tailwind')!, px).main, skeletonVue(page(), px))
  const vue = renderSkeleton(page(), stackOf('vue-css')!, px).main
  assert.match(vue, /<template>\n {2}<!-- 活动页 -->\n {2}<main class="page" data-design="1:1">/)
  // 模板里没有 Tailwind 类，也没有行内样式
  assert.doesNotMatch(vue, /class="[^"]*\[|style="/)
  assert.match(vue, /<style scoped>\n\.page \{\n {2}width: 750px;\n {2}display: flex;\n {2}flex-direction: column;\n {2}overflow: hidden;\n\}/)
  // 规则自己带上需要的重置：拆到别的组件里之后，页面级的重置够不着它们
  assert.match(vue, /\.box1 \{\n {2}box-sizing: border-box;\n {2}padding: 24px 32px;\n {2}background: url\(\/\.mastergo\/export\/1-2\/card\.png\) 0 0 \/ 100% 100% no-repeat;\n\}/)
  assert.match(vue, /\.text1 \{\n {2}margin: 0;\n {2}font-size: 28px;\n {2}white-space: pre-line;\n\}/)
  assert.match(vue, /\.pic1 \{\n {2}display: block;\n {2}width: 120px;\n {2}height: 120px;\n\}/)
  // 带边框的盒子同样要 border-box；两个一模一样的按钮共用一条规则
  assert.match(vue, /\.box2 \{\n {2}box-sizing: border-box;\n {2}height: 80px;\n {2}border: 2px solid #FFFFFF;\n\}/)
  assert.equal(vue.match(/class="box2"/g)?.length, 2)
  assert.doesNotMatch(vue, /\.box3/)
  // 单位：样式表里的数值按任务单位写，0 不带单位
  const sheet = styleSheet(page(), value => value * 2 + 'rpx', true)
  assert.deepEqual(sheet.rules.find(rule => rule.name === 'box1')!.lines, ['box-sizing: border-box;', 'padding: 48rpx 64rpx;', 'background: url(/.mastergo/export/1-2/card.png) 0 0 / 100% 100% no-repeat;'])
})

test('React：根元素前不放 JSX 注释，文字里的花括号与尖括号写成字符串，CSS Modules 另出一份样式表', () => {
  const tailwind = renderSkeleton(page(), stackOf('react-tailwind')!, px)
  assert.equal(tailwind.styles, undefined)
  assert.match(tailwind.main, /^\/\/ 页面骨架：/)
  assert.match(tailwind.main, /export default function DesignPage\(\) \{\n {2}return \(\n {4}<main className="[^"]*w-\[750px\][^"]*" data-design="1:1">\n {6}\{\/\* 卡片 \*\/\}\n/)
  assert.match(tailwind.main, /<span className="[^"]+" data-design="1:4">\{"满 \{n\} 元 <立减>"\}<\/span>/)
  assert.match(tailwind.main, /<img className="[^"]+" src="\/\.mastergo\/export\/1-5\/gift\.png" alt="" data-design="1:5" \/>/)
  assert.match(tailwind.main, /<div className="[^"]+" data-design="1:6" \/>/)
  assert.doesNotMatch(tailwind.main, / class="/)
  const modules = renderSkeleton(page(), stackOf('react-css')!, px)
  assert.match(modules.main, /import styles from '\.\/layout-skeleton\.module\.css'\n\nexport default function DesignPage\(\) \{\n {2}return \(\n {4}<main className=\{styles\.page\} data-design="1:1">/)
  assert.match(modules.main, /<img className=\{styles\.pic1\} src=/)
  assert.match(modules.styles!, /^\.page \{\n {2}width: 750px;/)
  assert.match(modules.styles!, /\.pic1 \{\n {2}display: block;/)
})

test('单页 HTML：分段文字之间不留空白，移动端稿的视口等于设计稿宽度，用 Tailwind 时不另写重置', () => {
  const css = renderSkeleton(page(), stackOf('html-css')!, px, { title: '活动页', width: 750 }).main
  assert.match(css, /^<!DOCTYPE html>\n<!--\n {2}页面骨架：/)
  assert.match(css, /<meta name="viewport" content="width=750, user-scalable=no">\n {2}<title>活动页<\/title>/)
  // 原样交给浏览器的 HTML 不会像 Vue 模板那样去掉标签之间的空白：分段文字写在一行里
  assert.match(css, /<p class="text1" data-design="1:3"><span class="text2">累计<\/span><span class="text3">100 分<\/span><\/p>/)
  assert.match(css, /<span class="text4" data-design="1:4">满 \{n\} 元 &lt;立减&gt;<\/span>/)
  // 整页有重置，规则里不用再带
  assert.match(css, /\*, \*::before, \*::after \{ box-sizing: border-box; \}/)
  assert.match(css, /\.box1 \{\n {6}padding: 24px 32px;/)
  assert.doesNotMatch(css, /cdn\.jsdelivr/)
  const tailwind = renderSkeleton(page(), stackOf('html-tailwind')!, px, { title: '首页', width: 1920 }).main
  assert.match(tailwind, /<meta name="viewport" content="width=device-width, initial-scale=1">/)
  assert.match(tailwind, /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@tailwindcss\/browser@4"><\/script>/)
  // 写在层外面的 p { margin: 0 } 会压过文字上的 mt-[…]：用 Tailwind 时靠它自带的重置
  assert.doesNotMatch(tailwind, /<style>/)
  assert.match(tailwind, /<main class="[^"]*w-\[750px\][^"]*" data-design="1:1">/)
})

test('预读按技术栈写骨架；换技术栈时从元素树重写，不重读设计稿；切图地址在样式表里也改', async t => {
  const root = await temporaryRoot(t)
  const canvas = { calls: [] as { name: string; args: Record<string, unknown> }[] }
  const result = await preRead(christmasHost(root, canvas).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, stack: 'react-css', unit: { unit: 'px' } })
  assert.ok(result.ok)
  const plan = result.manifest.layoutPlan!
  assert.equal(plan.stack, 'react-css'); assert.equal(plan.skeleton, 'docs/design/layout-skeleton.tsx'); assert.equal(plan.skeletonStyles, LAYOUT_SKELETON_STYLES_PATH); assert.equal(plan.skeletonTree, LAYOUT_SKELETON_TREE_PATH)
  assert.equal(await exists(join(root, 'docs/design/layout-skeleton.vue')), false)
  const tsx = await readFile(join(root, plan.skeleton!), 'utf8')
  assert.match(tsx, /import styles from '\.\/layout-skeleton\.module\.css'/)
  assert.match(tsx, /<main className=\{styles\.page\} data-design="33:7714">/)
  assert.match(await readFile(join(root, LAYOUT_SKELETON_STYLES_PATH), 'utf8'), /^\.page \{/)
  const calls = canvas.calls.length
  // 同一个需求再来：清单能复用（技术栈不在复用条件里，由调用方决定重写骨架）
  const again = await reusableManifest(root, '33:7714', '实现主会场', christmasTarget)
  assert.ok(again)
  // 换成 Vue + CSS：只重写骨架，不碰画布
  const vue = await restackSkeleton(root, again, 'vue-css')
  assert.ok(vue)
  assert.equal(vue.layoutPlan!.stack, 'vue-css'); assert.equal(vue.layoutPlan!.skeleton, 'docs/design/layout-skeleton.vue'); assert.equal(vue.layoutPlan!.skeletonStyles, undefined)
  assert.equal(canvas.calls.length, calls)
  assert.equal(await exists(join(root, 'docs/design/layout-skeleton.tsx')), false); assert.equal(await exists(join(root, LAYOUT_SKELETON_STYLES_PATH)), false)
  assert.match(await readFile(join(root, 'docs/design/layout-skeleton.vue'), 'utf8'), /<main class="page" data-design="33:7714">[\s\S]+<style scoped>\n\.page \{/)
  // 清单已经落盘：骨架路径与技术栈跟着改了，census 这些不动
  const saved = JSON.parse(await readFile(join(root, 'docs/design/mastergo-manifest.json'), 'utf8'))
  assert.equal(saved.layoutPlan.stack, 'vue-css'); assert.deepEqual(saved.layoutPlan.skeletonCensus, plan.skeletonCensus)
  // 单页 HTML 只能用 px：这份清单是 px，可以换
  const html = await restackSkeleton(root, vue, 'html-tailwind')
  assert.ok(html)
  const document = await readFile(join(root, 'docs/design/layout-skeleton.html'), 'utf8')
  assert.match(document, /<meta name="viewport" content="width=750, user-scalable=no">/)
  // 清单是 rpx 时换不了单页 HTML：交给重新预读；没有元素树的旧清单同样
  assert.equal(await restackSkeleton(root, { ...html, layoutPlan: { ...html.layoutPlan!, unit: { unit: 'rpx', factor: 1 } } }, 'html-css'), undefined)
  const { skeletonTree, ...legacy } = html.layoutPlan!
  assert.equal(await restackSkeleton(root, { ...html, layoutPlan: legacy }, 'vue-tailwind'), undefined)

  // 切图放进项目：React + CSS Modules 的背景图地址写在样式表里，两个文件一起改
  const react = await restackSkeleton(root, html, 'react-css')
  assert.ok(react)
  const before = await readFile(join(root, LAYOUT_SKELETON_STYLES_PATH), 'utf8') + await readFile(join(root, 'docs/design/layout-skeleton.tsx'), 'utf8')
  const referenced = [...new Set(before.match(/\/\.mastergo\/export\/[^"')\s]+/g) ?? [])]
  assert.ok(referenced.length > 0)
  const placed = await placeSkeletonAssets(root, 'web', '33:7714', react.layoutPlan!.skeleton!, react.layoutPlan!.skeletonStyles)
  assert.ok(placed)
  assert.equal(placed.files + placed.missing.length, referenced.length)
  const after = await readFile(join(root, LAYOUT_SKELETON_STYLES_PATH), 'utf8') + await readFile(join(root, 'docs/design/layout-skeleton.tsx'), 'utf8')
  assert.equal((after.match(/\/\.mastergo\/export\/[^"')\s]+/g) ?? []).filter(url => !placed.missing.includes(url.slice(1))).length, 0)
  if (placed.files) assert.match(after, /\/design\/33-7714\//)
})

test('页面按技术栈写出：React 组件名取自文件名、样式表同名放在旁边；单页 HTML 的图片地址相对页面文件', async t => {
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design'), { recursive: true })
  const react = renderSkeleton(page(), stackOf('react-css')!, px)
  await writeFile(join(root, 'docs/design/layout-skeleton.tsx'), react.main.split('/.mastergo/export').join('/design/1-1'))
  await writeFile(join(root, 'docs/design/layout-skeleton.module.css'), react.styles!.split('/.mastergo/export').join('/design/1-1'))
  const options = { stack: stackOf('react-css')!, styles: 'docs/design/layout-skeleton.module.css' }
  // 扩展名跟技术栈走
  assert.equal((await writeSkeletonPage(root, 'docs/design/layout-skeleton.tsx', 'src/pages/activity.vue', '活动页', '1:1', options)).reason, 'invalid')
  const written = await writeSkeletonPage(root, 'docs/design/layout-skeleton.tsx', 'src/pages/christmas-activity.tsx', '活动页', '1:1', options)
  assert.deepEqual(written, { path: 'src/pages/christmas-activity.tsx', written: true, styles: 'src/pages/christmas-activity.module.css' })
  const component = await readFile(join(root, written.path), 'utf8')
  assert.match(component, /^\/\/ 活动页：设计工作室按设计稿（节点 1:1）生成的页面结构[^\n]+\n\/\/ 在这份文件上拆组件、接数据、补交互[^\n]+\n\/\/ 样式在同名的 \.module\.css 里[^\n]+\nimport styles from '\.\/christmas-activity\.module\.css'\n\nexport default function ChristmasActivity\(\) \{/)
  assert.doesNotMatch(component, /页面骨架：|DesignPage|layout-skeleton/)
  assert.match(await readFile(join(root, written.styles!), 'utf8'), /^\/\* 活动页：[^\n]+ \*\/\n\n\.page \{/)
  // 样式表已经在了：不覆盖，页面也不写
  assert.deepEqual(await writeSkeletonPage(root, 'docs/design/layout-skeleton.tsx', 'src/pages/christmas-activity.jsx', '活动页', '1:1', options), { path: 'src/pages/christmas-activity.module.css', written: false, reason: 'exists' })
  assert.equal(await exists(join(root, 'src/pages/christmas-activity.jsx')), false)
  // 约定文件名（index / page）取所在目录名；凑不出标识符时沿用骨架里的名字
  assert.equal(componentName('app/activity/page.tsx'), 'Activity')
  assert.equal(componentName('src/pages/lucky-draw/index.tsx'), 'LuckyDraw')
  assert.equal(componentName('src/pages/index.tsx'), 'DesignPage')
  assert.equal(componentName('app/(shop)/[id]/page.tsx'), 'DesignPage')

  // 单页 HTML：放在 public 里时图片地址是 design/…，放在项目根时是 public/design/…——不起服务直接打开也能看到图
  await writeFile(join(root, 'docs/design/layout-skeleton.html'), renderSkeleton(page(), stackOf('html-css')!, px, { title: '活动页', width: 750 }).main.split('/.mastergo/export').join('/design/1-1'))
  const html = { stack: stackOf('html-css')!, assets: { dir: 'public/design/1-1', base: '/design/1-1' } }
  assert.deepEqual(await writeSkeletonPage(root, 'docs/design/layout-skeleton.html', 'public/activity.html', '活动页', '1:1', html), { path: 'public/activity.html', written: true })
  const inPublic = await readFile(join(root, 'public/activity.html'), 'utf8')
  assert.match(inPublic, /^<!DOCTYPE html>\n<!--\n {2}活动页：设计工作室按设计稿（节点 1:1）生成的页面结构[^\n]+\n {2}在这份文件上补交互[^\n]+\n-->\n<html lang="zh-CN">/)
  assert.match(inPublic, /src="design\/1-1\/1-5\/gift\.png"/); assert.match(inPublic, /url\(design\/1-1\/1-2\/card\.png\)/)
  assert.doesNotMatch(inPublic, /页面骨架：|"\/design\//)
  await writeSkeletonPage(root, 'docs/design/layout-skeleton.html', 'activity.html', '活动页', '1:1', html)
  assert.match(await readFile(join(root, 'activity.html'), 'utf8'), /src="public\/design\/1-1\/1-5\/gift\.png"/)
  assert.equal((await writeSkeletonPage(root, 'docs/design/layout-skeleton.html', 'src/activity.tsx', '活动页', '1:1', html)).reason, 'invalid')

  // 比对找实现文件：.tsx 与 .html 都认，项目根和 public 里的单页也找得到
  assert.deepEqual((await implementationFiles(root, ['1:1'])).sort(), ['activity.html', 'public/activity.html', 'src/pages/christmas-activity.tsx'])
})

test('还原方案与还原说明跟着技术栈走；项目识别认得 React', async t => {
  const root = await temporaryRoot(t)
  const result = await preRead(christmasHost(root).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, stack: 'react-tailwind' })
  assert.ok(result.ok)
  const manifest = result.manifest, react = { framework: 'React', dependencies: { react: '19', tailwindcss: '4' } }
  const brief = restoreBrief({ manifest, project: react, unit: { unit: 'px', proposed: true, designWidth: 750 }, plain: true, stack: stackOf('react-tailwind')!, stackChoices: stackChoices(react) })
  assert.match(brief.markdown, /- 技术栈：React \+ Tailwind——可以改成 React \+ CSS Modules、HTML \+ Tailwind、HTML \+ CSS（回复里说一声，如「技术栈用 React \+ CSS Modules」）/)
  assert.match(brief.markdown, /- 框架：React 函数组件（TSX）/)
  assert.match(brief.markdown, /- 样式：样式写 Tailwind 类（任意值里直接写本次的单位）/)
  assert.match(brief.markdown, /页面骨架 `docs\/design\/layout-skeleton\.tsx`/)
  assert.equal(brief.conventions.stack?.id, 'react-tailwind')
  const prompt = restorePrompt({ request: '实现主会场', rootId: '33:7714', brief, unit: { unit: 'px' }, imageInput: 'unknown', hasSkeleton: true, page: { path: 'src/pages/Activity.tsx', written: true } })
  assert.match(prompt, /把对应的那段 JSX 原样搬进组件，className 与 data-design 不动）；重复的结构改成数组 map 渲染（每一项带 key/)
  assert.doesNotMatch(prompt, /v-for|pages\.json/)
  // 页面没写出来时：说清楚要什么扩展名、骨架是哪种写法
  const fallback = restorePrompt({ request: '实现主会场', rootId: '33:7714', brief, unit: { unit: 'px' }, imageInput: 'unknown', hasSkeleton: true, page: { path: 'src/pages/Activity.vue', written: false, reason: 'invalid' } })
  assert.match(fallback, /不在项目里或不是 \.tsx 文件/); assert.match(fallback, /工作室照布局方案生成的 React \+ Tailwind 写法/)

  // 单页 HTML：不拆组件，单位固定 px，移动端稿靠视口宽度缩放
  const html = restoreBrief({ manifest, project: { framework: 'Vue', dependencies: { vue: '3' } }, unit: { unit: 'px', proposed: true, designWidth: 750 }, plain: true, stack: stackOf('html-css')!, stackChoices: STACKS })
  assert.match(html.markdown, /- 框架：单页 HTML（一份独立的 \.html 文件，不依赖框架与构建）\n- 组件：一份 HTML 文件，不拆组件\n- 样式：样式写在页面的 <style> 里/)
  assert.match(html.markdown, /- 单位：px（单页 HTML 不经过构建，按稿面像素原样写；视口宽度定成设计稿的 750px，手机上整页等比缩放）\n/)
  assert.doesNotMatch(html.markdown, /这是按设计稿宽度给的建议/)
  const htmlPrompt = restorePrompt({ request: '实现主会场', rootId: '33:7714', brief: html, unit: { unit: 'px' }, imageInput: 'unknown', hasSkeleton: true, page: { path: 'public/activity.html', written: true } })
  assert.match(htmlPrompt, /这是一份独立的 HTML 页面，不拆组件/); assert.match(htmlPrompt, /viewport 那一行（width 等于设计稿宽度）保留/)
  assert.match(htmlPrompt, /这次样式写在样式表里/); assert.doesNotMatch(htmlPrompt, /给 body 加上 margin: 0/)
  // Vue + CSS：提醒规则跟着组件走、body 的外边距
  const vue = restoreBrief({ manifest, project: { framework: 'Vue', dependencies: { vue: '3' } }, unit: { unit: 'rpx', proposed: true, designWidth: 750 }, plain: true, stack: stackOf('vue-css')!, stackChoices: stackChoices({ framework: 'Vue', dependencies: { vue: '3' } }) })
  assert.match(vue.markdown, /- 技术栈：Vue \+ CSS——可以改成 Vue \+ Tailwind、HTML \+ Tailwind、HTML \+ CSS/)
  assert.match(vue.markdown, /- 样式：样式写在 <style scoped> 里/); assert.match(vue.markdown, /- 类名：骨架里的类名是按元素种类起的/)
  const vuePrompt = restorePrompt({ request: '实现主会场', rootId: '33:7714', brief: vue, unit: { unit: 'rpx' }, imageInput: 'unknown', hasSkeleton: true, page: { path: 'src/pages/activity.vue', written: true } })
  assert.match(vuePrompt, /用到的样式规则一起搬进组件的 <style scoped>/); assert.match(vuePrompt, /给 body 加上 margin: 0/)
  // 不给技术栈（用组件库还原、没点名时）：还原方案与原来一样，没有技术栈这一行
  const legacy = restoreBrief({ manifest, project: { framework: 'Vue', dependencies: { vue: '3', tailwindcss: '4' } }, unit: { unit: 'rpx', proposed: true }, plain: false })
  assert.doesNotMatch(legacy.markdown, /技术栈/); assert.match(legacy.markdown, /- 框架：Vue 单文件组件（<script setup lang="ts">）/)

  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'shop', dependencies: { next: '15.0.0', react: '19.0.0' } }))
  await mkdir(join(root, 'src/components'), { recursive: true })
  await writeFile(join(root, 'src/components/Card.tsx'), 'export default function Card() { return null }')
  const project = await inspectProject(root)
  assert.equal(project.framework, 'Next.js'); assert.deepEqual(project.components, ['src/components/Card.tsx'])
  assert.equal(defaultStack(project), 'react-css')
})

test('uni-app + CSS：标签是 view / text / image，样式写 <style scoped>；uni-app 项目默认用它，rpx 不用另配', async t => {
  // 认法：需求里「uniapp / css」「uni-app + CSS」；uni-app 配 Tailwind 没有单独的写法，按 Vue + Tailwind
  assert.equal(requestedStack('这张页面用 uniapp / css 实现'), 'uniapp-css')
  assert.equal(requestedStack('技术栈：uni-app + CSS'), 'uniapp-css')
  assert.equal(requestedStack('UniApp＋scoped'), 'uniapp-css')
  assert.equal(requestedStack('uniapp + tailwind'), 'vue-tailwind')
  assert.equal(requestedStack('vue / css'), 'vue-css')
  // 斜杠只在两个词之间才算：网址和路径里的不算
  assert.equal(requestedStack('参考 https://example.com/docs/html/css/layout 的写法'), undefined)
  assert.equal(requestedStack('文件放在 src/vue/css 目录'), undefined)
  const uni = { framework: 'Vue', dependencies: { vue: '3', '@dcloudio/uni-app': '3' } }
  assert.equal(defaultStack(uni), 'uniapp-css')
  assert.equal(defaultStack({ framework: 'Vue', dependencies: { ...uni.dependencies, tailwindcss: '3' } }), 'vue-tailwind')
  assert.deepEqual(stackChoices(uni).map(stack => stack.id), ['vue-tailwind', 'vue-css', 'uniapp-css', 'html-tailwind', 'html-css'])
  assert.deepEqual(stackChoices({ framework: 'Vue', dependencies: { vue: '3' } }).map(stack => stack.id), ['vue-tailwind', 'vue-css', 'html-tailwind', 'html-css'])
  assert.equal(projectConvertsRpx({}, uni.dependencies), true); assert.equal(projectConvertsRpx({}, { vue: '3' }), false)

  const rpx = (value: number) => value + 'rpx'
  const source = renderSkeleton(page(), stackOf('uniapp-css')!, rpx).main
  assert.match(source, /^<!--\n {2}页面骨架：[\s\S]+?这是 uni-app 的写法：容器是 view、文字是 text、图片是 image/)
  assert.match(source, /<template>\n {2}<!-- 活动页 -->\n {2}<view class="page" data-design="1:1">\n {4}<!-- 卡片 -->\n {4}<view class="box1" data-design="1:2">/)
  // 成段的文字是 view，分段样式各段是 text，写在一行里不留空白；行内文字是 text
  assert.match(source, /<view class="text1" data-design="1:3"><text class="text2">累计<\/text><text class="text3">100 分<\/text><\/view>/)
  assert.match(source, /<text class="text4" data-design="1:4">满 \{n\} 元 &lt;立减&gt;<\/text>/)
  // 图片：image 组件，不带 alt；宽高都在规则里，用默认的拉伸填满
  assert.match(source, /<image class="pic1" src="\/\.mastergo\/export\/1-5\/gift\.png" data-design="1:5" \/>/)
  const template = source.slice(source.indexOf('<template>'), source.indexOf('</template>'))
  assert.doesNotMatch(template, /<\/?(?:div|span|p|img|main)[\s>]|alt=|mode=/)
  // 样式：单位照任务写；自带 box-sizing；view 没有默认外边距，不写 margin: 0；不用 * 和 body 选择器
  const sheet = source.slice(source.indexOf('<style scoped>'))
  assert.match(sheet, /<style scoped>\n\.page \{\n {2}width: 750rpx;/)
  assert.match(sheet, /\.box1 \{\n {2}box-sizing: border-box;\n {2}padding: 24rpx 32rpx;/)
  assert.match(sheet, /\.text1 \{\n {2}font-size: 28rpx;\n {2}white-space: pre-line;\n\}/)
  assert.match(sheet, /\.pic1 \{\n {2}display: block;\n {2}width: 120rpx;\n {2}height: 120rpx;\n\}/)
  assert.doesNotMatch(sheet, /margin: 0|\*|body/)
  // 只写了一边的图：image 没写宽高时是 320×240，交给 widthFix / heightFix
  const lopsided: SkeletonElement = { tag: 'main', decls: [], children: [
    { tag: 'img', decls: [['width', '200px']], attrs: { src: '/a.png', alt: '' }, children: [] },
    { tag: 'img', decls: [['height', '80px']], attrs: { src: '/b.png', alt: '' }, children: [] },
  ] }
  const modes = renderSkeleton(lopsided, stackOf('uniapp-css')!, rpx).main
  assert.match(modes, /<image class="pic1" src="\/a\.png" mode="widthFix" \/>/); assert.match(modes, /<image class="pic2" src="\/b\.png" mode="heightFix" \/>/)

  // 切图放进项目：image 的地址是 /static/…，样式表里的背景图写成 @/static/…（uni-app 才会把它转成 base64）；不小于 40KB 的背景图点名
  const root = await temporaryRoot(t)
  await mkdir(join(root, 'docs/design'), { recursive: true }); await mkdir(join(root, '.mastergo/export/1-2'), { recursive: true }); await mkdir(join(root, '.mastergo/export/1-5'), { recursive: true })
  await writeFile(join(root, '.mastergo/export/1-2/card.png'), Buffer.alloc(41 * 1024)); await writeFile(join(root, '.mastergo/export/1-5/gift.png'), Buffer.alloc(64 * 1024))
  await writeFile(join(root, 'docs/design/layout-skeleton.vue'), source)
  const placed = await placeSkeletonAssets(root, 'uniapp', '1:1', 'docs/design/layout-skeleton.vue', undefined, true)
  assert.deepEqual(placed, { dir: 'static/design/1-1', base: '/static/design/1-1', files: 2, missing: [], heavyBackgrounds: ['static/design/1-1/1-2/card.png'] })
  const moved = await readFile(join(root, 'docs/design/layout-skeleton.vue'), 'utf8')
  assert.match(moved, /<image class="pic1" src="\/static\/design\/1-1\/1-5\/gift\.png"/); assert.match(moved, /background: url\(@\/static\/design\/1-1\/1-2\/card\.png\) 0 0 \/ 100% 100% no-repeat;/)
  // 再调一次：地址已经改过，结果一样
  assert.deepEqual(await placeSkeletonAssets(root, 'uniapp', '1:1', 'docs/design/layout-skeleton.vue', undefined, true), placed)
  // 其他写法不加 @，也不点名
  await writeFile(join(root, 'docs/design/layout-skeleton.vue'), renderSkeleton(page(), stackOf('vue-css')!, rpx).main)
  const web = await placeSkeletonAssets(root, 'uniapp', '1:1', 'docs/design/layout-skeleton.vue')
  assert.equal(web?.heavyBackgrounds, undefined); assert.match(await readFile(join(root, 'docs/design/layout-skeleton.vue'), 'utf8'), /url\(\/static\/design\/1-1\/1-2\/card\.png\)/)

  // 页面写出：和 Vue 一样是 .vue，带 <script setup>；骨架的说明换成页面的说明
  await writeFile(join(root, 'docs/design/layout-skeleton.vue'), moved)
  const written = await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', 'pages/activity/index.vue', '活动页', '1:1', { stack: stackOf('uniapp-css')! })
  assert.deepEqual(written, { path: 'pages/activity/index.vue', written: true })
  const file = await readFile(join(root, 'pages/activity/index.vue'), 'utf8')
  assert.match(file, /<script setup lang="ts">/); assert.match(file, /<template>\n {2}<!-- 活动页 -->\n {2}<view class="page" data-design="1:1">/); assert.match(file, /<style scoped>\n\.page \{/)
  assert.doesNotMatch(file, /页面骨架：/)
  assert.equal((await writeSkeletonPage(root, 'docs/design/layout-skeleton.vue', 'pages/activity/index.tsx', '活动页', '1:1', { stack: stackOf('uniapp-css')! })).reason, 'invalid')
  assert.deepEqual(await implementationFiles(root, ['1:1']), ['pages/activity/index.vue'])

  // 还原方案与还原说明：写法、可换的技术栈、小程序背景图的限制
  const result = await preRead(christmasHost(root).host, { root, target: christmasTarget, dsl: async () => parseDsl(christmasDslText)!, stack: 'uniapp-css', unit: { unit: 'rpx' } })
  assert.ok(result.ok)
  assert.equal(result.manifest.layoutPlan!.stack, 'uniapp-css'); assert.equal(result.manifest.layoutPlan!.skeleton, 'docs/design/layout-skeleton.vue')
  assert.match(await readFile(join(root, 'docs/design/layout-skeleton.vue'), 'utf8'), /<view class="page" data-design="33:7714">/)
  const brief = restoreBrief({ manifest: result.manifest, project: uni, unit: { unit: 'rpx', proposed: true, designWidth: 750 }, plain: true, stack: stackOf('uniapp-css')!, stackChoices: stackChoices(uni) })
  assert.match(brief.markdown, /- 技术栈：uni-app \+ CSS——可以改成 Vue \+ Tailwind、Vue \+ CSS、HTML \+ Tailwind、HTML \+ CSS/)
  assert.match(brief.markdown, /- 框架：uni-app 单文件组件（<script setup lang="ts">；容器用 view、文字用 text、图片用 image）/)
  assert.match(brief.markdown, /- 样式：样式写在 <style scoped> 里/); assert.match(brief.markdown, /- 小程序：样式表里的本地背景图只有 40KB 以内的会被 uni-app 转成 base64/)
  const prompt = restorePrompt({ request: '实现主会场', rootId: '33:7714', brief, unit: { unit: 'rpx', projectReady: true }, imageInput: 'unknown', hasSkeleton: true, page: { path: 'pages/activity/index.vue', written: true }, placed: placed! })
  assert.match(prompt, /标签保持 view \/ text \/ image，不要换回 div \/ span \/ img。页面在 pages\.json 里登记。/)
  assert.match(prompt, /image 组件没写宽高时是 320×240/)
  assert.match(prompt, /有 1 张当背景用的图不小于 40KB（static\/design\/1-1\/1-2\/card\.png）/)
  assert.doesNotMatch(prompt, /给 body 加上 margin: 0|button \/ a/)

  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'mall', dependencies: { vue: '3.4.0', '@dcloudio/uni-app': '3.0.0' } }))
  const project = await inspectProject(root)
  assert.equal(project.platform, 'uniapp'); assert.equal(defaultStack(project), 'uniapp-css')
  assert.match(project.warnings.join('\n'), /uni-app 项目：不使用 Reborn 组件库，默认按「uni-app \+ CSS」还原/)
})
