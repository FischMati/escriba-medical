/**
 * Yogurt guarda «Mis notas» junto al resumen, aunque no se vean. En Medical son privadas: el archivo lleva solo las
 * notas que están en pantalla.
 */
export const notesForFile = <T extends { mine: string; enhanced: string | null }>(notes: T, side: unknown): T =>
  side === 'enhanced' && notes.enhanced != null ? { ...notes, mine: '' } : { ...notes, enhanced: null }

/** Yogurt copia el resumen con el título, la fecha y los participantes, que en Medical pueden ser pacientes: acá va solo. */
export const withHead = (_meeting: unknown, summary: string): string => summary

/** Yogurt saca de la transcripción las muletillas, lo que se repite y los «ok» de quien escucha: acá se ve y se copia todo lo que se dijo. */
export const readClean = <T>(lines: T[]): T[] => lines
