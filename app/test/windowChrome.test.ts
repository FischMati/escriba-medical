import { expect, it } from 'vitest'
import { titleBarOverlay, windowChrome } from '../src/main/windowChrome'

it('a Mac keeps its inset traffic lights and native glass, exactly as before', () => {
  expect(windowChrome('darwin', false)).toEqual({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 }, backgroundColor: '#f4f4f1', vibrancy: 'under-window', visualEffectState: 'active' })
  expect(windowChrome('darwin', true)).toMatchObject({ backgroundColor: '#15191d' })
})

it('Windows and Linux: no title or menu bar; the system draws its window buttons over the top right, in the colours of the bar under them', () => {
  for (const os of ['win32', 'linux']) {
    expect(windowChrome(os, false)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#eff1ee', symbolColor: '#222923', height: 52 }, autoHideMenuBar: true, backgroundColor: '#eff1ee' })
    expect(windowChrome(os, true)).toEqual({ titleBarStyle: 'hidden', titleBarOverlay: { color: '#191e23', symbolColor: '#eaf1f4', height: 52 }, autoHideMenuBar: true, backgroundColor: '#191e23' })
  }
  expect(titleBarOverlay(true)).toEqual({ color: '#191e23', symbolColor: '#eaf1f4', height: 52 })
})
