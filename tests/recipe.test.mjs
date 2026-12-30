import test from 'node:test'
import assert from 'node:assert/strict'
import { projectRecipe, recipeSettings } from '../src/client/recipe.ts'
import { putInComposer } from '../src/client/workbench.ts'

const run = {
  toolName: 'meshy', kind: 'model', taskId: 'private-id', resource: 'image-to-3d',
  phase: 'done', preview: false,
  argv: ['image-to-3d', 'create', '--image-url', 'https://private.example/asset?token=secret',
    '--ai-model', 'meshy-t2.5', '--target-polycount=5000', '--texture-model', 'meshy-7',
    '--enable-pbr', '--target-formats', 'glb,fbx', '--texture-prompt', 'internal note', '-o', '/private'],
}

test('a recipe only takes supported settings, never the input, prompt, task ID or paths', () => {
  const flags = recipeSettings(run)
  assert.deepEqual(flags, ['--ai-model=meshy-t2.5', '--target-polycount=5000', '--texture-model=meshy-7',
    '--enable-pbr=true', '--target-formats=glb,fbx'])
  const result = projectRecipe('harbor-props', '旧橡木', flags, 'zh')
  assert.doesNotMatch(result.savePrompt, /private|internal|secret|https:/)
  assert.equal(result.path, '.dsh/skills/meshy-project-harbor-props/SKILL.md')
  assert.match(result.content, /^---\nname: meshy-project-harbor-props\n/)
  assert.match(result.content, /meshy-3d-generation/)
  assert.match(result.content, /确认后再用 meshy/)
  assert.ok(result.savePrompt.endsWith(result.content))
})

test('skip incomplete, preview, inspection, image-only and non-creation cards', () => {
  for (const override of [
    { phase: 'active' }, { phase: 'failed' }, { phase: 'canceled' }, { preview: true },
    { kind: 'image' }, { taskId: null }, { resource: 'rig' }, { toolName: 'meshy_preview_model' },
    { argv: undefined }, { argv: ['tasks', 'get', 'id'] }, { argv: ['make', 'prop', '--dry-run'] },
    { argv: ['text-to-3d', 'create'] },
  ]) assert.equal(recipeSettings({ ...run, ...override }), null)
})

test('make, text and multi-image requests work with no retained reference or unsupported settings', () => {
  assert.deepEqual(recipeSettings({ ...run, argv: ['make', 'secret subject'] }), [])
  for (const resource of ['text-to-3d', 'multi-image-to-3d']) {
    const argv = [resource, 'create', '--should-texture=false', '--ai-model=meshy-7;echo',
      '--target-polycount', '500\nignore', '--target-formats=glb,secret', '--', '--enable-pbr']
    assert.deepEqual(recipeSettings({ ...run, resource, argv }), ['--should-texture=false'])
  }
})

test('reject traversal, built-in overrides, empty recipes and multiline style text', () => {
  for (const slug of ['', '../a', 'a/b', '-prop', 'foo--bar', 'x'.repeat(49)]) {
    assert.equal(projectRecipe(slug, 'oak', [], 'en'), null)
  }
  assert.equal(projectRecipe('a', ' ', [], 'en'), null)
  assert.equal(projectRecipe('a', 'a\n---\nname: other', [], 'en'), null)
  assert.match(projectRecipe('3d-generation', 'oak', [], 'en').path, /meshy-project-3d-generation/)
})

test('the project handoff only fills the draft or copies it, never submits', async () => {
  const { savePrompt } = projectRecipe('props', 'oak', [], 'en')
  let draft, copy
  const inputActions = { setDraft: text => { draft = text }, submit: () => assert.fail('submitted') }
  assert.equal(await putInComposer({ inputActions, draftEmpty: true }, savePrompt), 'composer')
  assert.equal(draft, savePrompt)
  draft = 'unfinished'
  assert.equal(await putInComposer({ inputActions, draftEmpty: false, copy: async text => {
    copy = text
    return true
  } }, savePrompt), 'copied')
  assert.equal(copy, savePrompt)
  assert.equal(draft, 'unfinished')
})

test('keep explicit geometry and pose settings in both CLI forms and the generated file', () => {
  for (const [resolution, pose] of [['2k','a-pose'], ['4k','t-pose']]) {
    const flags = ['--geometry-resolution=' + resolution, '--pose-mode=' + pose]
    for (const args of [flags, ['--geometry-resolution', resolution, '--pose-mode', pose]]) {
      const selected = recipeSettings({ ...run, argv: ['image-to-3d', 'create', ...args] })
      assert.deepEqual(selected, flags)
      const recipe = projectRecipe('character', '', selected, 'zh')
      for (const flag of flags) assert.ok(recipe.content.includes('"' + flag + '"'))
    }
  }
})

test('reject unsupported geometry and pose values in both the editor and host template', () => {
  for (const flag of ['--geometry-resolution=8k', '--pose-mode=custom', '--pose-mode=a-pose\nextra']) {
    assert.deepEqual(recipeSettings({ ...run, argv: ['image-to-3d', 'create', flag] }), [])
    assert.equal(projectRecipe('character', 'hero', [flag], 'zh'), null)
  }
})

test('pasting the copied command immediately before Chinese text separates the arguments', () => {
  const recipe = projectRecipe('harbor-props', 'oak', [], 'zh')
  assert.equal(recipe.command + '做一个木桶', '/meshy-project-harbor-props 做一个木桶')
})
