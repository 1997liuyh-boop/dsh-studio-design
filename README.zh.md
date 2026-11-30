# dsh-studio-design

[English](README.md)

**仓库名称：** `dsh-studio-design`

**仓库描述：**MasterGo 与 Reborn UI 设计协作工作室，用于读取设计节点、匹配真实组件，并在 DSH 项目会话中检查实现。

`dsh-studio-design` 是独立安装的 DSH 工作室，将 MasterGo Vibe MCP、Reborn 组件知识库、项目文件和当前 DSH 会话连接起来。工作台只提供工作室容器，不替换项目自身的 UI 框架，也不会静默修改文件。

## 功能与特性

- 通过 MCP 读取 MasterGo 节点或当前选区，包括布局、变体、交互和原始图片/SVG 切图。
- 查看并复制实现、只读检查、设计规则和节点优化使用的内置提示词。
- 将设计实例匹配到项目已有组件或 Reborn 组件，保留变体和来源依据。
- 可以不使用组件库：在第 2 步「组件知识库」把组件库设为「不使用组件库」（这一步随之不用配置和测试），或在需求里写「不使用组件库」，工作室改用一套原生实现规则（语义化标签加 Tailwind，复用项目已有组件），不建映射表、不安装组件，审计改查原生写法。
- 选中的是装着多块画板的容器（分区、总览画板）时，自动取一块作默认态页面，同宽的其它画板作为状态帧，基准宽度取画板而不是容器；需求里写画板名可以指定默认态。
- 绝对定位的内容：贴右、贴底、百分比与 calc 的约束都换算成相对父节点的位置；审计按相对父节点的偏移核对，并直接指出是没用绝对定位、定位基准不对还是数值不对。
- 多状态：同一页里同一组件的不同状态（选中 / 未选中、展开 / 收起、实例属性不同）自动整理成状态样式表；需求里追加的其他状态链接可以是整页状态画板，也可以只是某个组件的变体或一个弹层（可写成「状态 悬停：<链接>」）；只出现一种状态的组件会被列出，不臆造其余状态。
- 按项目会话登记导出的图标与图片、组件决策、设计规则和实现证据。
- 在项目预览可访问时执行 plan、check、compare、interact、verify，生成几何、像素和交互报告。compare 除逐节点的尺寸、位置与样式（含阴影、渐变、不透明度、文字截断、flex 间距）外，还核对区块在整页里的位置，把一批一致的偏移归并到共同父容器，并把像素差异对应到节点。
- 隔离每个项目会话的 MasterGo 连接、组件映射和预览证据。
- 「项目工作区」里的研发工作台（原独立的研发工作室，0.6.0 起并入）：跟随当前会话的项目，提供项目总览（质量、依赖、迭代情况与改动难度的体检）、代码探索（知识图谱画布、架构、执行流程、路由、循环依赖、路径追踪）、改动分析、迭代方案与编码准则。会话里用 `eng_workspace`、`eng_graph`、`eng_plan` 三个工具和十个 `eng-*` 技能，快捷任务写作 `@设计工作室:建立知识图谱`、`@设计工作室:分析需求文档` 等。这部分不需要 MasterGo 与组件库。
- 通过 `@设计工作室` 或 `@studio:design` 发送快捷任务，不创建第二个聊天。

## 安装

本仓库在 `package.json` 的 `dsh.bundle.patch` 中声明 DSH 插件包。请使用 DSH Desktop 插件管理器，先添加控制包，再添加以下固定版本来源：

```text
github:1997liuyh-boop/dsh-studio-library#v0.1.3
github:1997liuyh-boop/dsh-studio-design#v0.4.2
```

确认插件管理器显示 `dsh-studio-design` 版本 `0.4.2`，然后打开“设计”工作室。本插件要求兼容的 `dsh-worktable ^0.6.0` 和 `dsh-studio-projects ^0.5.0`，由控制包提供。使用对应功能时，还需要可用的 MasterGo MCP 和可选 Playwright 集成。

本地开发需要 Node.js 22.19 或更高版本以及 npm：

```sh
npm ci
npm run build
npm run check
npm test
npm run pack
```

## 要求与限制

请打开 MasterGo Desktop 的 Vibe MCP，并配置本机服务地址。Reborn 知识库可使用内置快照或用户指定的本地/GitHub 来源；远程内容只作为数据读取，不执行仓库脚本。项目预览使用项目自身脚本和 DSH Shell 权限；预览不等于视觉验收。缺少 MCP、Playwright 或外部服务时会明确报告，不用伪造结果替代。

工作室会在当前 DSH 工作室目录写入项目设计证据和映射，不会静默修改业务文件，不会读取其他项目的会话，也不会在没有明确任务时修改 MasterGo 画布。实现结果应遵守项目的 Tailwind、组件和注释规范。

状态样式表只来自稿面里实际出现的节点：稿面没有画出来的状态（如只给了默认态的按钮）无从得知，需要在需求里补充对应状态的链接。整页位置比对靠导出结构在浏览器里重排，区块既没有显式宽度也没有预览图时，横向位置只作提示。几何审计不调用视觉模型；相似度偏低的区块会另存并排对照图，供人或支持图片输入的模型复核。

页面只负责配置与查看：任务在项目会话里用 `@设计工作室:<任务>` 发起，页面上不再有「发起任务」；也不再提供「项目预览」面板，几何审计需要预览时由工作室用项目自己的 dev 脚本在宿主侧启动。

从独立的研发工作室迁移：图谱缓存与编码准则设置沿用原来的数据目录（`DSH_HOME/studio/engineering`），项目里的 `docs/iterations/`、`docs/engineering/` 不受影响。升级到 0.6.0 后请卸载 `dsh-studio-engineering`；两者同时安装时，研发工具仍由独立的那一个提供，「项目工作区」里会给出提示。图谱只解析 TypeScript、JavaScript 与 Vue，结论来自静态分析与提交记录，删除「没有被用到」的代码前要用文本搜索确认。

## 来源与许可

宿主为 [1997liuyh-boop/deepseek-harness](https://github.com/1997liuyh-boop/deepseek-harness)，组件知识库来自 [1997liuyh-boop/Reborn-UI](https://github.com/1997liuyh-boop/Reborn-UI)，MasterGo 接入遵循 [Vibe MCP 文档](https://mastergo.com/help/ai-features/vibe-mcp.html)。固定提交、适配信息和许可记录见 [UPSTREAM.json](UPSTREAM.json)、[REBORN-SNAPSHOT.json](REBORN-SNAPSHOT.json) 和 [SDK-SNAPSHOT.json](SDK-SNAPSHOT.json)。研发工作台随包分发的第三方内容与方法、设计上的参考来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本仓库原创集成代码采用 MIT 许可，详见 [LICENSE](LICENSE)。
