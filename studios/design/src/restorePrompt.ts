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
  if (input.hasSkeleton && skeleton) lines.push(
    '1. 起点是页面骨架 ' + skeleton + '（工作室照布局方案生成的 Vue 模板）：排布、间距、内边距、尺寸策略、文字内容与字号颜色、底色圆角描边都已经写好，每个设计节点带 data-design。把它拷成页面，按「' + brief.conventions.components + '」拆开。它是这张设计稿结构与样式的唯一来源——不要去读或转写 .mastergo/export 下的导出 HTML，也不要按 docs/design/mastergo-manifest.json 里的规格表重排结构（那份只给比对用）。',
    '2. 保持骨架的排布方式：flex / grid / 文档流的地方不要改成 absolute；骨架里没写宽度、高度的元素不要补（文字不写宽高，随内容的容器不写高度）。骨架里仍是 absolute 的，是装饰图层、贴边的悬浮件和真正叠在一起的图形，照原样保留。',
  )
  else lines.push(
    '1. 这次没有页面骨架（没读到整份设计数据）：按 docs/design/mastergo-manifest.json 各区块的规格表实现，默认用文档流与 flex / grid，只有装饰图层和真正重叠的元素才定位；文字不写宽高，随内容的容器不写高度。',
    '2. 不要把 .mastergo/export 下的导出 HTML 转写成页面。',
  )
  lines.push(
    '3. 切图' + (brief.slices.path ? '只用 ' + brief.slices.path + ' 里列的文件' : '只用预读导出的原图') + '：复制进项目的素材目录，把' + (skeleton ? '骨架里' : '') + '图片的 src（以及 bg-[url(…)]）换成复制后的路径。不从截图里裁图，不用图标库里相似的图标替代。' + (brief.slices.pending.length ? '清单「还缺的图」里的 ' + brief.slices.pending.length + ' 项按用户确认的做法处理。' : ''),
    '4. 写法：' + brief.conventions.framework + '；' + brief.conventions.styles + '。' + (brief.conventions.rules ? '遵守项目规则 ' + brief.conventions.rules + '。' : '') + '可点击的元素用 button / a，补上交互与无障碍属性；data-design 原样保留，比对靠它找节点。' + (input.interactions ? '交互按 ' + input.interactions + ' 实现。' : ''),
    '5. 单位：' + brief.conventions.unit + '。' + (input.unit.unit === 'rpx' && input.unit.projectReady === false ? '这个项目还没有 rpx 的转换配置：先按返回里 unit.setup 的步骤接入，再写页面。' : '') + '所有尺寸用这个单位，不混用，不另做整页缩放（不改根字号、不用 transform: scale）。',
    '6. 文件用编辑工具直接写，不写脚本批量生成或改写源码。还原过程中遇到的报错——构建失败、命令出错、预览起不来、素材缺失——每次都调用 design_review(stage=note, note="…") 记一笔（工作室自己这几步的结果会自动记进 ' + JOURNAL_PATH + '）。',
    '',
    '【第五步 · 比对】',
    '1. 页面能预览后调用 design_review(stage=compare)（预览地址用 url 传；不需要先登记计划）。写完一个区块就可以带 blocks=[区块节点ID] 先比这一块。',
    '2. 返回的 differences 按先后排好，每条失败带 where（文件:行号）：照它逐条定点修改，改完立即再比，不要停下来等用户确认。目标是尽量与设计稿 1:1——只要比上一轮有进步就继续，工作室在连续两轮没有进展时才会叫停。',
    '3. 修复只动清单点名的元素，不整段重写组件、不删清单没点名的元素。页面比之前最好的一轮明显变差时，工作室会把文件恢复成最好那一轮的版本（返回里的 history.restored）：这时先重新 compare，再继续。',
    '4. ' + (input.imageInput === 'supported' ? '每轮看一眼并排对照图（page.sideImage：左设计稿、中页面、右差异），先处理一眼能看出来的问题。' : '你看不了图：按 page.regions 与 page-pixel 给出的区域、颜色和节点定位视觉差异。'),
    '5. 全部写完后调用 design_review(stage=check)：它会再自动做一次整页比对，结论在返回的 fidelity 里。',
    '',
    '【交付】每次还原完都要给用户一张对比效果图：最后一次 design_review(stage=compare) 或 check 返回的并排对比图（page.sideImage / fidelity.sideImage，一般是 docs/design/compare/page-side.png：左设计稿、中页面、右差异）。报告的第一段写清四件事：对比图的路径、做没做比对、整页相似度是多少、还剩多少条差异及原因；并附上 ' + JOURNAL_PATH + ' 里记到的报错。没有拿到对比图不算完成：先把预览跑起来重新 compare；确实出不了就把返回的 warnings 原话告诉用户，不要用「构建通过」之类代替，也不要说 1:1。',
  )
  return lines.join('\n')
}
