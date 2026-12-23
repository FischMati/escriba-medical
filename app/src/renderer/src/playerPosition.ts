type Pane = Pick<DOMRect, 'left' | 'right' | 'bottom'>
type Player = Pick<DOMRect, 'width' | 'height'>
type Ask = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

export function playerPosition(pane: Pane, player: Player, ask: Ask, rtl: boolean) {
  const centre = (pane.right - pane.left - player.width) / 2
  const beside = (rtl ? pane.right - ask.right : ask.left - pane.left) - 12 - player.width
  const stacked = beside < 16
  const start = stacked ? centre : Math.min(centre, beside)
  const bottom = stacked ? Math.max(70, pane.bottom - ask.top + 12)
    : Math.max(0, pane.bottom - (ask.top + ask.bottom + player.height) / 2)
  // Carry the shadow past the real edge, including when the pill has to stack.
  return { start, bottom, drop: player.height + bottom + 16 }
}
