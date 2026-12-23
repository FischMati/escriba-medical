import { expect, it } from 'vitest'
import { ImportSettings } from '../src/renderer/src/components/GranolaImport'
import { SettingsSelect } from '../src/renderer/src/components/SettingsKit'

it('lands directly on the import methods, with an accessible source selector', () => {
  const [source, methods] = ImportSettings().props.children.props.children
  const [label, select] = source.props.children
  expect(label.props['data-settings-keywords']).toBe('Granola Import CSV API key')
  expect(select.type).toBe(SettingsSelect)
  expect(label.props.htmlFor).toBe(select.props.id)
  expect(select.props.value).toBe('granola')
  expect(select.props.items).toEqual([{ value: 'granola', label: 'Granola' }])
  expect(methods).toBeTruthy()
  expect(methods.props.hidden).not.toBe(true)
})
