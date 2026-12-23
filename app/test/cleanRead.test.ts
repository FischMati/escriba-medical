import { describe, expect, it } from 'vitest'
import { cleanLine, cleanLines, cleanSpoken, isBackchannel, looksEnglish } from '../src/shared/cleanRead'

const en = (s: string) => cleanLine(s, true)

describe('cleanLine: fillers (English)', () => {
  it('takes out um, uh, erm and hmm, with their commas', () => {
    expect(en("I'm just uh I'm going to bake it later for um")).toBe("I'm just I'm going to bake it later for")
    expect(en('Sure, um, we can water the plants.')).toBe('Sure, we can water the plants.')
    expect(en('Um, but the bus leaves at noon.')).toBe('But the bus leaves at noon.')
    expect(en('Erm hmm, okay.')).toBe('Okay.')
  })
  it('keeps the end of a sentence when the filler held it', () => {
    expect(en('That was the picnic, uh.')).toBe('That was the picnic.')
    expect(en('So um. We paint the fence.')).toBe('So. We paint the fence.')
  })
  it('takes out the longer sounds too: uhhh, ehh, mh', () => {
    expect(en('Uhhh, the plan is ehh fine, mh.')).toBe('The plan is fine.')
  })
  it('leaves nothing for a line of fillers only', () => {
    expect(en('Um.')).toBe('')
    expect(en('Uh, um...')).toBe('')
  })
  it('takes mm-hmm out of a line with content, but a line of only mm-hmm stays (the turn merge decides)', () => {
    expect(en('Mm-hmm, that works for me.')).toBe('That works for me.')
    expect(en('Mm-hmm.')).toBe('Mm-hmm.')
    expect(en('Is that the whole team? Mm-hmm.')).toBe('Is that the whole team? Mm-hmm.')
    expect(en('- So is that everyone, right? - Mm-hmm.')).toBe('- So is that everyone, right? - Mm-hmm.')
  })
  it('takes "you know" out only where it is set off as an aside', () => {
    expect(en('You know, the soup was fine.')).toBe('The soup was fine.')
    expect(en('The soup was, you know, fine.')).toBe('The soup was fine.')
    expect(en('Sure, you know, the dog sleeps.')).toBe('Sure, the dog sleeps.')
    expect(en('After lunch, you know, we left.')).toBe('After lunch, we left.')
    expect(en("We don't need, uh, another chair.")).toBe("We don't need another chair.")
    expect(en('Do you know, the baker on the corner?')).toBe('Do you know, the baker on the corner?')
    expect(en('You know what I mean.')).toBe('You know what I mean.')
    expect(en('It is the garden, you know? So yes.')).toBe('It is the garden. So yes.')
    expect(en('I think you know the answer.')).toBe('I think you know the answer.')
  })
  it('takes "like" out only between commas or opening a sentence with a comma', () => {
    expect(en('And, like, the kettle was red.')).toBe('And the kettle was red.')
    expect(en('Like, I was so confused.')).toBe('I was so confused.')
    expect(en('It looks like rain.')).toBe('It looks like rain.')
    expect(en('I like, honestly, both.')).toBe('I like, honestly, both.')
    expect(en("It's like, 5 of them.")).toBe("It's like, 5 of them.")
    expect(en('Like, five of them.')).toBe('Like, five of them.')
  })
  it('keeps a like that quotes someone, or that may carry on from the line before', () => {
    expect(en('And he was, like, wow.')).toBe('And he was, like, wow.')
    expect(en('like, wow, look at that.')).toBe('like, wow, look at that.')
  })
  it('never applies English fillers to another language', () => {
    expect(cleanLine('Um, das ist gut.', false)).toBe('Um, das ist gut.')
  })
  it('never touches quoted text', () => {
    expect(en('She said "um, I I don\'t know" and left.')).toBe('She said "um, I I don\'t know" and left.')
  })
})

describe('cleanLine: repeats', () => {
  it('collapses stuttered words and short phrases', () => {
    expect(en('I I think it rains.')).toBe('I think it rains.')
    expect(en('The the kettle is cold.')).toBe('The kettle is cold.')
    expect(en('we we we baked it')).toBe('we baked it')
    expect(en("I'm I'm reading both.")).toBe("I'm reading both.")
    expect(en('it was in the in the shed')).toBe('it was in the shed')
    expect(en('I think I think we can.')).toBe('I think we can.')
    expect(en('my uh my bike')).toBe('my bike')
  })
  it('keeps one no of "no no no"', () => {
    expect(en('No, no, no.')).toBe('No.')
    expect(en('no no no')).toBe('no')
  })
  it('keeps negations: "I don\'t know" never becomes "I know"', () => {
    expect(en("I don't know.")).toBe("I don't know.")
    expect(en("I don't don't know.")).toBe("I don't know.")
    expect(en('It is not not true.')).toBe('It is not not true.')
  })
  it('keeps doubles that are grammar', () => {
    expect(en('I think that that works.')).toBe('I think that that works.')
    expect(en('They had had enough.')).toBe('They had had enough.')
    expect(en('What it is is a puzzle.')).toBe('What it is is a puzzle.')
    expect(en('When you paint it, it dries.')).toBe('When you paint it, it dries.')
    expect(en('Look at this, this is new.')).toBe('Look at this, this is new.')
    expect(en('Ask where they are, are they home?')).toBe('Ask where they are, are they home?')
    expect(en('We walked over to the shop next to to buy bread.')).toBe('We walked over to the shop next to to buy bread.')
  })
  it('keeps numbers and names', () => {
    expect(en('Steps 1 1 2 3.')).toBe('Steps 1 1 2 3.')
    expect(en('one one two')).toBe('one one two')
    expect(en('Pip, Pip is the cat.')).toBe('Pip, Pip is the cat.')
  })
  it('keeps emphasis on words that carry meaning', () => {
    expect(en('That is really, really good.')).toBe('That is really, really good.')
    expect(en('Bad, bad weather.')).toBe('Bad, bad weather.')
    expect(en('It rolls over and over and stops.')).toBe('It rolls over and over and stops.')
    expect(en('It spins round and round and round.')).toBe('It spins round and round and round.')
    expect(en('We need this and this and this.')).toBe('We need this and this and this.')
    expect(en('Uh oh. The milk is gone.')).toBe('Uh oh. The milk is gone.')
  })
  it('in other languages collapses only clear stutters: three in a row, or a repeated phrase', () => {
    expect(cleanLine('ich ich ich glaube', false)).toBe('ich glaube')
    expect(cleanLine('in der in der Stadt', false)).toBe('in der Stadt')
    expect(cleanLine('Das, das ich meine', false)).toBe('Das, das ich meine')
    expect(cleanLine('die die', false)).toBe('die die')
  })
  it('never changes the other words', () => {
    const s = 'We planted the tomatoes, so you can pick them on Sunday.'
    expect(en(s)).toBe(s)
  })
})

describe('isBackchannel', () => {
  it('is a short line of only acknowledgment', () => {
    for (const s of ['Mm-hmm.', 'Yeah.', 'Right.', 'Yeah, yeah.', 'Okay, cool.', 'Uh-huh', 'Got it.']) expect(isBackchannel(s), s).toBe(true)
  })
  it('is never a line with content', () => {
    for (const s of ['Yeah, but the price is wrong.', 'No.', 'Yeah, Tuesday.', 'Right, 5.', 'Okay, so what next?', 'Right?']) expect(isBackchannel(s), s).toBe(false)
  })
})

describe('looksEnglish', () => {
  it('tells English from other languages by its common words', () => {
    expect(looksEnglish(['So I think we should take the train and then see what they say.'])).toBe(true)
    expect(looksEnglish(['Ich glaube, wir sollten heute noch mit dem Zug fahren.'])).toBe(false)
    expect(looksEnglish(['Creo que deberíamos tomar el tren hoy y luego ver qué dicen.'])).toBe(false)
  })
})

type L = { track: 'me' | 'them'; speaker: string | null; startMs: number; endMs: number; text: string }
const line = (track: L['track'], speaker: string | null, startMs: number, text: string, endMs = startMs + 2000): L => ({ track, speaker, startMs, endMs, text })

describe('cleanLines: turn merge', () => {
  it("drops the other side's backchannel inside a turn, so the turn reads as one", () => {
    const out = cleanLines([
      line('them', 'Ada', 0, 'So I baked two loaves,'),
      line('me', null, 1500, 'Mm-hmm.', 1800),
      line('them', 'Ada', 2100, 'and the second one burned.'),
    ], true)
    expect(out.map((l) => l.text)).toEqual(['So I baked two loaves,', 'and the second one burned.'])
    expect(out[0].startMs).toBe(0)
  })
  it('keeps a backchannel that answers a question', () => {
    const out = cleanLines([
      line('them', 'Ada', 0, 'Does Friday work for you?'),
      line('me', null, 2100, 'Yeah.'),
      line('them', 'Ada', 3000, 'Great, Friday it is.'),
    ], true)
    expect(out).toHaveLength(3)
  })
  it('never merges across an interjection with content', () => {
    const out = cleanLines([
      line('them', 'Ada', 0, 'The plan is ten seats,'),
      line('me', null, 2100, 'Yeah, but the price is wrong.'),
      line('them', 'Ada', 4500, 'we can talk about price.'),
    ], true)
    expect(out).toHaveLength(3)
  })
  it('keeps a backchannel when the turn does not carry on', () => {
    const out = cleanLines([
      line('them', 'Ada', 0, 'I fixed the gate.'),
      line('me', null, 2100, 'Nice.'),
      line('them', 'Bo', 3000, 'I painted it too.'),
    ], true)
    expect(out).toHaveLength(3)
  })
  it('drops lines left empty by cleaning, and keeps everything else as it came', () => {
    const lines = [line('them', 'Ada', 0, 'Um.'), line('them', 'Ada', 2000, 'Uh I I think so.')]
    const out = cleanLines(lines, true)
    expect(out.map((l) => l.text)).toEqual(['I think so.'])
    expect(lines[1].text).toBe('Uh I I think so.')
  })
  it('gives back the same line when nothing changed', () => {
    const l = line('me', null, 0, 'All good here.')
    expect(cleanLines([l], true)[0]).toBe(l)
  })
})

describe('cleanSpoken: one piece of speech (dictation)', () => {
  it('cleans English the way a transcript reads', () => {
    expect(cleanSpoken('Um, I I think we can ship it.')).toBe('I think we can ship it.')
  })
  it('keeps line breaks and spacing, and gives the text back as it was when nothing is clutter', () => {
    expect(cleanSpoken('First line,  two spaces.\nSecond line.')).toBe('First line,  two spaces.\nSecond line.')
    expect(cleanSpoken('Um, first line.\n\nSecond uh line.', true)).toBe('First line.\n\nSecond line.')
  })
  it('takes English fillers out of a short dictation when the spoken language is English', () => {
    expect(cleanSpoken('Um, sounds good.')).toBe('Um, sounds good.')
    expect(cleanSpoken('Um, sounds good.', true)).toBe('Sounds good.')
  })
  it('leaves another language\'s words alone: um is a word in German', () => {
    expect(cleanSpoken('Wir treffen uns um drei Uhr.')).toBe('Wir treffen uns um drei Uhr.')
  })
})
