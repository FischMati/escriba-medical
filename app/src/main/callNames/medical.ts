import { personEmail } from '../../shared/people'
import type { hookCallNames } from './index'

type CallStore = Parameters<typeof hookCallNames>[0]['store']

/** Use the shared reader with Medical's rules for the local transcript. */
export function medicalCallStore(store: CallStore): CallStore {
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
    // the store itself puts a name from the call on the invitee it can only be
    updateMeeting: (id, patch) => store.updateMeeting(id, patch),
  }
}
