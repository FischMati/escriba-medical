import { respellEdits, type MeetingWords } from '../main/vocab'
export * from '../main/vocab'

/** how a word is said in Spanish: accents, b/v, s/z/soft c, ll/y and a silent h make no difference */
const sound = (word: string): string => word.toLowerCase().normalize('NFC').replace(/ñ/g, 'N').replace(/ç/g, 's')
  .normalize('NFD').replace(/[^a-zN]/g, '').replace(/ch/g, 'C').replace(/h/g, '').replace(/ll/g, 'y')
  .replace(/qu(?=[ei])/g, 'k').replace(/g(?=[ei])/g, 'j').replace(/c(?=[ei])|z/g, 's').replace(/[cq]/g, 'k')
  .replace(/v/g, 'b').replace(/(.)\1+/g, '$1')

// Yogurt respells any word one letter off a name, and only spares the words of an English list. In Spanish that
// turned "Mario" into "María" and "afebril" into "febril". Medical respells a word only when it sounds the same.
// The company in an email address has lost its accents, so it does not say how a word is written.
export function respell(text: string, words: MeetingWords): string {
  let out = text
  for (const { at, end, to, from } of respellEdits(text, words).reverse()) {
    const heard = text.slice(at, end)
    // "Martín a la salida" is not "Martina la salida".
    if (from === 'company' || / \p{Ll}$/u.test(heard)) continue
    if (sound(heard) === sound(to)) out = out.slice(0, at) + to + out.slice(end)
  }
  return out
}
