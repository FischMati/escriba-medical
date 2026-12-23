import {readFileSync} from 'node:fs'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {openStore,type Store} from '../../src/escriba/medicalStore'
import {createSavedTranscriptions} from '../../src/main/savedTranscription'
import {feedRecording} from '../../src/main/yogurt/backfill'
import {AUDIO_SPEAKER} from '../../src/shared/audioUpload'
let store:Store,model=true,recording=false
const transcribe=vi.fn(),summarize=vi.fn(),changed=vi.fn(),titleOnly=vi.fn()
let jobs:ReturnType<typeof createSavedTranscriptions>
const line=(id:string,start=0,end=100,text='A sample line')=>({meetingId:id,track:'them' as const,startMs:start,endMs:end,text,speaker:null})
const note=()=>store.createMeeting({title:'Planning',startedAt:100,endedAt:200,state:'stopped',attendees:[],eventId:null,app:null})
const make=()=>createSavedTranscriptions({store,ready:()=>model,recording:()=>recording,tracks:async()=>({them:(async function*(){yield new Float32Array(1600)})()}),transcribe,summarize,changed,titleOnly})
beforeEach(()=>{store=openStore(':memory:');model=true;recording=false;vi.resetAllMocks();transcribe.mockResolvedValue(true);jobs=make()})
afterEach(async()=>{jobs.shutdown();await vi.waitFor(()=>expect(store.meetings({limit:20}).some(m=>jobs.owns(m.id))).toBe(false));store.close()})
it.each([true, false])('requests only a title when a saved transcript has a manual or existing summary (manual: %s)', async summaryManual => {
 const id = note().id
 store.updateMeeting(id, { titleSource: 'generic', source: 'audio-file', summaryManual })
 if (!summaryManual) store.setNotes(id, { enhanced: 'Resumen parcial', edited: true })
 transcribe.mockImplementationOnce(async () => { store.addSegments([line(id)]); return true })
 await jobs.start(id)
 await vi.waitFor(() => expect(titleOnly).toHaveBeenCalledExactlyOnceWith(id))
 expect(summarize).not.toHaveBeenCalled()
 expect(store.notes(id).enhanced).toBe(summaryManual ? null : 'Resumen parcial')
})
it.each([false, true])('completing a transcript writes again the summary from before, never one edited by hand (edited: %s)', async edited => {
 const id = note().id
 store.addSegments([line(id)])
 store.setNotes(id, { enhanced: 'Resumen de la primera parte', edited })
 store.updateMeeting(id, { transcriptionPending: true, transcriptionState: 'queued' })
 transcribe.mockImplementationOnce(async () => { store.addSegments([line(id, 100, 200, 'Next line')]); return true })
 await jobs.pump()
 expect(store.meeting(id)?.transcriptionState).toBe('done')
 expect(summarize.mock.calls).toEqual(edited ? [] : [[id]])
 expect(titleOnly.mock.calls).toEqual(edited ? [[id]] : [])
})
it('makes way for more of the same recording: pausing waits for the reader to let go, and the reading goes on if none starts',async()=>{
 const id=note().id;let released=false
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{store.addSegments([line(id)]);await new Promise<void>(resolve=>options.signal.addEventListener('abort',()=>setTimeout(()=>{released=true;resolve()},5),{once:true}));return false})
 await jobs.start(id);await vi.waitFor(()=>expect(store.segments(id)).toHaveLength(1))
 recording=true;await jobs.pause()
 expect(released).toBe(true);expect(jobs.owns(id)).toBe(false);expect(store.meeting(id)).toMatchObject({transcriptionPending:true,transcriptionState:'waiting-recording'})
 recording=false;await jobs.pump()
 expect(transcribe.mock.calls.at(-1)?.[2].fromMs).toEqual({them:100});expect(store.meeting(id)?.transcriptionState).toBe('done')
})
it('Resume pauses the reading instead of refusing, and starts it again when recording could not begin',()=>{
 const main=readFileSync(new URL('../../src/main/index.ts',import.meta.url),'utf8')
 const resume=main.slice(main.indexOf("ipcMain.handle('meetings:resume'"),main.indexOf('const waitsForMeeting'))
 expect(resume).toContain('(existing.transcriptionAgain && transcriptionBusy(existing.transcriptionState))')
 expect(resume).toContain('continueMeeting(store, id, append)')
 expect(main).toContain('continuity.suspend(widget.callEnded, m => sayStoppedBySleep(')
 expect(resume.indexOf('savedTranscriptions.pause()')).toBeGreaterThan(resume.indexOf('resumingId = id'))
 expect(resume.indexOf('if (!started) void savedTranscriptions.pump()')).toBeGreaterThan(resume.indexOf('resumingId = null'))
})

it.each([
  ['the microphone', 'me', 'me', 'me'],
  ['an uploaded recording', 'them', 'them', AUDIO_SPEAKER],
  ['a migrated recording, with every voice in the microphone file', 'them', 'me', 'me'],
] as const)('keeps the names given by hand when it reads again %s', async (_from, saved, file, heard) => {
  const id = note().id
  const said = (track: 'me' | 'them', startMs: number, endMs: number, speaker: string) => ({ ...line(id, startMs, endMs), track, speaker })
  store.addSegments([said(saved, 1000, 5000, 'Paula'), said(saved, 7000, 11_000, 'Lucía'), said(saved, 13_000, 17_000, heard), said(saved, 20_000, 24_000, 'Lucía / Paula')])
  jobs = createSavedTranscriptions({ store, ready: () => true, recording: () => false, transcribe, summarize, changed,
    tracks: async () => ({ [file]: (async function* () { yield new Float32Array(1600) })() }) })
  transcribe.mockImplementationOnce(async (_id, _tracks, options) => {
    options.save([said(file, 900, 5100, heard)])
    // the last line runs over two voices: whose it is has to be said again
    options.save([said(file, 6900, 11_100, heard), said(file, 13_000, 17_000, heard), said(file, 4000, 8000, heard)])
    // told apart by hand between two people: no one is called by both names
    options.save([said(file, 20_000, 24_000, heard)])
    return true
  })
  await jobs.start(id, true)
  await vi.waitFor(() => expect(store.meeting(id)?.transcriptionState).toBe('done'))
  expect(store.segments(id).map(s => [s.startMs, s.speaker])).toEqual([[900, 'Paula'], [4000, heard], [6900, 'Lucía'], [13_000, heard], [20_000, heard]])
})

it('keeps the language of the transcript in place until another one replaces it', async () => {
  const id = note().id
  store.addSegments([line(id, 0, 300, 'Original')])
  store.updateMeeting(id, { language: 'spanish' })
  // like the engine, which saves the language it heard however its reading ends
  const read = (end: (options: any) => Promise<boolean>) => transcribe.mockImplementationOnce(async (_id, _tracks, options) => {
    try { return await end(options) }
    finally { store.updateMeeting(id, { language: 'portuguese' }) }
  })
  const settle = async (state: string) => {
    await vi.waitFor(() => { expect(jobs.owns(id)).toBe(false); expect(store.meeting(id)?.transcriptionState).toBe(state) })
    // nor did the screen get to see the other language
    return store.meeting(id)?.language
  }
  const seen = new Set<unknown>()
  changed.mockImplementation(() => { seen.add(store.meeting(id)?.language) })

  read(options => new Promise(resolve => { options.save([line(id, 0, 100, 'Draft')]); options.signal.addEventListener('abort', () => resolve(false), { once: true }) }))
  await jobs.start(id, true)
  await vi.waitFor(() => expect(store.transcriptionDraft(id)).toHaveLength(1))
  jobs.stop(id)
  expect(await settle('done')).toBe('spanish')

  read(async () => true)
  await jobs.start(id, true)
  expect(await settle('done')).toBe('spanish')

  read(async () => false)
  await jobs.start(id, true)
  expect(await settle('error')).toBe('spanish')

  read(async () => { throw new Error('engine') })
  await jobs.start(id, true)
  expect(await settle('error')).toBe('spanish')
  expect([...seen]).toEqual(['spanish'])

  read(async options => { options.save([line(id, 0, 300, 'Replaced')]); return true })
  await jobs.start(id, true)
  expect(await settle('done')).toBe('portuguese')
})

it('never publishes a later draft row over a missing first line after a failed replacement', async () => {
 const id=note().id
 store.addSegments([line(id,0,400,'Original')])
 transcribe.mockImplementationOnce(async (_id,_tracks,options)=>{
   options.save([line(id,300,400,'Only the end')])
   return false
 })
 await jobs.start(id,true)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('error'))
 expect(store.segments(id).map(row=>row.text)).toEqual(['Original'])
 expect(store.transcriptionDraft(id)).toEqual([])
 transcribe.mockImplementationOnce(async (_id,_tracks,options)=>{
   expect(options.fromMs).toEqual({})
   options.save([line(id,0,200,'Start'),line(id,300,400,'End')])
   return true
 })
 await jobs.start(id)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
 expect(store.segments(id).map(row=>row.text)).toEqual(['Start','End'])
})

it('rejects later draft rows across a storage failure followed by a vault lock', async () => {
 const id=note().id
 store.addSegments([line(id,0,400,'Original')])
 const insert=vi.spyOn(store,'addTranscriptionDraft').mockImplementationOnce(()=>{throw new Error('disk')})
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   expect(()=>options.save([line(id,0,100,'First')])).toThrow('disk')
   expect(()=>options.save([line(id,300,400,'Last')])).toThrow('Incomplete draft write')
   return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(false),{once:true}))
 })
 await jobs.start(id,true)
 await vi.waitFor(()=>expect(insert).toHaveBeenCalledOnce())
 await jobs.shutdown()
 expect(jobs.owns(id)).toBe(false)
 expect(store.transcriptionDraft(id)).toEqual([])
 expect(store.segments(id).map(row=>row.text)).toEqual(['Original'])
 expect(store.meeting(id)?.transcriptionState).toBe('error')
})
it('clears the invalid draft on retry even if the initial cleanup failed', async () => {
 const id=note().id
 store.addSegments([line(id,0,400,'Original')])
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   options.save([line(id,300,400,'Last')])
   vi.spyOn(store,'clearTranscriptionDraft').mockImplementationOnce(()=>{throw new Error('cleanup')})
   return false
 })
 await jobs.start(id,true)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('error'))
 expect(store.transcriptionDraft(id)).toHaveLength(1)
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   expect(options.fromMs).toEqual({})
   options.save([line(id,0,400,'Complete')])
   return true
 })
 await jobs.start(id)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
 expect(store.segments(id).map(row=>row.text)).toEqual(['Complete'])
})
it('waits for the saved reader and refuses to publish a partial success on lock', async () => {
 const id=note().id
 store.addSegments([line(id,0,400,'Original')])
 let closed=false
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   options.save([line(id,0,100,'First')])
   await new Promise<void>(resolve=>options.signal.addEventListener('abort',()=>resolve(),{once:true}))
   closed=true
   return true
 })
 await jobs.start(id,true)
 await vi.waitFor(()=>expect(store.transcriptionDraft(id)).toHaveLength(1))
 await jobs.shutdown()
 expect(closed).toBe(true)
 expect(store.segments(id).map(row=>row.text)).toEqual(['Original'])
 expect(store.meeting(id)?.transcriptionState).toBe('queued')
})

it('never resumes a replacement from a row after a failed recognition and a vault lock', async () => {
 const id=note().id
 store.addSegments([line(id,0,400,'Original')])
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   options.save([line(id,300,400,'Later')])
   jobs.recognitionFailed()
   return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(false),{once:true}))
 })
 await jobs.start(id,true)
 await vi.waitFor(()=>expect(store.transcriptionDraft(id)).toHaveLength(1))
 await jobs.shutdown()
 expect(store.segments(id).map(row=>row.text)).toEqual(['Original'])
 expect(store.transcriptionDraft(id)).toEqual([])
 jobs=make()
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   expect(options.fromMs).toEqual({})
   options.save([line(id,0,400,'Full transcript')])
   return true
 })
 await jobs.start(id)
 await vi.waitFor(()=>expect(store.segments(id)[0].text).toBe('Full transcript'))
})
it('keeps an upload pending when locking after recognition but before the reader finishes', async () => {
 const id=note().id
 store.updateMeeting(id,{source:'audio-file'})
 transcribe.mockImplementationOnce(async(_id,_tracks,options)=>{
   store.updateMeeting(id,{transcriptionPending:false})
   return new Promise(resolve=>options.signal.addEventListener('abort',()=>resolve(true),{once:true}))
 })
 await jobs.start(id)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionPending).toBeUndefined())
 await jobs.shutdown()
 expect(store.untranscribedMeetings().map(m=>m.id)).toContain(id)
})
it('cleans only marked rows of the current recording before computing its cursor', async () => {
 const id=note().id, other=note().id
 const ids=store.addSegments([line(id,0,100,'Before'),line(id,300,400,'After')])
 const more=store.addSegments([line(other,0,100,'Another recording')])
 store.deferAsrCleanup([ids[1],more[0]])
 const blocked=vi.spyOn(store,'deleteSegments').mockImplementationOnce(()=>{throw new Error('still busy')})
 await jobs.start(id)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('error'))
 expect(transcribe).not.toHaveBeenCalled()
 await jobs.start(id)
 await vi.waitFor(()=>expect(store.meeting(id)?.transcriptionState).toBe('done'))
 expect(transcribe.mock.calls[0][2].fromMs).toEqual({them:100})
 expect(store.segments(other)).toHaveLength(1)
 store.retryAsrCleanup(id)
 expect(blocked).toHaveBeenCalledTimes(2)
 // once everything was read its audio may be gone, so a mark left behind takes nothing out later
 store.deferAsrCleanup([ids[0]])
 store.updateMeeting(id,{transcriptionPending:false})
 store.retryAsrCleanup(id)
 expect(store.segments(id).map(l=>l.text)).toEqual(['Before'])
})
