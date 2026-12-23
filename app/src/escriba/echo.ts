// Without headphones, Yogurt hides what the mic copies from the speakers. It only knows the short replies of English,
// so a "sí" or a "dale" over the other side's words was hidden as if they had said it.
import { isProtectedShortAck } from '../escriba-work/audioScribe/shortAck'
import { echoConfidence as original } from '../main/yogurt/echo'
export * from '../main/yogurt/echo'

export const echoConfidence: typeof original = (mine, them, check) => !isProtectedShortAck(mine.text) && original(mine, them, check)
