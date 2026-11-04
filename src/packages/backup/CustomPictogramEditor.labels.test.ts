import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, test, vi } from 'vitest'
import * as jsxRuntime from 'react/jsx-runtime'

// Execute the actual field JSX and its existing callbacks. This is component
// evidence, not WeChat native screen-reader or OS keyboard acceptance.
const filename = process.env.MINI_LABEL_SOURCE || resolve(__dirname, 'CustomPictogramEditor.tsx')
const source = ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const keys = ['name', 'vocalization', 'synonyms', 'category'] as const
const fields = ['label', 'vocalization', 'synonyms', 'category'] as const

function renderField(key: typeof keys[number], isPerson: boolean, controlsBusy = false) {
  let input: ts.JsxSelfClosingElement | undefined
  function visit(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'Input') {
      const id = node.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(source) === 'id') as ts.JsxAttribute | undefined
      if (id?.initializer && ts.isStringLiteral(id.initializer) && id.initializer.text === `custom-pictogram-${key}-input`) input = node
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!input || !ts.isJsxElement(input.parent)) throw Error(`Missing product field: ${key}`)
  const siblings = input.parent.children.filter(n => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n))
  const label = siblings[siblings.indexOf(input) - 1]
  if (!label || !ts.isJsxElement(label) || label.openingElement.tagName.getText(source) !== 'Text') throw Error(`Missing persistent product label: ${key}`)
  const updateField = vi.fn()
  const draft = { label: '合成林安', vocalization: '合成朗读', synonyms: '合成别称', category: isPerson ? 'people' : 'daily' }
  const box = {
    module: { exports: undefined as any }, exports: {},
    require: (name: string) => { if (name === 'react/jsx-runtime') return jsxRuntime; throw Error(name) },
    Text: 'text', Input: 'input', isPerson, controlsBusy, draft, updateField
  }
  runInNewContext(ts.transpileModule(`module.exports = {label: (${label.getText(source)}), input: (${input.getText(source)})}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }
  }).outputText, box)
  return { ...box.module.exports, updateField, draft }
}

test.each([true, false])('filled person/card fields retain visible labels and original values: person=%s', isPerson => {
  const labels = keys.map(key => renderField(key, isPerson).label.props.children)
  expect(labels).toEqual([
    isPerson ? '全名（必填）' : '图卡名称（必填）', '朗读文字（可选）',
    isPerson ? '同义词（人物卡不使用）' : '同义词（可选）', '语义分类'
  ])
  keys.forEach((key, index) => {
    const result = renderField(key, isPerson)
    expect(result.input.props.value).toBe(result.draft[fields[index]])
    expect(result.label.props.id).toBe(`custom-pictogram-${key}-label`)
    expect(result.input.props.id).toBe(`custom-pictogram-${key}-input`)
    expect(result.input.props.ariaLabel).toBeUndefined()
  })
})

test('existing input callbacks and person-only disabled rules remain unchanged', () => {
  keys.forEach((key, index) => {
    const ordinary = renderField(key, false)
    ordinary.input.props.onInput({ detail: { value: '合成修改' } })
    expect(ordinary.updateField).toHaveBeenCalledExactlyOnceWith(fields[index], '合成修改')
    expect(ordinary.input.props.disabled).toBe(false)
    expect(renderField(key, true).input.props.disabled).toBe(key === 'synonyms' || key === 'category')
    expect(renderField(key, false, true).input.props.disabled).toBe(true)
  })
})
