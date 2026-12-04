/**
 * 还原阶段的说明：用户确认过还原方案之后，交给模型的只有这一页。
 * 以前开工时一次返回三万多 token 的规则（二十五段）加一份近两万 token 的摘要，同一张设计稿还有规格表、设计树、
 * 导出 HTML、布局方案、骨架五种表述——模型消化不了，挑到哪份就照哪份写。这里只留这一步要用的：
 * 一个起点（页面骨架）、一份切图清单、确认过的写法与单位，以及比对的循环。
 */
import type { RestoreBrief } from './brief.ts'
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
  placed?: { dir: string; base: string; files: number; missing: string[] }
  /** 工作室把页面骨架直接写成了页面文件（written），或因为文件已存在等原因没写（reason）。 */
  page?: { path: string; written: boolean; reason?: 'exists' | 'invalid' | 'no-skeleton' }
  /** 预读把几组垫底的装饰图层各合成了一张图：骨架里它们是容器背景或一张「装饰合成图」。 */
  backdrops?: number
}

export function restorePrompt(input: RestorePromptInput): string {
  const { brief } = input, skeleton = brief.layout.skeleton
  const lines: string[] = [
    '用户已经确认还原方案，现在开始还原。只按下面这一页做，不要再去读别的设计数据。',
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
      ? '1. 页面已经由工作室写好：' + input.page.path + '（照页面骨架 ' + skeleton + ' 原样生成）。' + filled + '。不要重写这份文件，也不要照着它另敲一份——先原样跑第一轮比对（第五步），再在这份文件上做三件事：按「' + brief.conventions.components + '」拆组件（把对应的那段模板原样搬进组件，class 与 data-design 不动）；重复的结构改成 v-for 接数据（每一项仍带各自的 data-design）；可点击的元素换成 button / a 并补交互。路由登记（如 uni-app 的 pages.json）照项目的做法补上。' + source
      : '1. ' + (input.page?.reason === 'exists' ? input.page.path + ' 已经存在，工作室没有覆盖它：是修改已有页面，就对照页面骨架改；要整页重做，先问用户能不能覆盖，同意后用复制命令把骨架整份拷过去。' : input.page?.reason === 'invalid' ? '给的页面路径 ' + input.page.path + ' 不在项目里或不是 .vue 文件，工作室没有写页面：用复制命令把骨架整份拷成页面文件。' : '') + '起点是页面骨架 ' + skeleton + '（工作室照布局方案生成的 Vue 模板）：' + filled + '。把它拷成页面，按「' + brief.conventions.components + '」拆开——先用复制命令把骨架整份拷成页面文件跑通第一轮比对，再往组件里搬，不要照着重新敲一遍。' + source,
    '2. 保持骨架的排布方式：flex / grid / 文档流的地方不要改成 absolute；骨架里没写宽度、高度的元素不要补（文字不写宽高，随内容的容器不写高度）。骨架里仍是 absolute 的，是装饰图层、贴边的悬浮件和真正叠在一起的图形，照原样保留。页面最外层元素上的 overflow-hidden（裁掉伸出画板的装饰图层，去掉它页面会横向滚动）与 font-family（稿面的字体，里面的文字靠继承）拆组件时留在最外层；元素上的 flex-1、rotate 与 mix-blend 也照原样保留。' + (input.backdrops ? '有 ' + input.backdrops + ' 处垫在内容下面的装饰图层，工作室已经各合成了一张图（写在容器的 background 里，或一张名为「装饰合成图」的 img）：照原样保留，不要拆回一层层的定位元素。' : ''),
  )
  else lines.push(
    '1. 这次没有页面骨架（没读到整份设计数据）：按 docs/design/mastergo-manifest.json 各区块的规格表实现，默认用文档流与 flex / grid，只有装饰图层和真正重叠的元素才定位；文字不写宽高，随内容的容器不写高度。',
    '2. 不要把 .mastergo/export 下的导出 HTML 转写成页面。',
  )
  lines.push(
    input.placed && input.hasSkeleton
      ? '3. 切图已经由工作室放进项目：' + input.placed.files + ' 个文件在 ' + input.placed.dir + '/，骨架里图片的 src 与背景里的 url(…) 已经是能直接用的地址（' + input.placed.base + '/…）。不用再复制素材、不用改路径，也不要改文件名（比对靠文件名认图）。不从截图里裁图，不用图标库里相似的图标替代。' + (input.placed.missing.length ? '有 ' + input.placed.missing.length + ' 个文件导出目录里没有（' + input.placed.missing.slice(0, 4).join('、') + '）：这几处按切图清单「还缺的图」处理。' : '') + (brief.slices.pending.length ? '清单「还缺的图」里的 ' + brief.slices.pending.length + ' 项按用户确认的做法处理。' : '')
      : '3. 切图' + (brief.slices.path ? '只用 ' + brief.slices.path + ' 里列的文件' : '只用预读导出的原图') + '：复制进项目的素材目录，把' + (skeleton ? '骨架里' : '') + '图片的 src（以及背景里的 url(…)）换成复制后的路径。不从截图里裁图，不用图标库里相似的图标替代。' + (brief.slices.pending.length ? '清单「还缺的图」里的 ' + brief.slices.pending.length + ' 项按用户确认的做法处理。' : ''),
    '4. 写法：' + brief.conventions.framework + '；' + brief.conventions.styles + '。' + (brief.conventions.rules ? '遵守项目规则 ' + brief.conventions.rules + '。' : '') + '可点击的元素用 button / a，补上交互与无障碍属性；data-design 原样保留，比对靠它找节点。' + (input.interactions ? '交互按 ' + input.interactions + ' 实现。' : ''),
    '5. 单位：' + brief.conventions.unit + '。' + (input.unit.unit === 'rpx' && input.unit.projectReady === false ? '这个项目还没有 rpx 的转换配置：先按返回里 unit.setup 的步骤接入，再写页面。' : '') + '所有尺寸用这个单位，不混用，不另做整页缩放（不改根字号、不用 transform: scale）。',
    '6. 文件用编辑工具直接写，不写脚本批量生成或改写源码。还原过程中遇到的报错——构建失败、命令出错、预览起不来、素材缺失——每次都调用 design_review(stage=note, note="…") 记一笔（工作室自己这几步的结果会自动记进 ' + JOURNAL_PATH + '）。',
    '',
    '【第五步 · 比对】',
    '1. 页面能预览后调用 design_review(stage=compare)（预览地址用 url 传；不需要先登记计划）。写完一个区块就可以带 blocks=[区块节点ID] 先比这一块。',
    '2. 返回的 differences 按先后排好，每条失败带 where（文件:行号）：照它逐条定点修改，改完立即再比，不要停下来等用户确认。目标是尽量与设计稿 1:1——只要比上一轮有进步就继续，工作室在连续两轮没有进展时才会叫停。',
    '3. 修复只动清单点名的元素，不整段重写组件、不删清单没点名的元素。页面比之前最好的一轮明显变差时，工作室会把文件恢复成最好那一轮的版本（返回里的 history.restored）：这时先重新 compare，再继续。',
    '4. ' + (input.imageInput === 'supported' ? '每轮看一眼并排对照图（page.sideImage：左设计稿、中页面、右差异），先处理一眼能看出来的问题。' : '你看不了图：按 page.regions 与 page-pixel 给出的区域、颜色和节点定位视觉差异。') + '会话开了识图时，工作室会在比对后自己把差异最大的几块交给看图工具，结论接在对应 page-pixel 差异的说明里（「看图验收：…」）：那是视觉模型的判断，用来定位，先改和实测对得上的；不用你再调看图工具看同一处。没做时 page.visual.note 写了原因，照它说的转告用户一次。',
    '5. 流程到比对为止：最后一次 design_review(stage=compare) 的结论就是交付依据。不需要调用 plan / check / interact / verify——那是用组件库还原时的登记手续，这次还原不做，也不要因为没做就说「没通过验收」。',
    '6. 预览由工作室负责：compare 时预览没起来，工作室会自己启动；项目的 dev 脚本在宿主里起不来时，它会自己构建并用构建产物起服务，源码改过会自动重新构建。不要自己写命令起服务、杀进程或换端口，除非 compare 明确报了预览启动失败。',
    '7. 差异里标成 hint 的（字体回落造成的文字宽度差、位图分辨率不够、小面积的抗锯齿）不用改，也不用逐条解释；只处理 level 为 fail 的。',
    '',
    '【交付】每次还原完都要给用户一张对比效果图：最后一次 design_review(stage=compare) 或 check 返回的并排对比图（page.sideImage / fidelity.sideImage，一般是 docs/design/compare/page-side.png：左设计稿、中页面、右差异）。报告的第一段写清四件事：对比图的路径、做没做比对、整页相似度是多少、还剩多少条差异及原因；并附上 ' + JOURNAL_PATH + ' 里记到的报错。没有拿到对比图不算完成：先把预览跑起来重新 compare；确实出不了就把返回的 warnings 原话告诉用户，不要用「构建通过」之类代替，也不要说 1:1。',
  )
  return lines.join('\n')
}
