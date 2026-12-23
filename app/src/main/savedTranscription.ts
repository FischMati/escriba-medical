import type { Store } from './store'
import { isPhoneDraft, phoneDraftReplaced, phoneLanguage } from './companion/phoneImport'
import type { Track } from './capture'
import type { RecordedOptions } from './asr'
import type { TranscriptionState } from '../shared/transcription'
import { whisperLanguage, type Spoken } from '../shared/spoken'
import { previousSpeaker } from '../shared/transcriptReplacement'
import { soundStart } from '../escriba/splitAudio'

/** One queue for uploaded audio and saved recordings. Stopping never deletes either. */
export function createSavedTranscriptions(d: {
  store: Store; ready: () => boolean; recording: () => boolean
  /** its live transcript is still being finished: reading the saved recording now would race it (#127) */
  live?: (id: string) => boolean
  tracks: (id: string) => Promise<Partial<Record<Track,AsyncIterable<Float32Array>>>>
  transcribe: (id: string, tracks: Partial<Record<Track,AsyncIterable<Float32Array>>>, options: RecordedOptions) => Promise<boolean>
  draft?: (id:string) => void
  changed: (id: string,replaced?:boolean) => void; summarize: (id: string) => void
  /** a recording's transcript is whole (new, or put in place of the old one): whether or not a summary follows */
  transcribed?: (id: string) => void
  /** The transcript is complete, but the summary is manual or already saved. */
  titleOnly?: (id: string) => void
}) {
  let running: { id:string; abort:AbortController; stopped:boolean; recognitionFailed:boolean } | undefined
  let draining=false, quitting=false
  let drained: Promise<void> = Promise.resolve()
  const set=(id:string,state:TranscriptionState)=>{if(d.store.meeting(id)){d.store.updateMeeting(id,{transcriptionState:state,...(state==='queued'||state==='waiting-recording'||state==='error'?{transcriptionPending:true}:{})});d.changed(id)}}
  const stopped=(id:string)=>{if(d.store.meeting(id)?.transcriptionAgain){d.store.cancelTranscriptionReplacement(id);d.draft?.(id);d.changed(id)}else set(id,'stopped')}
  const pump=async()=>{
    if(draining||quitting)return
    draining=true
    let finish!: () => void
    drained=new Promise<void>(resolve=>{finish=resolve})
    /** a meeting held back only by its live transcript: waiting for it is not progress to reschedule on */
    let heldByLive=false
    try {
      // Keep live writes untouched until the recorder and its last words have settled.
      for (const meeting of d.store.languageRereads()) {
        if (d.live?.(meeting.id)) { heldByLive=true; continue }
        d.store.beginTranscriptionReplacement(meeting.id)
        d.store.updateMeeting(meeting.id,{transcriptionPending:true,transcriptionState:'queued'})
        d.changed(meeting.id)
      }
      // a waiting label on a meeting whose transcript got done some other way would stay up for good (#127)
      for(const id of d.store.clearFinishedTranscriptionStates())d.changed(id)
      for(const meeting of d.store.untranscribedMeetings()) {
        if(quitting)break
        const id=meeting.id
        const current=d.store.meeting(id)
        if(!current||current.trashedAt!=null||['manual','stopped','error','preparing','done'].includes(current.transcriptionState??''))continue
        if(d.live?.(id)){heldByLive=true;continue}
        if(d.recording()){set(id,'waiting-recording');continue}
        if(!d.ready()){set(id,'waiting-model');continue}
        const job={id,abort:new AbortController(),stopped:false,recognitionFailed:false};running=job;set(id,'transcribing')
        let draftFailed=false
        try {
          const {tracks,startMs}=soundStart(await d.tracks(id))
          if(!Object.keys(tracks).length)throw new Error('No saved audio')
          if(!meeting.transcriptionAgain)d.store.retryAsrCleanup(id)
          const segments=meeting.transcriptionAgain?d.store.transcriptionDraft(id):d.store.segments(id,{hidden:true})
          const fromMs:Partial<Record<Track,number>>={}
          for(const segment of segments)fromMs[segment.track]=Math.max(fromMs[segment.track]??0,segment.endMs)
          // An explicit re-read keeps its chosen language, including Auto, across waits and restarts.
          const language=current.transcriptionSpoken ? whisperLanguage(current.transcriptionSpoken) ?? null : phoneLanguage(current)
          // Names given by hand stay with their voice. A migrated recording keeps every voice in the microphone's file.
          // A line told apart between two voices carries both names, and nobody is called that.
          const before=meeting.transcriptionAgain?d.store.segments(id).map(line=>({...line,track:tracks.them?line.track:'me',speaker:line.speaker?.includes(' / ')?null:line.speaker})):[]
          // The engine can catch a write error and still deliver later chunks.
          // Keep the last durable cursor before that gap, including on shutdown.
          const save: RecordedOptions['save'] = meeting.transcriptionAgain ? segs => {
            if(draftFailed || job.recognitionFailed)throw new Error('Incomplete draft write')
            try { d.store.addTranscriptionDraft(id,segs.map(line=>({...line,speaker:previousSpeaker(before,line.track,line.startMs,line.endMs)??line.speaker}))) }
            catch(error){ draftFailed=true; throw error }
            d.draft?.(id)
          } : undefined
          let complete=false,heard=current.language
          try { complete=await d.transcribe(id,tracks,{signal:job.abort.signal,fromMs,...(language!==undefined?{language}:{}),...(save?{save}:{})}) }
          finally {
            // The engine saves the language it heard even when it stops early: that is the draft's, not the transcript's still in place.
            if(meeting.transcriptionAgain){heard=d.store.meeting(id)?.language??null;d.store.updateMeeting(id,{language:current.language})}
          }
          if(draftFailed || job.recognitionFailed)throw new Error('Incomplete draft write')
          if(!d.store.meeting(id)||d.store.meeting(id)?.trashedAt!=null)continue
          if(job.abort.signal.aborted){if(job.stopped)stopped(id);else set(id,d.recording()?'waiting-recording':'queued');continue}
          if(!complete)throw new Error('Saved transcription incomplete')
          if(meeting.transcriptionAgain&&!d.store.transcriptionDraft(id).some(line=>!line.hidden&&line.text.trim())){d.store.cancelTranscriptionReplacement(id);d.changed(id);continue}
          if(meeting.transcriptionAgain){d.store.commitTranscriptionDraft(id,startMs());d.store.updateMeeting(id,{language:heard})}
          else d.store.updateMeeting(id,{transcriptionPending:false,transcriptionDeferred:false,transcriptionState:'done'})
          d.changed(id,!!meeting.transcriptionAgain)
          d.transcribed?.(id)
          // Replacing a transcript must not overwrite an existing or edited summary. Completing one adds words that a
          // summary from before does not have.
          // a phone recording's draft notes are rewritten once, by this computer's notes model
          const phoneDraft=isPhoneDraft(d.store.meeting(id))
          if(phoneDraft)phoneDraftReplaced(d.store,id)
          if(!meeting.summaryManual && (phoneDraft||(!meeting.transcriptionAgain && (meeting.transcriptionDeferred||!d.store.notes(id).edited))||!d.store.notes(id).enhanced?.trim()))d.summarize(id)
          else d.titleOnly?.(id)
        } catch(error) {
          // A failed replacement can contain lines AFTER a gap. Resuming from
          // the last draft row would silently lose the missing words. The
          // original transcript stays visible while the draft is rebuilt.
          const interrupted=job.abort.signal.aborted && !draftFailed && !job.recognitionFailed
          if(d.store.meeting(id)) {
            if(job.stopped)stopped(id)
            else {
              // Persist 'error' first. If cleanup also fails, start() must
              // discard the bad draft before it can queue another attempt.
              set(id,interrupted?'queued':'error')
              if(meeting.transcriptionAgain && !interrupted) {
                try { d.store.clearTranscriptionDraft(id); d.draft?.(id) }
                catch(cleanup){ console.error('Could not clear failed draft',id,cleanup) }
              }
            }
          }
          if(!job.abort.signal.aborted)console.error('Saved transcription failed',id,error)
        } finally { if(running===job)running=undefined }
      }
    } finally {draining=false;finish();if(!quitting&&!heldByLive&&!d.recording()&&d.ready()&&d.store.untranscribedMeetings().some(m=>m.transcriptionState==='queued'))queueMicrotask(()=>void pump())}
  }
  return {
    async start(id:string,again=false,spoken?:Spoken) {
      const meeting=d.store.meeting(id)
      if(quitting||!meeting||meeting.trashedAt!=null||running?.id===id||meeting.state==='prepared')return false
      if(spoken!==undefined) {
        if(!again)return false
        d.store.updateMeeting(id,{transcriptionSpoken:spoken})
        if(meeting.state==='recording'||d.live?.(id)){d.changed(id);void pump();return true}
      } else if(meeting.state==='recording')return false
      if(again || (meeting.transcriptionAgain && meeting.transcriptionState==='error')) {
        d.store.beginTranscriptionReplacement(id)
        d.draft?.(id)
      }
      d.store.updateMeeting(id,{transcriptionPending:true,transcriptionState:'queued'});d.changed(id);void pump();return true
    },
    stop(id:string) {
      const meeting=d.store.meeting(id)
      if(!meeting||!meeting.transcriptionPending||meeting.state==='recording')return
      if(running?.id===id){running.stopped=true;running.abort.abort();return}
      stopped(id)
    },
    // A failed chunk can be followed by successful chunks before the lock.
    // Don't let a cancellation hide that failure and bless a partial draft.
    recognitionFailed(){if(running?.id && d.store.meeting(running.id)?.transcriptionAgain)running.recognitionFailed=true},
    /** Resolves once the reading under way has let go of its audio. */
    pause(){running?.abort.abort();return drained},
    shutdown(){quitting=true;running?.abort.abort();return drained},
    resume(){quitting=false;void pump()},
    pump,
    owns:(id:string)=>running?.id===id,
  }
}
