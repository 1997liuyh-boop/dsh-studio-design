import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { componentsBase, installComponents, locateRegistry } from '../studios/design/src/install.ts'

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-install-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  // 假 registry：fab 引用 button（前置组件）、clsx（npm）与 @/lib/utils（共享文件）；uniapp 文件不装。
  const registry = join(root, 'registry')
  await mkdir(join(registry, 'components'), { recursive: true })
  await writeFile(join(registry, 'components/reborn-fab.json'), JSON.stringify({ name: 'reborn-fab', files: [
    { path: 'RebornFab.vue', target: 'web', content: '<script setup lang="ts">\nimport { clsx } from "clsx"\nimport { cn } from "@/lib/utils"\nimport RebornButton from "@/components/reborn-button/RebornButton.vue"\n</script><template><RebornButton /></template>' },
    { path: 'reborn-fab.config.ts', content: 'export default { variants: { variant: { capsule: "" } } }' },
    { path: 'RebornFab.vue', target: 'uniapp', content: '<template><view /></template>' },
  ] }))
  await writeFile(join(registry, 'components/reborn-button.json'), JSON.stringify({ name: 'reborn-button', files: [{ path: 'RebornButton.vue', content: '<template><button /></template>' }, { path: 'reborn-button.config.ts', content: 'export default {}' }] }))
  // Nuxt 4 项目：components.json 写 components，实际目录在 app/components。
  const project = join(root, 'project')
  await mkdir(join(project, 'app/components/reborn-chip'), { recursive: true })
  await writeFile(join(project, 'app/components/reborn-chip/reborn-chip.config.ts'), 'export default {}')
  await writeFile(join(project, 'components.json'), JSON.stringify({ componentsDir: 'components', aliasSymbol: '~', libDir: 'lib' }))
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'p', dependencies: { vue: '3' } }))
  return { root, registry, project }
}

test('本地 registry：按已有组件目录写入 web 文件、重写别名、递归前置组件，报告 npm 依赖与缺失共享文件', async t => {
  const { root, registry, project } = await fixture(t)
  assert.equal(await locateRegistry({ explicit: registry, roots: [] }), registry)
  assert.equal(await locateRegistry({ roots: [join(root, 'nowhere')] }), undefined)
  assert.deepEqual(await componentsBase(project), { dir: 'app/components', alias: '~', lib: 'app/lib' })
  const report = await installComponents(project, ['reborn-fab', 'reborn-chip'], { registry })
  assert.equal(report.method, 'registry')
  assert.deepEqual(report.installed, ['reborn-fab', 'reborn-button'])
  assert.deepEqual(report.skipped, ['reborn-chip'])
  assert.deepEqual(report.failed, [])
  assert.deepEqual(report.npmDependencies, ['clsx'])
  assert.deepEqual(report.missingShared, ['app/lib/utils'])
  const fab = await readFile(join(project, 'app/components/reborn-fab/RebornFab.vue'), 'utf8')
  assert.match(fab, /from "~\/lib\/utils"/)
  assert.match(fab, /~\/components\/reborn-button/)
  assert.ok(await readFile(join(project, 'app/components/reborn-button/RebornButton.vue'), 'utf8'))
  await assert.rejects(readFile(join(project, 'app/components/reborn-fab/view.vue')), '不装 uniapp 文件')
  // 再装一次：全部已存在，不覆盖。
  await writeFile(join(project, 'app/components/reborn-fab/RebornFab.vue'), 'edited', 'utf8')
  const again = await installComponents(project, ['reborn-fab'], { registry })
  assert.equal(again.method, 'none'); assert.deepEqual(again.skipped, ['reborn-fab'])
  assert.equal(await readFile(join(project, 'app/components/reborn-fab/RebornFab.vue'), 'utf8'), 'edited')
  const missing = await installComponents(project, ['reborn-nothing'], { registry })
  assert.equal(missing.failed[0]!.id, 'reborn-nothing')
})
