import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {openStore,type Store} from '../src/main/store'
import {createSavedTranscriptions} from '../src/main/savedTranscription'
import {hookNotes} from '../src/main/notes'
import {createQueue} from '../src/main/notes/queue'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
let model=true,recording=false
const transcribe=vi.fn(),summarize=vi.fn(),changed=vi.fn()
const line=(meetingId:string,startMs=0,endMs=100,text='Hello')=>({meetingId,track:'them' as const,startMs,endMs,text,speaker:null})
beforeEach(()=>{model=true;recording=false;transcribe.mockReset().mockResolvedValue(true);summarize.mockReset();changed.mockReset()})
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
 it('one stopped by quitting or locking with audio still unread is finished too, and launch writes no summary of its first half',async()=>{
  const id=meeting(0);db.updateMeeting(id,{state:'stopped',transcriptionPending:true});db.addSegments([line(id)])
  const jobs=launch()
  const notes=hookNotes({store:db,queue:createQueue({recording:()=>false,smallMac:false}),model:{llm:vi.fn(),needsLoad:()=>false},transcribed:async()=>{},language:()=>'spanish',
   onStop:()=>{},send:()=>{},changed:()=>{},me:()=>''} as unknown as Parameters<typeof hookNotes>[0])
  notes.recover();expect(notes.view(id).status).toBe('idle')
  await jobs.pump();jobs.shutdown()
  expect(transcribe.mock.calls.map(([meeting,,options])=>[meeting,options.fromMs])).toEqual([[id,{them:100}]]);expect(summarize).toHaveBeenCalledExactlyOnceWith(id)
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
 })
})
