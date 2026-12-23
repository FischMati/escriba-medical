import { expect, it } from 'vitest'
import { titleBarOverlay, windowChrome } from '../src/main/windowChrome'

it('a Mac keeps its inset traffic lights and native glass, exactly as before', () => {
  expect(windowChrome('darwin', false)).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 }, backgroundColor: '#f4f4f1', vibrancy: 'under-window', visualEffectState: 'active' })
  expect(windowChrome('darwin', true)).toMatchObject({ backgroundColor: '#15191d' })
})

it('Windows and Linux: no title or menu bar; the system draws its window buttons over the top right, in the page colours', () => {
  for (const os of ['win32', 'linux']) {
    expect(windowChrome(os, false)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#f4f4f1', symbolColor: '#222923', height: 52 }, autoHideMenuBar: true, backgroundColor: '#f4f4f1' })
    expect(windowChrome(os, true)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#15191d', symbolColor: '#eaf1f4', height: 52 }, autoHideMenuBar: true, backgroundColor: '#15191d' })
  }
  expect(titleBarOverlay(true)).toEqual({ color: '#15191d', symbolColor: '#eaf1f4', height: 52 })
})
