import { matchingEmailAttendee, personEmail } from '../../shared/people'
import type { Store } from '../store'
import type { hookCallNames } from './index'

type CallStore = Parameters<typeof hookCallNames>[0]['store']

/** Use the shared reader with Medical's rules for the local transcript and invitees. */
export function medicalCallStore(store: CallStore & Pick<Store, 'hasPersonDisplayName'>): CallStore {
  return {
    meeting: id => store.meeting(id),
    segments: (id, options) => store.segments(id, options),
    setSegmentSpeakers: lines => store.setSegmentSpeakers(lines),
    recordingSpeakers(id) {
      const samples = store.recordingSpeakers(id)
      if (!samples.length) return samples
      // The live close excludes the calendar owner's email. Core's savedNames
      // only knows the device names, so restore the same identity on read.
      const owner = personEmail(store.meeting(id)?.ownEmail ?? '')
      if (!owner) return samples
      const isOwner = (name: string) => personEmail(name) === owner
      return samples.map(sample => {
        if (sample.me || !(sample.participants.some(isOwner) || sample.speaking.some(isOwner))) return sample
        return { ...sample, me: owner }
      })
    },
    saveRecordingSpeakers(id, samples) {
      // After live ASR settles, a gap can still need a pass over the saved audio.
      // Keep its call timeline until savedTranscription clears it on success.
      const meeting = store.meeting(id)
      if (!meeting?.transcriptionDeferred && !meeting?.transcriptionPending) return
      store.saveRecordingSpeakers(id, samples.map(({ unmuted, ...sample }) => sample))
    },
    updateMeeting(id, patch) {
      const meeting = store.meeting(id)
      if (!meeting || !patch.attendees) return store.updateMeeting(id, patch)
      // The reader appends names to the original attendees. Medical matches them
      // here because its store leaves an explicitly edited display name intact.
      const attendees = [...meeting.attendees]
      const candidates = attendees.filter(a => a.email && personEmail(a.email) !== personEmail(meeting.ownEmail ?? '') && !store.hasPersonDisplayName(a.email))
      const claimed = new Set<string>()
      for (const person of patch.attendees.slice(attendees.length)) {
        // An earlier match must never make an ambiguous name appear unique.
        const match = matchingEmailAttendee(person.name, candidates)
        if (match?.email && !claimed.has(personEmail(match.email))) {
          attendees[attendees.indexOf(match)] = { ...match, name: person.name }
          claimed.add(personEmail(match.email))
        } else attendees.push(person)
      }
      store.updateMeeting(id, { ...patch, attendees })
    },
  }
}
