# dsh-studio-design

[简体中文](README.zh.md)

**Repository name:** `dsh-studio-design`

**Repository description:** MasterGo and Reborn UI design collaboration studio for reading design nodes, mapping real components, and checking implementation in a DSH project session.

`dsh-studio-design` is an independently installed DSH studio. It connects MasterGo Vibe MCP, the Reborn component knowledge base, project files, and the current DSH session. The worktable provides the studio container; it does not replace the project's own UI framework or silently edit files.

## Features

- Read a MasterGo node or current selection through MCP, including layout, variants, interactions, and original image/SVG assets.
- Show and copy the built-in prompts for implementation, read-only inspection, design rules, and node optimization.
- Map design instances to existing project components or Reborn components, preserving component variants and source references.
- Work without a component library: set the project to "no component library" in step 2 (Component Knowledge Base), which then needs no setup or test, or say so in the request. The studio then switches to a native rule set (semantic elements plus Tailwind, reusing existing project components), creates no mapping table, installs no components, and audits native markup instead.
- When the selected node is a container holding several artboards (a section or an overview board), one artboard becomes the default page, the other artboards of the same width become state frames, and the base width is the artboard width rather than the container width. Naming an artboard in the request picks the default.
- Absolutely positioned content: right / bottom / percentage / calc constraints are resolved to offsets relative to the parent. The audit checks those offsets and states the cause directly: not positioned, wrong containing block, or wrong values.
- Multiple states: states already present on the same page (selected / unselected, expanded / collapsed, instances with different property values) are summarised into a state style table. Extra state links in the request may be a full-page state frame, a single component variant, or an overlay. Components that appear in only one state are listed, and missing states are not invented.
- Base unit: implementing or optimizing a page requires a unit (write "单位 rpx" or "单位 px" in the request; when it is missing the studio asks first and reads the design only after the answer). rpx is for mobile designs: the design width counts as 750rpx and the page scales with the screen. The studio supplies a PostCSS plugin setup; check rejects fixed pixels, images sized only by width / height attributes, and root-font-size scaling; compare measures a second pass at 375 wide.
- Data anomalies: the pre-read lists the places in the export that are wrong if copied as is — component instances without coordinates, flipped or rotated shapes with a wrong position, bitmaps that are already clipped and composited, masks that were not exported, strokes that squeeze text out, custom fonts without font files, and layers fully covered by an opaque image above — each with how to handle it; plan and check verify them. With a MasterGo personal access token in the settings, the pre-read also fetches block coordinates to fill in missing positions and correct wrong ones.
- Whole image first: pure graphics that CSS cannot reproduce (mask groups) and decorative "custom-font short text + graphics" groups (title lettering, button faces, badges) are exported per node as whole images (2x, transparent); name a node with "整图 <layer name or node ID>" in the request. Fragment assets inside a node implemented as a whole image need not be registered one by one.
- Slices outside the design: slices the designer keeps beside the artboard (a whole button, a panel frame, a page background) or sends as image files are paired with design nodes in the request, one line each — "切图 <design layer name or node ID>：<source>" replaces the whole node with that image; "切图 <design node> 背景：<source>" uses it as the container's background while the content keeps its layout; three sources (top, middle, bottom) make a three-part background whose middle stretches with the content. A source is the MasterGo link of the slice layer, a node ID on the same page, or an image path inside the project. The studio fetches the images, uses them in the page skeleton, and lists every pairing and the layers it stops drawing in the "slices" section of the restore plan for the user to confirm.
- Selectable tech stack: the same design can be restored as a Vue single-file component, a uni-app page (`view` / `text` / `image` tags), a React function component (TSX) or a standalone HTML page, styled with Tailwind classes or a stylesheet (`<style scoped>` for Vue, CSS Modules for React, an inline `<style>` for HTML). The default follows the project dependencies (Tailwind classes when Tailwind is installed, a stylesheet otherwise; React projects get React components; uni-app projects without Tailwind get uni-app + CSS). The restore brief lists the stack in use and the alternatives — reply with e.g. 「技术栈用 React + Tailwind」 to switch, or put it in the request. Switching stacks does not re-read the design; the same page skeleton is rewritten in the other form. uni-app, React and standalone HTML never use the Reborn component library (it is a Vue library for the web); in uni-app stylesheets background images are written as `@/static/…`, and those of 40KB or more do not show on mini programs — the restore instructions name each one; standalone HTML is not built, so its unit is always px and mobile designs scale through the viewport width.
- Acceptance: hidden or clipped text, stretched images, content that does not scale on small screens, and missing elements cannot be waived by a note; verify rejects them until they are fixed or reported as incomplete.
- Whole-page image comparison: at the end of the pre-read the canvas takes one screenshot of the design root as the page reference (half size for large pages, skipped for very large ones). compare diffs the page's full screenshot at the base width against it pixel by pixel and reports the page similarity, a side-by-side image, and the blocks where the mismatch is concentrated, attributed by each block's box in the design. Per-block similarity follows the whole-page result instead of the isolated layer preview.
- Skeleton self-check: before the page skeleton is handed over, the studio renders it in a browser and compares it with the page reference in coarse cells (so font fallback and anti-aliasing do not count). A node that is drawn clearly wrong and contains no text — typically masks or blends the design data cannot express — is replaced with a whole image taken from the canvas; the skeleton is rendered again and the replacement is kept only when it really got better, otherwise it is reverted. Nodes inside a component instance borrow the image of the matching node of the main component when that is on the same page. Everything else that still differs (text inside, too large, not improved) is listed in the restore plan and the restore instructions with a side-by-side image under `docs/design/self-check/`. Without a browser or a page reference the check is skipped and says why. Whole images of nodes that stick out of the page are placed over their visible part instead of being stretched. A box in the design data is not always where the node is on screen (a resized component instance keeps the coordinates of its component, a text box is often much wider than the text): when the two boxes do not match, the same part of the page is compared once more, and a node is not reported when the picture is the same.
- Skeleton with unreliable boxes: a vertical container with a fixed height that its content does not fill (one line of text centred in a 48px button) gets a minimum height; padding larger than the box along a fixed axis (left over from the component after the instance was made smaller) is dropped on that axis; when several "fill container" children of a row have different horizontal padding, each gets its own width as the starting width (`flex: 1 1 <width>`), so they end up as wide as in the design.
- Design data: with a MasterGo personal access token in the settings, the pre-read fetches the full design data (node tree and style table) and merges what the HTML export lacks into the spec — page box of every node, text strokes, stroke alignment, mask shapes, mirroring — and writes a compact design tree to `docs/design/design-tree.json` (one node per line, vector subtrees collapsed into one graphic file, instances of the same component expanded once). Masks are judged by their real shape: rectangles and circles are clipped with CSS, only irregular paths use a whole-node image; compare checks text strokes.
- Semantic aliases: auto-named layers ("容器 19", "组 129766", "蒙版组 17") get an alias from their role and main text, kept alongside the original name in the manifest, anomalies, whole images, and the design tree; a node can be named with "整图 <alias>" in the request. Node identity is still the node ID.
- Record exported icons and images, component decisions, design rules, and implementation evidence per project session.
- Run plan, check, compare, interact, and verify stages with geometry, pixel, and interaction reports when the project supplies a reachable preview. Besides per-node size, position and style (including shadows, gradients, opacity, text truncation and flex gap), compare checks where each block sits on the whole page, merges identical offsets into their common parent container, and maps pixel differences back to nodes.
- Keep each project session's MasterGo connection, mappings, and preview evidence isolated.
- Engineering workbench inside the Project Workspace step (formerly the separate engineering studio, merged in 0.6.0): it follows the current session's project and offers a project overview (health report on quality, dependencies, iteration and change difficulty), code exploration (graph canvas, architecture, execution flows, routes, import cycles, path tracing), change analysis, iteration plans and coding principles. Sessions use the `eng_workspace`, `eng_graph` and `eng_plan` tools plus ten `eng-*` skills. This part needs neither MasterGo nor a component library. The page no longer has a task launcher or a project preview panel: start tasks in the session with `@设计工作室:<task>`. Graph caches and coding-principle settings stay in `DSH_HOME/studio/engineering`; uninstall `dsh-studio-engineering` after upgrading. Third-party notices for this part are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Send shortcut tasks through `@设计工作室` or `@studio:design` without creating a second chat.

## Installation

This repository declares a DSH bundle at `package.json` → `dsh.bundle.patch`. Install with the DSH Desktop plugin manager. Add the control package first, then this exact tagged source:

```text
github:1997liuyh-boop/dsh-studio-library#v0.1.3
github:1997liuyh-boop/dsh-studio-design#v0.4.2
```

Confirm that the plugin manager lists `dsh-studio-design` version `0.4.2`, then open Design studio. The package requires compatible `dsh-worktable` `^0.6.0` and `dsh-studio-projects` `^0.5.0`, supplied by the control package. MasterGo MCP and optional Playwright are peer integrations and must be available when their features are used.

For local development, use Node.js 22.19 or newer and npm:

```sh
npm ci
npm run build
npm run check
npm test
npm run pack
```

## Requirements and limitations

Open MasterGo Desktop with Vibe MCP and configure its local service address. The Reborn knowledge base can use the included snapshot or a user-selected local/GitHub source; remote data is read as data and its scripts are not executed. Project previews use the project's own scripts and DSH shell permissions. A preview is not proof of visual correctness, and missing MCP, Playwright, or external services are reported rather than replaced with fabricated results.

The studio writes project-specific design evidence and mappings under the current DSH studio directory. It does not silently modify business files, read another project's session, or change a MasterGo canvas without an explicit task. Follow the project's Tailwind, component, and comment rules when implementing results.

## Sources and license

The host is [1997liuyh-boop/deepseek-harness](https://github.com/1997liuyh-boop/deepseek-harness), the component knowledge source is [1997liuyh-boop/Reborn-UI](https://github.com/1997liuyh-boop/Reborn-UI), and the MasterGo integration follows the [Vibe MCP documentation](https://mastergo.com/help/ai-features/vibe-mcp.html). Locked commits, adapter details, and licenses are recorded in [UPSTREAM.json](UPSTREAM.json), [REBORN-SNAPSHOT.json](REBORN-SNAPSHOT.json), and [SDK-SNAPSHOT.json](SDK-SNAPSHOT.json). Original integration code is MIT licensed; see [LICENSE](LICENSE).
