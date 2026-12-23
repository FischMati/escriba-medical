import { CaptureActivity } from '../escriba-work/audioScribe/captureActivity'
import { onCaptureStart, onRecordingEvent } from './capture'
import { createKeepAwake } from './keepAwake'
import { activeMeeting, onMeetingStart, onMeetingStop, resumeMeeting, stopMeeting } from './meeting'
import type { Meeting, Segment, Store } from './store'

/** Record into a stopped meeting again. Its saved recording is read on from its last line, so live lines after a stretch
 * that still has none would skip it for good: then the new part is read together with that stretch once this ends. */
export function continueMeeting(store: Store, id: string, append: Parameters<typeof resumeMeeting>[1]) {
  if (store.meeting(id)?.transcriptionPending) store.updateMeeting(id, { transcriptionDeferred: true })
  return resumeMeeting(id, append)
}

/** The recorder can restart within a meeting. Each new helper owns a fresh clock,
 * while the sleep blocker belongs to the whole recording, including pauses.
 * later: the person chose to transcribe after the call. */
export function hookRecordingContinuity(blocker: Parameters<typeof createKeepAwake>[0], now = Date.now, later = () => true) {
  const keepAwake = createKeepAwake(blocker)
  /** said: when the last phrase was heard */
  let current: { id: string; activity: CaptureActivity; said: number } | undefined
  /** live transcription failed or waits (continueMeeting): that no phrases come says nothing about the people in it */
  let unread = false
  const offStart = onMeetingStart(keepAwake.started)
  const offStop = onMeetingStop(() => {
    current = undefined
    unread = false
    keepAwake.stopped()
  })
  const offCapture = onCaptureStart((capture, id) => {
    const meeting = activeMeeting()
    // Work only has an activity clock for live transcription. A deferred
    // recording still has a sleep blocker and can end with its call window.
    if (meeting?.id !== id || (meeting.transcriptionDeferred && later())) return
    if (meeting.transcriptionDeferred) unread = true
    const activity = new CaptureActivity(now())
    current = { id, activity, said: now() }
    capture.on('pcm', (track, _ms, samples) => {
      if (current?.activity === activity) activity.push(track, samples, now())
    })
    capture.on('mic-boundary', ack => activity.mute(ack.muted))
    capture.on('ended', () => {
      if (current?.activity === activity) current = undefined
    })
  })
  const offEvent = onRecordingEvent(event => {
    if (event.t === 'warn' && ['no-speech-model', 'live-paused', 'transcribe-failed'].includes(event.code)) unread = true
    if (event.t !== 'paused' || event.meetingId !== current?.id) return
    current.activity.pause(event.paused, now())
    current.said = event.paused ? Infinity : now()
  })

  return {
    silentMs: () => current?.activity.silentMs(now()) ?? 0,
    inactiveMs: () => current?.activity.inactiveMs(now()) ?? 0,
    /** 0 while no phrase can come: paused, transcribed after the call, or not transcribed for now */
    conversationIdleMs: () => unread ? 0 : Math.max(0, now() - (current?.said ?? Infinity)),
    transcript(line: Pick<Segment, 'meetingId' | 'text' | 'hidden' | 'echoConfident'>) {
      if (current?.id !== line.meetingId || line.hidden || line.echoConfident || !line.text.trim()) return
      current.activity.transcript(now())
      current.said = Math.max(current.said, now())
    },
    suspend(callEnded: (id: string) => void, say: (m: Meeting) => void) {
      const m = activeMeeting()
      if (!m) return
      console.info(`CALL suspend-stop meeting=${m.id} app=${m.app ?? 'none'}`)
      try { callEnded(m.id) } catch { console.warn('CALL suspend-stop could not notify the recording widget') }
      stopMeeting(m.id, 'recorder')
      say(m)
    },
    dispose() {
      offStart(); offStop(); offCapture(); offEvent()
      current = undefined
      keepAwake.stopped()
    },
  }
}
