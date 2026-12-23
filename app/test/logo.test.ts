import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Logo, Wordmark } from '../src/renderer/src/components/Logo'

const svg = (name: string) => readFileSync(join(import.meta.dirname, '../build', name), 'utf8')
/** x, y, width, height and corner of the rounded tile and its five bars */
const shapes = (text: string) => [...text.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" rx="(\d+)"/g)].map(m => m.slice(1).map(Number))
const MARK = [[64, 64, 896, 896, 200], [262, 430, 64, 164, 32], [362, 340, 64, 344, 32], [462, 262, 64, 500, 32], [562, 370, 64, 284, 32], [662, 452, 64, 120, 32]]

it('draws the same Escriba tile and bars in the renderer and packaging', () => {
  expect(shapes(svg('logo.svg'))).toEqual(MARK)
  expect(shapes(svg('icon.svg'))).toEqual(MARK)
  const lockup = renderToStaticMarkup(createElement(Wordmark, { height: 22 }))
  expect(shapes(lockup)).toEqual(MARK)
  expect(lockup).toContain('>Escriba Medical</span>')
})

it('keeps the small mark in its square and in the color of its text', () => {
  const corner = renderToStaticMarkup(createElement(Logo, { size: 18, className: 'corner-brand' }))
  expect(shapes(corner)).toEqual(MARK)
  expect(corner).toContain('width="18" height="18"')
  expect(corner).toContain('fill="currentColor"')
})
