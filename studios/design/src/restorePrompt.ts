/**
 * 还原阶段的说明：用户确认过还原方案之后，交给模型的只有这一页。
 * 以前开工时一次返回三万多 token 的规则（二十五段）加一份近两万 token 的摘要，同一张设计稿还有规格表、设计树、
 * 导出 HTML、布局方案、骨架五种表述——模型消化不了，挑到哪份就照哪份写。这里只留这一步要用的：
 * 一个起点（页面骨架）、一份切图清单、确认过的写法与单位，以及比对的循环。
 */
import type { RestoreBrief } from './brief.ts'
import type { SkeletonCheck } from './skeletonCheck.ts'
import { JOURNAL_PATH } from './journal.ts'

export interface RestorePromptInput {
  request: string
  rootId: string
  brief: RestoreBrief
  /** 骨架用的单位与用户确认的单位是否一致；不一致时骨架里的数值要换算。 */
  unit: { unit: string; designWidth?: number; factor?: number; projectReady?: boolean }
  /** 用户确认时提的调整，原话。 */
  adjustments?: string
  /** 稿面有交互规范文件时的路径。 */
  interactions?: string
  /** 模型能不能看图：能的话比对后看并排对照图。 */
  imageInput: 'supported' | 'unsupported' | 'unknown'
  /** 没有页面骨架（没读到整份设计数据）时为假：退回按规格表实现。 */
  hasSkeleton: boolean
  /** 工作室已经把切图放进项目、骨架里的图片地址已经改好时给出位置。 */
  placed?: { dir: string; base: string; files: number; missing: string[]; heavyBackgrounds?: string[] }
  /** 工作室把页面骨架直接写成了页面文件（written），或因为文件已存在等原因没写（reason）。 */
  page?: { path: string; written: boolean; reason?: 'exists' | 'invalid' | 'no-skeleton'; styles?: string; replaced?: string }
  /** 整页重做时移进备份目录的旧文件（旧页面与上次拆出去的组件）；shared 是带着这张稿的节点标记、但别处还在用而没动的文件。 */
  retired?: { backup: string; files: string[]; shared?: string[] }
  /** 预读把几组垫底的装饰图层各合成了一张图：骨架里它们是容器背景或一张「装饰合成图」。 */
  backdrops?: number
  /** 骨架自检的结论：换成整图的、仍然对不上的各有哪些。 */
  selfCheck?: SkeletonCheck
}

export function restorePrompt(input: RestorePromptInput): string {
  const { brief } = input, skeleton = brief.layout.skeleton, stack = brief.conventions.stack
  const kind = stack?.framework ?? 'vue', sheet = stack?.styles === 'css'
  // 页面写好之后要做的事：各框架的说法不同，单页 HTML 不拆组件。
  const followUp = kind === 'html'
    ? '这是一份独立的 HTML 页面，不拆组件：在这份文件上把可点击的元素换成 button / a，交互用页面里的 <script> 补上；重复的结构保持原样（每一项仍带各自的 data-design）。'
    : kind === 'react'
      ? '按「' + brief.conventions.components + '」拆组件（把对应的那段 JSX 原样搬进组件，className 与 data-design 不动' + (sheet ? '，用到的样式规则一起搬进组件自己的 .module.css' : '') + '）；重复的结构改成数组 map 渲染（每一项带 key，仍带各自的 data-design）；可点击的元素换成 button / a 并补交互。路由登记照项目的做法补上。'
      : '按「' + brief.conventions.components + '」拆组件（把对应的那段模板原样搬进组件，class 与 data-design 不动' + (sheet ? '，用到的样式规则一起搬进组件的 <style scoped>' : '') + '）；重复的结构改成 v-for 接数据（每一项仍带各自的 data-design）；' + (kind === 'uniapp' ? '可点击的元素用 button 组件或给 view 加 @tap，页面跳转用 navigator 或 uni.navigateTo；标签保持 view / text / image，不要换回 div / span / img。页面在 pages.json 里登记。' : '可点击的元素换成 button / a 并补交互。路由登记（如 uni-app 的 pages.json）照项目的做法补上。')
  const extension = stack?.extension ?? '.vue'
  const lines: string[] = [
    '用户已通过设计白膜，现在开始还原。只按下面这一页做，不要再去读别的设计数据。',
    '',
    '【需求】' + input.request,
    ...(input.adjustments ? ['【用户确认时的调整】' + input.adjustments + '——与下面的默认做法冲突时，以这句为准。'] : []),
    '',
    '【第四步 · 还原】',
  ]
  const source = '它是这张设计稿结构与样式的唯一来源——不要去读或转写 .mastergo/export 下的导出 HTML，也不要按 docs/design/mastergo-manifest.json 里的规格表重排结构（那份只给比对用）。'
  const filled = '排布、间距、内边距、尺寸策略、文字内容与字号颜色、底色圆角描边都已经写好，每个设计节点带 data-design'
  if (input.hasSkeleton && skeleton) lines.push(
    input.page?.written
      ? '1. 页面已经由工作室' + (input.retired ? '重新' : '') + '写好：' + input.page.path + '（照页面骨架 ' + skeleton + ' 原样生成）。' + (input.retired ? '这次是整页重做：这张稿上次还原的 ' + input.retired.files.length + ' 个文件（' + input.retired.files.slice(0, 4).join('、') + (input.retired.files.length > 4 ? ' 等' : '') + '）已经备份到 ' + input.retired.backup + '/，原处的已经移走。备份里是旧写法：不要把里面的模板、样式搬回新页面，也不要照着它恢复旧组件——只有用户要保留的业务逻辑（接口、状态、跳转）才去那里找。' + (input.retired.shared?.length ? input.retired.shared.slice(0, 4).join('、') + ' 也带着这张稿的节点标记，但别的文件还在引用，工作室没有动：新页面不要引用它们，比对点名的位置落在这些文件里时不用改。' : '') : '') + filled + '。不要重写这份文件，也不要照着它另敲一份——先原样跑第一轮比对（第五步），再在这份文件上' + (kind === 'html' ? '继续：' : '做三件事：') + followUp + (input.page.styles ? '样式表在 ' + input.page.styles + '（和页面一起写好了）。' : '') + source
      : '1. ' + (input.page?.reason === 'exists' ? input.page.path + ' 已经存在，这次保留它、在它上面修改：逐块对照页面骨架，哪一块和骨架的结构不一样，就把骨架里那一块（按 data-design 找到对应的那段）整段换进去，旧的那段整段删掉——同一个节点只留一种写法，不要新旧各留一半；骨架里是一张整图的节点，页面里就只留那张图，原来叠在里面的文字、图层全部删掉。用户改主意要整页重做时，重新调用 design_workspace 并带 overwrite=true，不要自己覆盖。' : input.page?.reason === 'invalid' ? '给的页面路径 ' + input.page.path + ' 不在项目里或不是 ' + extension + ' 文件，工作室没有写页面：用复制命令把骨架整份拷成页面文件。' : '') + '起点是页面骨架 ' + skeleton + '（工作室照布局方案生成的' + (stack ? ' ' + stack.label + ' 写法' : ' Vue 模板') + '）：' + filled + '。' + (kind === 'html' ? '把它整份拷成页面文件（用复制命令，不要照着重新敲一遍），跑通第一轮比对后再补交互。' : '把它拷成页面，按「' + brief.conventions.components + '」拆开——先用复制命令把骨架整份拷成页面文件跑通第一轮比对，再往组件里搬，不要照着重新敲一遍。') + (stack?.id === 'react-css' ? '样式表 docs/design/layout-skeleton.module.css 一起拷到页面旁边，改成与页面同名，并把页面里引入它的那一行改过来。' : '') + source,
    '2. 保持骨架的排布方式：flex / grid / 文档流的地方不要改成 absolute；骨架里没写宽度、高度的元素不要补（文字不写宽高，随内容的容器不写高度）。骨架里仍是 absolute 的，是装饰图层、贴边的悬浮件和真正叠在一起的图形，照原样保留。页面最外层元素上的 overflow-hidden（裁掉伸出画板的装饰图层，去掉它页面会横向滚动）与 font-family（稿面的字体，里面的文字靠继承）拆组件时留在最外层；元素上的 flex-1、rotate 与 mix-blend 也照原样保留。用节点整图实现的节点（骨架里一张 src 带 /whole/ 的图，或只包着这样一张图的盒子）：文字、图标、底图都已经画在图里，不要再往里叠文字或图层（切图上的字会出现两遍）；' + (kind === 'uniapp' ? '它要能点击就在外面套一个带 @tap 的 view。' : '它要能点击就把它整个包进 button / a，读屏用的文字写在 aria-label 或 alt 里。') + (input.backdrops ? '有 ' + input.backdrops + ' 处垫在内容下面的装饰图层，工作室已经各合成了一张图（写在容器的 background 里，或一张名为「装饰合成图」的 img）：照原样保留，不要拆回一层层的定位元素。' : '')
      + (sheet ? '这次样式写在样式表里：上面说的那些在骨架里是规则里的 overflow: hidden、font-family、flex: 1、transform 与 mix-blend-mode，同样保留；类名（box / text / pic 加序号）可以换成有意义的名字，规则内容不动。' + (kind === 'html' ? '' : kind === 'uniapp' ? '规则已经自带 box-sizing；image 组件没写宽高时是 320×240，骨架里每张图的宽高都在它的规则里，搬组件时别漏。' : '规则已经自带 box-sizing 与段落外边距的重置；项目里没有全局重置时，给 body 加上 margin: 0。') : '')
      + (kind === 'html' && /视口宽度/.test(brief.conventions.unit) ? '<head> 里 viewport 那一行（width 等于设计稿宽度）保留——手机上靠它整页等比缩放。' : ''),
  )
  const check = input.hasSkeleton && skeleton && input.selfCheck?.status === 'ok' ? input.selfCheck : undefined
  if (check?.fixed?.length) lines.push('   骨架自检：工作室把骨架渲染出来和整页参考图比过，有 ' + check.fixed.length + ' 处照设计数据画出来和稿面对不上（' + [...new Set(check.fixed.map(item => '「' + (item.name ?? item.nodeId) + '」'))].slice(0, 6).join('、') + '），骨架里已经换成节点整图：照骨架里的那张图用，不要拆回图层重画。')
  if (check?.flagged?.length) lines.push('   骨架自检还发现 ' + check.flagged.length + ' 处骨架画出来和稿面差得多、没能自动处理：' + check.flagged.map(item => '「' + (item.name ?? item.nodeId) + '」（' + item.nodeId + '，' + item.reason + (item.pair ? '，对照图 ' + item.pair : '') + '）').join('；') + '。对照图左边是稿面、右边是骨架。这几处不要照抄骨架：' + (input.imageInput === 'unsupported' ? '第一轮比对后重点核对它们' : '先看对照图') + '，按稿面的样子实现（常见的是蒙版裁切、混合模式、渐变叠色）；实在还原不了就用 design_review(stage=note) 记一笔，并在交付时告诉用户可以在需求里写「整图 <节点 ID>」让工作室整体出图。')
  if (!(input.hasSkeleton && skeleton)) lines.push(
    '1. 这次没有页面骨架（没读到整份设计数据）：按 docs/design/mastergo-manifest.json 各区块的规格表实现，默认用文档流与 flex / grid，只有装饰图层和真正重叠的元素才定位；文字不写宽高，随内容的容器不写高度。',
    '2. 不要把 .mastergo/export 下的导出 HTML 转写成页面。',
  )
  lines.push(
    input.placed && input.hasSkeleton
      ? '3. 切图已经由工作室放进项目：' + input.placed.files + ' 个文件在 ' + input.placed.dir + '/，骨架里图片的 src 与背景里的 url(…) 已经是能直接用的地址（' + input.placed.base + '/…）。不用再复制素材、不用改路径，也不要改文件名（比对靠文件名认图）。不从截图里裁图，不用图标库里相似的图标替代。' + (input.placed.missing.length ? '有 ' + input.placed.missing.length + ' 个文件导出目录里没有（' + input.placed.missing.slice(0, 4).join('、') + '）：这几处按切图清单「还缺的图」处理。' : '') + (brief.slices.pending.length ? '清单「还缺的图」里的 ' + brief.slices.pending.length + ' 项按用户确认的做法处理。' : '')
        + (input.placed.heavyBackgrounds?.length ? '有 ' + input.placed.heavyBackgrounds.length + ' 张当背景用的图不小于 40KB（' + input.placed.heavyBackgrounds.slice(0, 4).join('、') + (input.placed.heavyBackgrounds.length > 4 ? ' 等' : '') + '）：小程序端样式表里的本地背景图只有 40KB 以内的会被 uni-app 转成 base64，这几张在小程序里显示不出来。只发 H5 不用管；要发小程序，在报告里告诉用户这几张要放到服务器上改成网络地址（或压到 40KB 以内），不要自己换成别的图或删掉背景。' : '')
      : '3. 切图' + (brief.slices.path ? '只用 ' + brief.slices.path + ' 里列的文件' : '只用预读导出的原图') + '：复制进项目的素材目录，把' + (skeleton ? '骨架里' : '') + '图片的 src（以及背景里的 url(…)）换成复制后的路径。不从截图里裁图，不用图标库里相似的图标替代。' + (brief.slices.pending.length ? '清单「还缺的图」里的 ' + brief.slices.pending.length + ' 项按用户确认的做法处理。' : ''),
    ...(brief.slices.external ? ['   设计稿外的切图（用户指定的对应关系）：' + (input.hasSkeleton && skeleton ? '骨架已经按它写好——' : '这次没有页面骨架，照下面的对应关系手写（整个替换的写一个 img、尺寸按节点的盒子；当背景的写容器的 background，三段式的上下两段固定高度、中间一段铺在两段之间）——') + '保持这些图和写法：不要换回稿面导出的素材，不要把背景切图拆回一层层的图片；三段式背景里 calc(100% - …) 的那一段不要改成固定高度（它要随内容拉伸）。' + (brief.slices.external.failed ? '有 ' + brief.slices.external.failed + ' 条没用上（原因在下面），那几处照稿面原来的图层实现，不要自己猜对应关系。' : ''), ...brief.slices.external.lines.map(line => '   ' + line)] : []),
    '4. 写法：' + brief.conventions.framework + '；' + brief.conventions.styles + '。' + (brief.conventions.rules ? '遵守项目规则 ' + brief.conventions.rules + '。' : '') + '' + (kind === 'uniapp' ? '可点击的元素用 button 组件或带 @tap 的 view，补上交互' : '可点击的元素用 button / a，补上交互与无障碍属性') + '；data-design 原样保留，比对靠它找节点。' + (input.interactions ? '交互按 ' + input.interactions + ' 实现。' : ''),
    '5. 单位：' + brief.conventions.unit + '。' + (input.unit.unit === 'rpx' && input.unit.projectReady === false ? '这个项目还没有 rpx 的转换配置：先按返回里 unit.setup 的步骤接入，再写页面。' : '') + '所有尺寸用这个单位，不混用，不另做整页缩放（不改根字号、不用 transform: scale）。',
    '6. 文件用编辑工具直接写，不写脚本批量生成或改写源码。还原过程中遇到的报错——构建失败、命令出错、预览起不来、素材缺失——每次都调用 design_review(stage=note, note="…") 记一笔（工作室自己这几步的结果会自动记进 ' + JOURNAL_PATH + '）。',
    '',
    '【第五步 · 比对】',
    '先将 visualPlan 的结构草图、样式稿和交叉核对报告与通过的白膜核对。仅当原尺寸整页 page.exact.mismatched 为零且几何检查通过时，才能宣称像素一致。',
    '1. 页面能预览后调用 design_review(stage=compare)（预览地址用 url 传；不需要先登记计划）。写完一个区块就可以带 blocks=[区块节点ID] 先比这一块。',
    '2. 返回的 differences 按先后排好，每条失败带 where（文件:行号）：照它逐条定点修改，改完立即再比，不要停下来等用户确认。目标是尽量与设计稿 1:1——只要比上一轮有进步就继续，连续两轮没有进展就换用分区诊断。agentAction 为 repair 时自行修复并复测，禁止把修复任务交给用户。',
    '3. 修复只动清单点名的元素，不整段重写组件、不删清单没点名的元素。页面比之前最好的一轮明显变差时，工作室会把文件恢复成最好那一轮的版本（返回里的 history.restored）：这时先重新 compare，再继续。',
    '4. ' + (input.imageInput === 'supported' ? '每轮先看图再改：并排对照图（page.sideImage：左设计稿、中页面、右差异，整页缩小）看整体，page.visualTiles 列的对照图（原尺寸，左设计稿、右页面：差异最集中的几个区块和页面里不一致像素最密的几段）看细节，先处理一眼能看出来的问题。' : '你看不了图：按 page.regions 与 page-pixel 给出的区域、颜色和节点定位视觉差异。') + '会话开了识图时，工作室会在比对后自己把差异最大的几块交给看图工具（大半不对的区块，加上整页里不一致像素最密的几段），结论接在对应 page-pixel 差异的说明里（「看图验收：…」），整段的结论单列成 field 为 visual 的一条：那是视觉模型的判断，用来定位，先改和实测对得上的；不用你再调看图工具看同一处。没做时 page.visual.note 写了原因，照它说的转告用户一次。',
    '5. 流程到比对为止：最后一次 design_review(stage=compare) 的结论就是交付依据。不需要调用 plan / check / interact / verify——那是用组件库还原时的登记手续，这次还原不做，也不要因为没做就说「没通过验收」。',
    '6. 预览由工作室负责：compare 时预览没起来，工作室会自己启动；项目的 dev 脚本在宿主里起不来时，它会自己构建并用构建产物起服务，源码改过会自动重新构建。不要自己写命令起服务、杀进程或换端口，除非 compare 明确报了预览启动失败。',
    '7. 差异里标成 hint 的（字体回落造成的文字宽度差、位图分辨率不够、小面积的抗锯齿）不用改，也不用逐条解释；只处理 level 为 fail 的。field 为 visual 的是例外：那是看图验收在页面上看到的明显不同（实测清单没有单列），找到它说的那个元素对应的代码确认，属实就改。',
    '',
    '【交付】每次还原完都要给用户一张对比效果图：最后一次 design_review(stage=compare) 或 check 返回的并排对比图（page.sideImage / fidelity.sideImage，一般是 docs/design/compare/page-side.png：左设计稿、中页面、右差异）。报告的第一段写清四件事：对比图的路径、做没做比对、整页相似度是多少、还剩多少条差异及原因；并附上 ' + JOURNAL_PATH + ' 里记到的报错。没有拿到对比图不算完成：先把预览跑起来重新 compare；确实出不了就把返回的 warnings 原话告诉用户，不要用「构建通过」之类代替，也不要说 1:1。报告最后告诉用户一句：哪里还不满意，可以在设计工作室面板的「批注调整」里点「截取页面」，对着截图点选元素或框选一块、写下要怎么改，再在会话里发送「@设计工作室:按批注调整」，会按批注逐条微调。',
  )
  return lines.join('\n')
}
