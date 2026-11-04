import { beforeEach, expect, test, vi } from 'vitest'
const state=vi.hoisted(()=>({scope:'account:family:A',values:new Map<string,unknown>(),mode:'',written:false,writes:0}))
vi.mock('@tarojs/taro',()=>({default:{
  getStorageSync:(key:string)=>{
    if(state.mode==='readback' && state.written && key.endsWith(':care-display-overrides'))throw Error('synthetic readback')
    return state.values.get(key)
  },
  setStorageSync:(key:string,value:unknown)=>{
    state.writes++
    if(key.endsWith(':care-display-overrides') && state.mode==='false')return false
    if(key.endsWith(':care-display-overrides') && state.mode==='silent')return
    state.values.set(key,value);state.written=true
    if(key.endsWith(':care-display-overrides') && state.mode==='receipt')throw Error('synthetic receipt')
  }
}}))
vi.mock('./taroCareContext',()=>({careScopedKey:(key:string)=>state.scope+':'+key,currentCareContext:()=>state.scope?{profileId:state.scope}:null}))
import { taroCommunicationPreferencesStore as store } from './taroCommunicationPreferencesStore'
beforeEach(()=>{state.scope='account:family:A';state.values.clear();state.mode='';state.written=false;state.writes=0})
const defaults=()=>state.values.set(state.scope+':care-patient-defaults',{fontSize:'large',cardDensity:4,speechRate:0.7})

test('actual Taro adapter restores only current scope and preserves pending commands and unrelated preferences',()=>{
  defaults();store.update({fontSize:'extra-large',gridColumns:2,speechRate:1.3,highContrast:true,candidateAutoplayDelaySeconds:30})
  state.values.set(state.scope+':care-pending-speechRate',{id:'synthetic-old-op',value:1.3})
  const old=state.values.get(state.scope+':cboard_communication_preferences')
  expect(store.restorePatientDefaults()).toMatchObject({fontSize:'large',gridColumns:4,speechRate:0.7,highContrast:true,candidateAutoplayDelaySeconds:30})
  expect(state.values.get(state.scope+':cboard_communication_preferences')).toBe(old)
  expect(state.values.get(state.scope+':care-pending-speechRate')).toEqual({id:'synthetic-old-op',value:1.3})
  const writes=state.writes;store.restorePatientDefaults();expect(state.writes).toBe(writes)
  state.scope='account:family:B';defaults();store.update({fontSize:'normal',gridColumns:2,speechRate:1.3})
  state.scope='account:family:A';expect(store.load()).toMatchObject({fontSize:'large',gridColumns:4,speechRate:0.7,highContrast:true})
  state.scope='account:family:B';expect(store.load()).toMatchObject({fontSize:'normal',gridColumns:2,speechRate:1.3})
  state.scope='other-account:family:A';expect(store.canRestorePatientDefaults()).toBe(false)
})

test.each(['false','silent','readback','receipt'])('actual Taro restore %s failure is retryable without shared writes',mode=>{
  defaults();store.update({fontSize:'extra-large',speechRate:1.3});state.mode=mode;state.written=false
  expect(()=>store.restorePatientDefaults()).toThrow()
  state.mode='';expect(store.restorePatientDefaults()).toMatchObject({fontSize:'large',speechRate:0.7})
  expect([...state.values.keys()].some(key=>key.includes('pending'))).toBe(false)
})

test('unavailable defaults do not erase local overrides; later defaults are inherited after verified restore',()=>{
  store.update({fontSize:'extra-large',speechRate:1.3});const before=[...state.values]
  expect(store.canRestorePatientDefaults()).toBe(false);expect(()=>store.restorePatientDefaults()).toThrow(/患者默认/)
  expect([...state.values]).toEqual(before)
  defaults();store.restorePatientDefaults()
  state.values.set(state.scope+':care-patient-defaults',{fontSize:'normal',cardDensity:3,speechRate:1})
  expect(store.load()).toMatchObject({fontSize:'normal',gridColumns:3,speechRate:1})
})
