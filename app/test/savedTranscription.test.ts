import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {openStore,type Store} from '../src/main/store'
import {createSavedTranscriptions} from '../src/main/savedTranscription'
import {feedRecording} from '../src/main/yogurt/backfill'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {renderToStaticMarkup} from 'react-dom/server'
import {noteTranscriptNotice,TranscriptionNotice} from '../src/renderer/src/components/Transcription'
let store:Store,model=true,recording=false
const transcribe=vi.fn(),summarize=vi.fn(),changed=vi.fn()
let jobs:ReturnType<typeof createSavedTranscriptions>
const line=(id:string,start=0,end=100,text='A sample line')=>({meetingId:id,track:'them' as const,startMs:start,endMs:end,text,speaker:null})
const note=()=>store.createMeeting({title:'Planning',startedAt:100,endedAt:200,state:'stopped',attendees:[],eventId:null,app:null})
const make=()=>createSavedTranscriptions({store,ready:()=>model,recording:()=>recording,tracks:async()=>({them:(async function*(){yield new Float32Array(1600)})()}),transcribe,summarize,changed})
beforeEach(()=>{store=openStore(':memory:');model=true;recording=false;vi.resetAllMocks();transcribe.mockResolvedValue(true);jobs=make()})
afterEach(async()=>{jobs.shutdown();await vi.waitFor(()=>expect(store.meetings({limit:20}).some(m=>jobs.owns(m.id))).toBe(false));store.close()})
it('stops without deleting lines, continues at their saved boundary, and summarizes only on completion',async()=>{
 const id=note().id
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{store.addSegments([line(id)]);return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(false),{once:true}))})
 await jobs.start(id);await vi.waitFor(()=>expect(store.segments(id)).toHaveLength(1));jobs.stop(id)
 await vi.waitFor(()=>expect(jobs.owns(id)).toBe(false))
 expect(store.meeting(id)).toMatchObject({transcriptionState:'stopped',transcriptionPending:true});expect(summarize).not.toHaveBeenCalled()
 await jobs.pump();expect(transcribe).toHaveBeenCalledTimes(1)
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{expect(options.fromMs).toEqual({them:100});store.addSegments([line(id,100,200,'Next line')]);return true})
 await jobs.start(id);await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
 expect(store.segments(id).map(s=>s.text)).toEqual(['A sample line','Next line']);expect(summarize).toHaveBeenCalledExactlyOnceWith(id)
})
it('stages a replacement durably and keeps the old transcript and summary through quit and restart',async()=>{
 const id=note().id;store.addSegments([line(id,0,300,'Original words')]);store.db.prepare('INSERT INTO notes (meeting_id,mine,enhanced) VALUES (?,?,?)').run(id,'','Edited summary')
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{options.save([line(id,0,100,'Replacement start')]);return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(false),{once:true}))})
 await jobs.start(id,true);await vi.waitFor(()=>expect(store.transcriptionDraft(id)).toHaveLength(1));jobs.shutdown();await vi.waitFor(()=>expect(jobs.owns(id)).toBe(false))
 expect(store.segments(id)[0].text).toBe('Original words');expect(store.notes(id).enhanced).toBe('Edited summary')
 jobs=make();expect(transcribe).toHaveBeenCalledTimes(1)
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{expect(options.fromMs).toEqual({them:100});options.save([line(id,100,200,'Replacement end')]);return true})
 await jobs.start(id);await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
 expect(store.segments(id).map(s=>s.text)).toEqual(['Replacement start','Replacement end']);expect(store.transcriptionDraft(id)).toEqual([])
 expect(store.notes(id).enhanced).toBe('Edited summary');expect(summarize).not.toHaveBeenCalled()
})
it('waits for the model, yields to a recording and resumes without clearing partial lines',async()=>{
 const id=note().id;model=false;await jobs.start(id);expect(store.meeting(id)?.transcriptionState).toBe('waiting-model');expect(transcribe).not.toHaveBeenCalled()
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{store.addSegments([line(id)]);return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(false),{once:true}))})
 model=true;jobs.resume();await vi.waitFor(()=>expect(store.segments(id)).toHaveLength(1));recording=true;jobs.pause();await vi.waitFor(()=>expect(jobs.owns(id)).toBe(false))
 expect(store.meeting(id)?.transcriptionPending).toBe(true);expect(store.segments(id)).toHaveLength(1)
 recording=false;jobs.resume();await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'));expect(transcribe.mock.calls.at(-1)?.[2].fromMs).toEqual({them:100})
})
it('leaves failures retryable and never writes a summary from a failed partial result',async()=>{
 const id=note().id;transcribe.mockResolvedValueOnce(false);await jobs.start(id);await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('error'))
 expect(summarize).not.toHaveBeenCalled();await jobs.pump();expect(transcribe).toHaveBeenCalledTimes(1)
 await jobs.start(id);await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
})
it('uses the same queue for an existing empty recording and an upload and runs one at a time',async()=>{
 const first=note().id,second=note().id;store.db.prepare('UPDATE meetings SET source=? WHERE id=?').run('audio-file',second)
 let release:()=>void=()=>{}
 transcribe.mockImplementationOnce(()=>new Promise<boolean>(resolve=>{release=()=>resolve(true)}))
 await jobs.start(first);await vi.waitFor(()=>expect(transcribe).toHaveBeenCalledOnce());await jobs.start(second);expect(transcribe).toHaveBeenCalledOnce()
 release();await vi.waitFor(()=>expect(store.meeting(second)?.transcriptionState).toBe('done'));expect(transcribe).toHaveBeenCalledTimes(2)
})
it('skips already persisted audio with absolute timestamps, including a partial input piece',async()=>{
 const push=vi.fn();const samples=new Float32Array(3200).map((_,i)=>i)
 expect(await feedRecording({tracks:{them:(async function*(){yield samples})()},fromMs:{them:150},push,backlogMs:()=>0})).toBe(200)
 expect(push).toHaveBeenCalledOnce();expect(push.mock.calls[0][1]).toBe(150);expect(push.mock.calls[0][2]).toHaveLength(800);expect(push.mock.calls[0][2][0]).toBe(2400)
})

it('cancelling a complete replacement restores the original without a stopped or pending state',async()=>{
 const id=note().id;store.addSegments([line(id,0,300,'Original')]);store.setNotes(id,{enhanced:'Saved summary'})
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{options.save([line(id,0,100,'Draft')]);return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(false),{once:true}))})
 await jobs.start(id,true);await vi.waitFor(()=>expect(store.transcriptionDraft(id)).toHaveLength(1));jobs.stop(id);await vi.waitFor(()=>expect(jobs.owns(id)).toBe(false))
 expect(store.meeting(id)).toMatchObject({transcriptionState:'done'});expect(store.meeting(id)?.transcriptionPending).not.toBe(true);expect(store.meeting(id)?.transcriptionAgain).not.toBe(true)
 expect(store.transcriptionDraft(id)).toEqual([]);expect(store.segments(id).map(l=>l.text)).toEqual(['Original']);expect(store.notes(id).enhanced).toBe('Saved summary')
 await jobs.pump();expect(transcribe).toHaveBeenCalledOnce();expect(summarize).not.toHaveBeenCalled()
})
it('cancelling a queued replacement also restores whether the original was partial',async()=>{
 const id=note().id;store.addSegments([line(id)]);store.updateMeeting(id,{transcriptionPending:true});model=false
 await jobs.start(id,true);jobs.stop(id)
 expect(store.meeting(id)).toMatchObject({transcriptionState:'stopped',transcriptionPending:true});expect(store.meeting(id)?.transcriptionAgain).not.toBe(true)
})

it('retains a complete original when a replacement finishes without usable words',async()=>{
 const id=note().id;store.addSegments([line(id,0,300,'Original')]);await jobs.start(id,true)
 await vi.waitFor(()=>expect(jobs.owns(id)).toBe(false));expect(store.segments(id).map(l=>l.text)).toEqual(['Original']);expect(store.meeting(id)?.transcriptionAgain).not.toBe(true);expect(summarize).not.toHaveBeenCalled()
})

it('rewrites the notes of a phone recording once its transcript is replaced, then never again over them',async()=>{
 const id=note().id;store.addSegments([line(id,0,300,'Phone line')]);store.setNotes(id,{enhanced:'Phone draft'});store.updateMeeting(id,{sourceId:`phone-draft:${id}`})
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{options.save([line(id,0,300,'Computer line')]);return true})
 await jobs.start(id,true);await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
 expect(store.segments(id).map(s=>s.text)).toEqual(['Computer line']);expect(summarize).toHaveBeenCalledExactlyOnceWith(id)
 expect(store.meeting(id)?.sourceId).toBe(`phone:${id}`)
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{options.save([line(id,0,300,'Again')]);return true})
 await jobs.start(id,true);await vi.waitFor(()=>expect(store.segments(id)[0]?.text).toBe('Again'));expect(summarize).toHaveBeenCalledOnce()
})

it("a phone recording is transcribed in the language the phone said it was spoken in; other meetings follow the setting", async () => {
 const phone=note().id;store.updateMeeting(phone,{language:'german',sourceId:`phone:${phone}`})
 const other=note().id;store.updateMeeting(other,{language:'french'})
 await jobs.start(phone);await vi.waitFor(()=>expect(store.meeting(phone)?.transcriptionState).toBe('done'))
 await jobs.start(other);await vi.waitFor(()=>expect(store.meeting(other)?.transcriptionState).toBe('done'))
 expect(transcribe.mock.calls[0][2].language).toBe('de')
 expect(transcribe.mock.calls[1][2].language).toBeUndefined()
})

it('leaves a meeting alone while its live transcript is still being finished (#127)',async()=>{
 const id=note().id;store.updateMeeting(id,{transcriptionPending:true});let live=true
 jobs=createSavedTranscriptions({store,ready:()=>model,recording:()=>recording,live:()=>live,tracks:async()=>({them:(async function*(){yield new Float32Array(1600)})()}),transcribe,summarize,changed})
 recording=true;await jobs.pump();recording=false;await jobs.pump()
 expect(transcribe).not.toHaveBeenCalled();expect(store.meeting(id)?.transcriptionState).toBeUndefined()
 live=false;await jobs.pump();await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
})
it('clears a waiting label left on a meeting whose transcript is already done (#127)',async()=>{
 const id=note().id;store.updateMeeting(id,{state:'done',transcriptionPending:false,transcriptionState:'waiting-recording'})
 const upload=note().id;store.db.prepare('UPDATE meetings SET source=? WHERE id=?').run('audio-file',upload);store.updateMeeting(upload,{transcriptionPending:false,transcriptionState:'preparing'})
 await jobs.pump()
 expect(store.meeting(id)?.transcriptionState).toBeUndefined();expect(changed).toHaveBeenCalledWith(id)
 expect(store.meeting(upload)?.transcriptionState).toBe('preparing')
})


it('does not spin while a live transcript is the only thing holding a queued meeting',async()=>{
  const id=note().id
  store.updateMeeting(id,{transcriptionPending:true,transcriptionState:'queued'})
  const spy=vi.spyOn(store,'untranscribedMeetings')
  const local=createSavedTranscriptions({store,ready:()=>true,recording:()=>false,live:()=>true,
    tracks:async()=>({them:(async function*(){yield new Float32Array(1600)})()}),transcribe,summarize,changed})
  await local.pump()
  await new Promise(r=>setTimeout(r,30))
  expect(transcribe).not.toHaveBeenCalled()
  expect(spy.mock.calls.length).toBeLessThanOrEqual(2)
  local.shutdown()
})

describe('a live transcript cut off by a quit or crash',()=>{
 let dir:string,db:Store
 const meeting=(daysAgo:number)=>{const startedAt=Date.now()-daysAgo*86_400_000;return db.createMeeting({title:'Standup',startedAt,endedAt:startedAt+100,state:'recording',attendees:[],eventId:null,app:null}).id}
 /** the next launch, as main/index.ts does it: the store opened again, interrupted work marked, then the saved queue */
 const launch=(o:{tracks?:()=>Promise<Record<string,AsyncIterable<Float32Array>>>}={})=>{
  db.close();db=openStore(join(dir,'y.db'));db.markInterrupted()
  return createSavedTranscriptions({store:db,ready:()=>model,recording:()=>recording,live:()=>false,tracks:o.tracks??(async()=>({them:(async function*(){yield new Float32Array(1600)})()})),transcribe,summarize,changed})
 }
 beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'yogurt-resume-'));db=openStore(join(dir,'y.db'))})
 afterEach(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 it('is finished once from where its lines end, after the recording in progress, and summarized from the whole of it',async()=>{
  // as a quit leaves it: some lines, still pending, no job; and an earlier one the person stopped
  const cut=meeting(2);db.updateMeeting(cut,{transcriptionPending:true});db.addSegments([line(cut,0,100,'Before the quit')])
  const kept=meeting(3);db.updateMeeting(kept,{transcriptionPending:true,transcriptionState:'stopped'});db.addSegments([line(kept)])
  const jobs=launch()
  try {
   // queued at once, so its summary waits for the whole transcript and the note says Transcribing… with Stop
   expect(db.meeting(cut)).toMatchObject({state:'stopped',transcriptionState:'queued'})
   recording=true;await Promise.all([jobs.pump(),jobs.pump()])
   expect(transcribe).not.toHaveBeenCalled();expect(db.meeting(cut)?.transcriptionState).toBe('waiting-recording')
   let release=()=>{}
   transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{expect(options.fromMs).toEqual({them:100});await new Promise<void>(r=>{release=r});db.addSegments([line(cut,100,200,'After the restart')]);return true})
   recording=false;jobs.resume();await vi.waitFor(()=>expect(jobs.owns(cut)).toBe(true))
   await Promise.all([jobs.pump(),jobs.start(cut)]);release()
   await vi.waitFor(()=>expect(db.meeting(cut)?.transcriptionState).toBe('done'));await jobs.pump()
   expect(transcribe).toHaveBeenCalledOnce();expect(transcribe.mock.calls[0][0]).toBe(cut)
   expect(db.segments(cut).map(l=>l.text)).toEqual(['Before the quit','After the restart']);expect(summarize).toHaveBeenCalledExactlyOnceWith(cut)
   expect(db.meeting(kept)).toMatchObject({transcriptionState:'stopped',transcriptionPending:true})
  } finally {jobs.shutdown()}
 })
 it('one the person stopped stays stopped across restarts',async()=>{
  const id=meeting(1);db.updateMeeting(id,{state:'stopped',transcriptionPending:true,transcriptionState:'stopped'});db.addSegments([line(id)])
  for(let i=0;i<2;i++){const jobs=launch();await jobs.pump();jobs.shutdown()}
  expect(transcribe).not.toHaveBeenCalled();expect(db.meeting(id)).toMatchObject({transcriptionState:'stopped',transcriptionPending:true})
 })
 it('with its audio gone, lands in the error state once instead of trying on every launch',async()=>{
  const id=meeting(1);db.updateMeeting(id,{transcriptionPending:true});db.addSegments([line(id)])
  const tracks=vi.fn(async()=>({}))
  const quiet=vi.spyOn(console,'error').mockImplementation(()=>{})
  try {
   for(let i=0;i<2;i++){const jobs=launch({tracks});await jobs.pump();await jobs.pump();jobs.shutdown()}
  } finally {quiet.mockRestore()}
  expect(tracks).toHaveBeenCalledOnce();expect(transcribe).not.toHaveBeenCalled()
  expect(db.meeting(id)).toMatchObject({transcriptionState:'error',transcriptionPending:true})
 })
 it("finishes only last week's on its own; an older one is stopped once, offers Continue and never runs by itself (Y690b)",async()=>{
  const recent=meeting(2),old=meeting(10),silent=meeting(30)
  for(const id of [recent,old,silent])db.updateMeeting(id,{transcriptionPending:true})
  db.addSegments([line(recent,0,100,'Recent words'),line(old,0,100,'Old words')])
  // silent: no lines, as a meeting recorded before transcripts were tracked is marked (#30); not a cut-off live
  // transcript, so it is still transcribed once whatever its age
  transcribe.mockImplementation(async(id,_tracks,options)=>{if(id===recent)expect(options.fromMs).toEqual({them:100});return true})
  for(const restart of [1,2]){
   const jobs=launch()
   if(restart===1)expect([recent,old,silent].map(id=>db.meeting(id)?.transcriptionState)).toEqual(['queued','stopped',undefined])
   await jobs.pump();await jobs.pump();jobs.shutdown()
  }
  expect(transcribe.mock.calls.map(c=>c[0])).toEqual([silent,recent])
  expect(summarize.mock.calls.filter(c=>c[0]===recent)).toHaveLength(1)
  expect(db.meeting(old)).toMatchObject({transcriptionState:'stopped',transcriptionPending:true})
  const notice=noteTranscriptNotice(db.meeting(old)!,{recording:false,hasAudio:true,hasTranscript:true,run:()=>{},upload:()=>{}})!
  const html=renderToStaticMarkup(TranscriptionNotice({notice,centered:false,hasLines:true}))
  expect(html).toContain('Transcription stopped.');expect(html).toContain('Continue transcription</button>')
 })
})

it.each(['ja','multi'] as const)('waits for recording and live words, then replaces once in the confirmed language (%s)',async spoken=>{
 const id=note().id;store.updateMeeting(id,{state:'recording',transcriptionPending:true});store.addSegments([line(id,0,300,'Original')]);store.setNotes(id,{enhanced:'Edited summary',edited:true})
 let live=true
 jobs=createSavedTranscriptions({store,ready:()=>model,recording:()=>recording,live:()=>live,tracks:async()=>({them:(async function*(){yield new Float32Array(1600)})()}),transcribe,summarize,changed})
 recording=true
 expect(await jobs.start(id,true,spoken)).toBe(true)
 expect(store.meeting(id)?.transcriptionAgain).not.toBe(true)
 expect(store.segments(id)[0].text).toBe('Original');expect(transcribe).not.toHaveBeenCalled()
 store.updateMeeting(id,{state:'stopped'});recording=false;await jobs.pump()
 expect(transcribe).not.toHaveBeenCalled()
 // The live pipeline finishes its last words and clears its own pending flag.
 store.addSegments([line(id,300,400,'Last live words')]);store.updateMeeting(id,{transcriptionPending:false});live=false
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{expect(options.fromMs).toEqual({});expect(options.language).toBe(spoken==='multi'?null:'ja');options.save([line(id,0,400,'Replacement')]);return true})
 await jobs.pump();await jobs.pump()
 expect(transcribe).toHaveBeenCalledOnce();expect(store.segments(id).map(s=>s.text)).toEqual(['Replacement'])
 expect(store.meeting(id)?.transcriptionSpoken).toBeUndefined();expect(store.notes(id).enhanced).toBe('Edited summary');expect(summarize).not.toHaveBeenCalled()
})
it('retains the explicit language on restart and retry, overriding an imported phone language',async()=>{
 const id=note().id;store.addSegments([line(id)]);store.updateMeeting(id,{language:'german',sourceId:`phone:${id}`});model=false
 await jobs.start(id,true,'ja');jobs.shutdown();jobs=make();model=true
 transcribe.mockResolvedValueOnce(false)
 const quiet=vi.spyOn(console,'error').mockImplementation(()=>{})
 await jobs.pump();quiet.mockRestore()
 expect(store.meeting(id)).toMatchObject({transcriptionState:'error',transcriptionSpoken:'ja'})
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{expect(options.language).toBe('ja');options.save([line(id,0,300,'New words')]);return true})
 await jobs.start(id);await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionSpoken).toBeUndefined())
 expect(transcribe.mock.calls.map(c=>c[2].language)).toEqual(['ja','ja'])
})
it('cancels a queued language replacement without leaving a request to run again',async()=>{
 const id=note().id;store.addSegments([line(id)]);model=false
 await jobs.start(id,true,'ja');jobs.stop(id);model=true;await jobs.pump()
 expect(store.meeting(id)?.transcriptionSpoken).toBeUndefined();expect(transcribe).not.toHaveBeenCalled();expect(store.segments(id)).toHaveLength(1)
})
