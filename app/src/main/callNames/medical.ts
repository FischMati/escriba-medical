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
    recordingSpeakers: id => store.recordingSpeakers(id),
    saveRecordingSpeakers(id, samples) {
      // Live lines get their names directly. A deferred transcript needs the timeline,
      // but never Zoom's list of open microphones for Work's later voices pass.
      if (!store.meeting(id)?.transcriptionDeferred) return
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
