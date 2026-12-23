import { guessLanguage } from '../main/notes/enhance'

const HEADING: Record<string, string> = { Spanish: 'Próximos pasos', Portuguese: 'Próximos passos' }

/**
 * Yogurt pide los próximos pasos en otra vuelta y los suma al final del resumen. El modelo suele copiar en inglés el
 * título del pedido, y el renglón vacío que queda en el medio se ve como un párrafo.
 */
export function tidyNextSteps(md: string): string {
  const heading = HEADING[guessLanguage(md, '')] ?? 'Next steps'
  return md.replace(/\n{2,}/g, '\n').replace(/^## Next steps$/m, `## ${heading}`)
}
