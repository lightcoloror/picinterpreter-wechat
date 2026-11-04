import { afterEach, expect, test, vi } from 'vitest'
import { invalidateImageOperations } from '@cboard-communication-core/imageOperationEpoch'

const h=vi.hoisted(()=>({write:vi.fn(),set:vi.fn(),share:vi.fn(),launch:vi.fn()}))
vi.mock('@tarojs/taro',()=>({default:{
 env:{USER_DATA_PATH:'/synthetic-r38'},getFileSystemManager:()=>({writeFileSync:h.write}),
 getStorageSync:()=>undefined,setStorageSync:h.set,shareFileMessage:h.share,reLaunch:h.launch
}}))
vi.mock('./taroCboardAccountPort',()=>({taroCboardSessionStore:{load:()=>null,clear:vi.fn()}}))
vi.mock('./taroCareContext',()=>({saveCareSelection:vi.fn()}))
vi.mock('./taroSpeechPort',()=>({wechatSpeechPort:{}}))
vi.mock('../config/runtimeCapabilities',()=>({apiBaseUrlFor:()=>null}))
import { runtime } from './taroCareRuntime'
afterEach(()=>{vi.restoreAllMocks();h.write.mockClear();h.set.mockClear();h.share.mockClear();h.launch.mockClear()})
test('a cancelled caller cannot write an archive or launch native sharing',async()=>{
 await expect(runtime.saveArchive(new Uint8Array([1]),{isCurrent:()=>false})).rejects.toMatchObject({code:'CARE_OPERATION_CANCELLED'})
 expect(h.write).not.toHaveBeenCalled();expect(h.share).not.toHaveBeenCalled()
})
test('cleanup during a real engine initial read cannot recreate an absent Care file or selection',async()=>{
 let resolve!:(value:null)=>void
 const pending=new Promise<null>(done=>{resolve=done})
 const get=vi.spyOn(runtime.storage,'get').mockReturnValue(pending)
 const set=vi.spyOn(runtime.storage,'setIfUnchanged')
 const restore=runtime.restoreOffline({profileId:'synthetic-r38-profile',familyId:'synthetic-r38-family',resources:[],media:[]})
 await Promise.resolve();await Promise.resolve()
 expect(get).toHaveBeenCalledTimes(1)
 invalidateImageOperations();resolve(null)
 await expect(restore).rejects.toBeDefined()
 expect(set).not.toHaveBeenCalled();expect(h.write).not.toHaveBeenCalled()
 expect(h.set).not.toHaveBeenCalled();expect(h.launch).not.toHaveBeenCalled()
})
