/** Medical's name in the interface texts that come from Yogurt. */
export function brandText(text: string): string {
  // some languages add an ending to the name: Finnish «Yogurtin», Hungarian «Yogurtot»
  return text.replace(/\bYogurt/g, 'Escriba Medical')
}
