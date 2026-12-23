import {useState,useEffect,useRef,useCallback,type ReactNode,type ReactElement} from 'react'
import {afterEach,expect,it,vi} from 'vitest'
import {CalendarLinkForm} from '../src/renderer/src/components/CalendarLinkForm'
import {Checkbox} from '../src/renderer/src/components/Checkbox'
import {CalendarSettings} from '../src/renderer/src/components/CalendarSettings'
import {Agenda,Event} from '../src/renderer/src/components/Agenda'
import {LoadingContent} from '../src/renderer/src/components/LoadingContent'
import {capabilities} from '../src/shared/platform'
import {calendarAddress} from '../src/shared/calendarLink'
import {LOCALES,setLanguage,t} from '../src/shared/i18n'

vi.mock('react',async original=>({...await original<typeof import('react')>(),useState:vi.fn(),useEffect:vi.fn(),useLayoutEffect:vi.fn(),useRef:vi.fn(),useId:()=> 'calendar-address',useCallback:vi.fn()}))
vi.mock('../src/renderer/src/components/TrashToast',()=>({toasts:{add:vi.fn(),close:vi.fn()}}))
afterEach(()=>{vi.clearAllMocks();vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();setLanguage('en')})
const walk=(node:ReactNode):ReactElement<any>[]=>Array.isArray(node)?node.flatMap(walk):node&&typeof node==='object'&&'props' in node?[node as ReactElement<any>,...walk((node as ReactElement<any>).props.children)]:[]
function harness(render:()=>ReactNode) {
 const states:unknown[]=[],refs:{current:unknown}[]=[],effects:{deps?:readonly unknown[];cleanup?:()=>void}[]=[]
 const callbacks:{fn:Function;deps:readonly unknown[]}[]=[]
 const focus=vi.fn();let tree:ReactNode
 const run=()=>{
  let state=0,ref=0,callback=0
  vi.mocked(useCallback).mockImplementation((fn,deps)=>{
   const i=callback++,old=callbacks[i]
   if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))callbacks[i]={fn,deps}
   return callbacks[i].fn as typeof fn
  })
  vi.mocked(useState).mockImplementation((initial?:unknown):[unknown,(value:unknown)=>void]=>{const i=state++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return[states[i],v=>{states[i]=typeof v==='function'?v(states[i]):v}]})
  vi.mocked(useRef).mockImplementation(initial=>refs[ref++]??={current:initial})
  vi.mocked(useEffect).mockClear();tree=render()
  for(const el of walk(tree))if(el.props.ref)el.props.ref.current={focus}
  vi.mocked(useEffect).mock.calls.forEach(([effect,deps],i)=>{const old=effects[i];if(!old||!deps||deps.some((v,j)=>!Object.is(v,old.deps?.[j]))){old?.cleanup?.();effects[i]={deps,cleanup:effect()||undefined}}})
 }
 run()
 return {run,focus,stop:()=>effects.forEach(effect=>effect.cleanup?.()),get:(id:string)=>walk(tree).find(e=>e.props['data-testid']===id)!,type:(type:unknown)=>walk(tree).find(e=>e.type===type)!,all:()=>walk(tree)}
}

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
function agenda(day=vi.fn().mockResolvedValue({status:'granted',events:[]})) {
 vi.useFakeTimers({now:new Date(2026,11,10,10)})
 const changes=new Set<()=>void>(),eventsChanged=new Set<()=>void>()
 vi.stubGlobal('window',{addEventListener:vi.fn(),removeEventListener:vi.fn(),yogurt:{
  settings:{get:async()=>({myName:'Me'})},meetings:{onChange:()=>()=>{}},
  calendar:{day,onChange:(fn:()=>void)=>{changes.add(fn);return()=>changes.delete(fn)},onEventsChange:(fn:()=>void)=>{eventsChanged.add(fn);return()=>eventsChanged.delete(fn)}},
 }})
 const h=harness(()=>Agenda({revision:0,onStart:async()=>{},onOpen(){}}))
 return {...h,day,change:()=>[...changes].forEach(fn=>fn()),eventsChanged:()=>[...eventsChanged].forEach(fn=>fn())}
}
it('refreshes Agenda event changes in place while calendar selection changes still reset it',async()=>{
 const event={id:'meeting',title:'Original meeting',start:+new Date(2026,11,10,11),end:+new Date(2026,11,10,12),attendees:[],url:null}
 const day=vi.fn().mockResolvedValue({status:'granted',events:[event]})
 const h=agenda(day);await flush();h.run()
 expect(h.type(LoadingContent).props.pending).toBe(false)
 expect(h.type(Event).props.event.title).toBe('Original meeting')
 let reply!:(value:unknown)=>void
 day.mockImplementationOnce(()=>new Promise(resolve=>{reply=resolve}))
 h.eventsChanged();h.run()
 expect(day).toHaveBeenCalledTimes(2)
 expect(h.type(LoadingContent).props.pending).toBe(false)
 expect(h.type(Event).props.event.title).toBe('Original meeting')
 reply({status:'granted',events:[{...event,title:'Updated meeting'}]});await flush();h.run()
 expect(h.type(Event).props.event.title).toBe('Updated meeting')
 day.mockImplementationOnce(()=>new Promise(resolve=>{reply=resolve}))
 h.change();h.run()
 expect(h.type(LoadingContent).props.pending).toBe(true)
 expect(h.type(Event)).toBeUndefined()
 reply({status:'granted',events:[{...event,title:'Selected calendar meeting'}]});await flush();h.run()
 expect(h.type(Event).props.event.title).toBe('Selected calendar meeting')
 h.stop();h.eventsChanged()
 expect(day).toHaveBeenCalledTimes(3)
})
it('ignores a superseded failed read while a calendar change is loading',async()=>{
 const h=agenda();await flush()
 let stale!:(value:unknown)=>void,current!:(value:unknown)=>void
 h.day.mockImplementationOnce(()=>new Promise(resolve=>{stale=resolve}))
  .mockImplementationOnce(()=>new Promise(resolve=>{current=resolve}))
 h.change();h.change()
 stale({status:'denied',events:[]});await flush()
 current({status:'granted',events:[]});await flush();h.run()
 expect(h.day).toHaveBeenCalledTimes(3)
 h.stop()
})
it('reads the Agenda every five minutes, while changes and focus can refresh it immediately',async()=>{
 const h=agenda();await flush()
 expect(h.day).toHaveBeenCalledOnce()
 await vi.advanceTimersByTimeAsync(299_999)
 expect(h.day).toHaveBeenCalledOnce()
 await vi.advanceTimersByTimeAsync(1)
 expect(h.day).toHaveBeenCalledTimes(2)
 h.change();await flush()
 expect(h.day).toHaveBeenCalledTimes(3)
 for(const [name,fn] of vi.mocked(window.addEventListener).mock.calls)if(name==='focus')(fn as ()=>void)()
 await flush();expect(h.day).toHaveBeenCalledTimes(4)
 h.stop();await vi.advanceTimersByTimeAsync(300_000)
 expect(h.day).toHaveBeenCalledTimes(4)
})
it.each(['', 'not a calendar', 'ftp://example.com/calendar.ics', 'javascript:alert(1)'])('does not submit an invalid calendar address %j',async url=>{
 const addLink=vi.fn();vi.stubGlobal('window',{yogurt:{calendar:{addLink}}})
 const h=harness(()=>CalendarLinkForm({only:'other',onConnected:vi.fn()}))
 h.get('calendar-link-input').props.onChange({target:{value:url}});h.run()
 expect(h.get('calendar-link-connect').props.disabled).toBe(true)
 h.get('calendar-link-input').props.onBlur({relatedTarget:null});h.run()
 expect(!!h.get('calendar-link-error')).toBe(!!url)
 expect(h.get('calendar-link-input').props['aria-invalid']).toBe(url?true:undefined)
 await h.get('calendar-link-form').props.onSubmit({preventDefault(){}})
 expect(addLink).not.toHaveBeenCalled()
})
it('does not move a button under the pointer by adding an error while focus moves to it',()=>{
 const h=harness(()=>CalendarLinkForm({only:'other',onConnected:vi.fn(),onCancel:vi.fn()}))
 h.get('calendar-link-input').props.onChange({target:{value:'invalid'}});h.run()
 h.get('calendar-link-input').props.onBlur({relatedTarget:{tagName:'BUTTON'}});h.run()
 expect(h.get('calendar-link-error')).toBeUndefined()
 h.get('calendar-link-input').props.onBlur({relatedTarget:null});h.run()
 expect(h.get('calendar-link-error')).toBeDefined()
})
it('keeps validation identical to main, including subscription links and the local test server',()=>{
 for(const url of ['https://calendar.example/feed?token=sample','webcal://calendar.example/feed','webcals://calendar.example/feed','http://127.0.0.1/calendar.ics'])expect(calendarAddress(url)).not.toBeNull()
 expect(calendarAddress('http://calendar.example/feed')).toBeNull()
})
it('labels the address and collapses without discarding a draft on Cancel or Escape',()=>{
 const cancel=vi.fn(),h=harness(()=>CalendarLinkForm({only:'other',autoFocus:true,onConnected:vi.fn(),onCancel:cancel}))
 expect(h.focus).toHaveBeenCalledWith({preventScroll:true})
 expect(h.all().find(e=>e.type==='label')!.props.htmlFor).toBe(h.get('calendar-link-input').props.id)
 h.get('calendar-link-input').props.onChange({target:{value:'https://calendar.example/private'}});h.run()
 h.get('calendar-link-cancel').props.onClick();h.run()
 expect(h.get('calendar-link-input').props.value).toBe('https://calendar.example/private')
 const event={key:'Escape',preventDefault:vi.fn(),stopPropagation:vi.fn()};h.get('calendar-link-form').props.onKeyDown(event)
 expect(cancel).toHaveBeenCalledTimes(2);expect(event.stopPropagation).toHaveBeenCalled()
})
it('holds dismissal during connection and keeps a failed address for correction',async()=>{
 let finish!:(value:unknown)=>void;const addLink=vi.fn(()=>new Promise(resolve=>{finish=resolve})),cancel=vi.fn(),connected=vi.fn(),busy=vi.fn()
 vi.stubGlobal('window',{yogurt:{calendar:{addLink}}})
 const h=harness(()=>CalendarLinkForm({only:'other',onConnected:connected,onCancel:cancel,onBusyChange:busy}))
 h.get('calendar-link-input').props.onChange({target:{value:'https://calendar.example/private'}});h.run()
 h.get('calendar-link-form').props.onSubmit({preventDefault(){}});h.run()
 expect(h.type('fieldset').props.disabled).toBe(true);expect(busy).toHaveBeenLastCalledWith(true)
 h.get('calendar-link-form').props.onKeyDown({key:'Escape',preventDefault(){},stopPropagation(){}});expect(cancel).not.toHaveBeenCalled()
 finish({ok:false,error:'not-calendar'});await Promise.resolve();h.run()
 expect(h.get('calendar-link-error').props.children).toContain("isn't a calendar")
 expect(h.get('calendar-link-input').props.value).toBe('https://calendar.example/private');expect(busy).toHaveBeenLastCalledWith(false);expect(connected).not.toHaveBeenCalled()
})
it('says plainly when a calendar is too big to read, not that it could not be reached (#146)',async()=>{
 let finish:(v:unknown)=>void=()=>{}
 vi.stubGlobal('window',{yogurt:{calendar:{addLink:vi.fn(()=>new Promise(r=>{finish=r}))}}})
 const h=harness(()=>CalendarLinkForm({only:'other',onConnected:vi.fn()}))
 h.get('calendar-link-input').props.onChange({target:{value:'https://example.com/cal.ics'}});h.run()
 h.get('calendar-link-form').props.onSubmit({preventDefault(){}});h.run()
 finish({ok:false,error:'too-big'});await Promise.resolve();await Promise.resolve();h.run()
 expect(h.get('calendar-link-error').props.children).toBe('This calendar is too big for Yogurt to read.')
 expect(h.get('calendar-link-error').props.children).not.toContain("couldn't reach")
})
it('uses the same keyboard dismissal in setup while keeping its existing extra action',()=>{
 const cancel=vi.fn(),h=harness(()=>CalendarLinkForm({variant:'onboarding',extra:'Not now',onConnected:vi.fn(),onCancel:cancel}))
 expect(h.get('calendar-link-cancel')).toBeUndefined()
 expect(h.all().some(e=>e.props.className==='calendar-link-actions')).toBe(true)
 h.get('calendar-link-form').props.onKeyDown({key:'Escape',preventDefault(){},stopPropagation(){}});expect(cancel).toHaveBeenCalledOnce()
})
it.each([false,true])('restores Add focus after collapse and retains the mounted form (link platform %s)',async link=>{
 const view={status:'granted',calendars:[{id:'work',name:'Work',source:'Calendar',enabled:true}],hideEventsWithoutCallLink:false}
 vi.stubGlobal('window',{yogurt:{capabilities:{calendarLink:link},calendar:{list:async()=>view}},addEventListener:vi.fn(),removeEventListener:vi.fn()})
 const h=harness(CalendarSettings);await Promise.resolve();h.run()
 h.get('calendar-link-add').props.onClick();h.run();expect(h.get('calendar-link-add').props['aria-expanded']).toBe(true)
 expect(h.type(CalendarLinkForm).props.autoFocus).toBe(true)
 h.type(CalendarLinkForm).props.onCancel();h.run()
 expect(h.get('calendar-link-add').props['aria-expanded']).toBe(false);expect(h.focus).toHaveBeenCalledWith({preventScroll:true})
 expect(h.type(CalendarLinkForm)).toBeDefined()
 const disclosure=h.all().find(e=>e.props.id==='settings-calendar-add')!
 const collapsed=harness(()=>(disclosure.type as Function)(disclosure.props))
 expect(collapsed.all()[0].props.inert).toBe(true)
 expect(collapsed.all()[0].props['aria-hidden']).toBe(true)
 h.get('calendar-link-add').props.onClick();h.run();h.focus.mockClear()
 h.type(CalendarLinkForm).props.onBusyChange(true);h.run();h.type(CalendarLinkForm).props.onConnected();h.run();expect(h.focus).not.toHaveBeenCalled()
 h.type(CalendarLinkForm).props.onBusyChange(false);h.run();expect(h.focus).toHaveBeenCalledWith({preventScroll:true})
})
it.each(['win32', 'linux'])('keeps focus on Meetings when an empty calendar form appears in Settings on %s', async platform => {
 const view = { status: 'notDetermined', calendars: [], hideEventsWithoutCallLink: false }
 vi.stubGlobal('window', { yogurt: { capabilities: capabilities(platform), calendar: { list: async () => view } }, addEventListener: vi.fn(), removeEventListener: vi.fn() })
 let connect = false
 const settings = harness(() => CalendarSettings({ connect }))
 await Promise.resolve()
 settings.run()
 settings.run()
 expect(settings.get('calendar-link-add').props['aria-expanded']).toBe(true)
 const form = harness(() => CalendarLinkForm(settings.type(CalendarLinkForm).props))
 expect(form.focus).not.toHaveBeenCalled()
 expect(settings.focus).not.toHaveBeenCalled()

 // An explicit Connect calendar request can arrive while the empty form is already open.
 connect = true
 settings.run()
 settings.run()
 form.run()
 expect(form.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
 settings.type(CalendarLinkForm).props.onCancel()
 settings.run()
 settings.run()
 expect(settings.get('calendar-link-add').props['aria-expanded']).toBe(false)
 expect(settings.focus).toHaveBeenCalledWith({ preventScroll: true })
})
it('translates the shorter instruction, validation and privacy line in all locales',()=>{
 for(const {id} of LOCALES){setLanguage(id);for(const key of ['Copy the private iCal address from your calendar settings.','Enter an https:// or webcal:// calendar address.', 'The address stays on this computer.','Add a calendar by link',"Calendars from the Mac's Calendar app appear above automatically."]){expect(t(key).trim()).not.toBe('');if(id!=='en')expect(t(key)).not.toBe(key)}}
})

it.each([false,true])('keeps per-calendar controls without a bulk disconnect (link-only %s)',async link=>{
 const view={status:'granted',calendars:[{id:'link:sample',name:'Team calendar',source:'calendar.example.com',enabled:true,link:true}],hideEventsWithoutCallLink:false}
 const setEnabled=vi.fn(async()=>true),removeLink=vi.fn(async()=>true)
 vi.stubGlobal('window',{yogurt:{capabilities:{calendarLink:link},calendar:{list:async()=>view,setEnabled,removeLink}},addEventListener:vi.fn(),removeEventListener:vi.fn()})
 const h=harness(CalendarSettings);await Promise.resolve();h.run()
 expect(h.get('calendar-disconnect')).toBeUndefined();expect(h.get('calendar-disconnect-all')).toBeUndefined()
 expect(h.all().some(e=>e.props.children==='Add a calendar by link')).toBe(true)
 expect(h.all().some(e=>e.props.children==="Calendars from the Mac's Calendar app appear above automatically.")).toBe(!link)
 h.type(Checkbox).props.onChange({target:{checked:false}});await Promise.resolve();h.run()
 expect(setEnabled).toHaveBeenCalledWith('link:sample',false);expect(removeLink).not.toHaveBeenCalled()
 h.get('calendar-link-remove').props.onClick({preventDefault(){}});await Promise.resolve();h.run()
 expect(removeLink).toHaveBeenCalledWith('link:sample');expect(setEnabled).toHaveBeenCalledTimes(1)
})

it('keeps other calendars enabled while one saves and rolls back only the failed choice', async () => {
 let reject!: (error: Error) => void
 const view={status:'granted',calendars:['Work','Community'].map((name,i)=>({id:String(i),name,source:'Calendar',enabled:true})),hideEventsWithoutCallLink:false}
 const setEnabled=vi.fn((id:string)=>id==='0'?new Promise<boolean>((_,no)=>{reject=no}):Promise.resolve(true))
 const list=vi.fn(async()=>view)
 vi.stubGlobal('window',{yogurt:{capabilities:{},calendar:{list,setEnabled}},addEventListener:vi.fn(),removeEventListener:vi.fn()})
 const h=harness(CalendarSettings);await Promise.resolve();h.run()
 const choices=()=>h.all().filter(e=>e.type===Checkbox)
 choices()[0].props.onChange({target:{checked:false}});h.run()
 expect(choices()[0].props.checked).toBe(false)
 expect(choices()[0].props.disabled).toBe(true)
 expect(choices()[1].props.disabled).toBe(false)
 choices()[0].props.onChange({target:{checked:true}})
 expect(setEnabled).toHaveBeenCalledTimes(1)
 choices()[1].props.onChange({target:{checked:false}})
 await Promise.resolve();h.run()
 reject(new Error('save failed'));await Promise.resolve();h.run()
 expect(choices().map(c=>c.props.checked)).toEqual([true,false])
 expect(choices().map(c=>c.props.disabled)).toEqual([false,false])
 expect(h.all().some(e=>e.props.role==='alert')).toBe(true)
 expect(list).toHaveBeenCalledTimes(1)
})
