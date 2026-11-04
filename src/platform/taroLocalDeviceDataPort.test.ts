import { beforeEach, expect, test, vi } from 'vitest'

const h=vi.hoisted(()=>({
  files:new Set<string>(),dirs:new Set<string>(),keys:['synthetic-session'],removed:[] as string[],
  silentFile:false,silentDirectory:false,silentKeys:false,accessFailure:false,barriers:0
}))
const missing=()=>Object.assign(new Error('no such file'),{code:'ENOENT'})
vi.mock('@tarojs/taro',()=>({default:{
  env:{USER_DATA_PATH:'/synthetic'},
  getFileSystemManager:()=>({
    accessSync:(p:string)=>{if(h.accessFailure)throw new Error('unreadable');if(!h.files.has(p)&&!h.dirs.has(p))throw missing()},
    readdirSync:()=>[...h.files,...h.dirs].filter(p=>p.startsWith('/synthetic/')).map(p=>p.slice('/synthetic/'.length)).filter(p=>!p.includes('/')),
    readdir:(o:any)=>o.success({files:[...h.files].map(p=>p.slice('/synthetic/'.length))}),
    unlink:(o:any)=>{h.files.delete(o.filePath);h.removed.push(o.filePath);o.success()},
    rmdir:(o:any)=>{
      if(!h.dirs.has(o.dirPath))return o.fail(missing())
      if(!h.silentDirectory){h.dirs.delete(o.dirPath);for(const p of h.files)if(p.startsWith(o.dirPath+'/'))h.files.delete(p)}
      h.removed.push(o.dirPath);o.success()
    }
  }),
  getSavedFileList:async()=>({fileList:[]}),
  removeSavedFile:async(o:any)=>{if(!h.silentFile){h.files.delete(o.filePath);h.removed.push(o.filePath)}},
  clearStorage:async()=>{if(!h.silentKeys)h.keys=[]},getStorageInfoSync:()=>({keys:h.keys})
}}))
vi.mock('./taroExpressionLocalFileStorage',()=>({createTaroExpressionLocalFileStorage:()=>({clearAllScopes:()=>{h.barriers+=1}})}))
vi.mock('./taroReceiverLocalFileStorage',()=>({createTaroReceiverLocalFileStorage:()=>({clearAllScopes:()=>{h.barriers+=1}})}))
vi.mock('./taroFavoriteLocalFileStorage',()=>({createTaroFavoriteLocalFileStorage:()=>({clearAllScopes:()=>{h.barriers+=1}})}))
import { taroLocalDeviceDataPort } from './taroLocalDeviceDataPort'
const care='/synthetic/care-'+'a'.repeat(64)+'.json'
const image='/synthetic/care-picture-'+'b'.repeat(64)+'.png'
const library='/synthetic/care-library-'+'c'.repeat(64)
beforeEach(()=>{
 h.files=new Set([care,care+'.tmp',image,'/synthetic/tuyujia-device-123.zip',library+'/boards-a.json','/synthetic/unrelated.txt'])
 h.dirs=new Set([library,'/synthetic/picture-library','/synthetic/care-library-unrelated'])
 h.keys=['synthetic-session'];h.removed=[];h.barriers=0;h.silentFile=false;h.silentDirectory=false;h.silentKeys=false;h.accessFailure=false
})
test('full clear includes Care records, images, exports and scoped libraries without deleting unrelated files',async()=>{
 expect((await taroLocalDeviceDataPort.clearAllLocalData()).ok).toBe(true)
 expect(h.files).toEqual(new Set(['/synthetic/unrelated.txt']))
 expect(h.dirs).toEqual(new Set(['/synthetic/care-library-unrelated']))
 expect(h.barriers).toBe(3);expect(h.keys).toEqual([])
})
test('successful SDK removal callback with a remaining file is a failure, then same operation can retry',async()=>{
 h.silentFile=true;expect((await taroLocalDeviceDataPort.clearAllLocalData()).ok).toBe(false)
 expect(h.keys).toEqual(['synthetic-session']);h.silentFile=false
 expect((await taroLocalDeviceDataPort.clearAllLocalData()).ok).toBe(true)
})
test('silent recursive directory removal is detected before clearing settings',async()=>{
 h.silentDirectory=true;expect((await taroLocalDeviceDataPort.clearAllLocalData()).ok).toBe(false)
 expect(h.keys).toEqual(['synthetic-session']);expect(h.dirs.has(library)).toBe(true)
})
test('silent key clear cannot report complete and readback failure is not mistaken for absence',async()=>{
 h.silentKeys=true;expect((await taroLocalDeviceDataPort.clearAllLocalData()).ok).toBe(false)
 h.silentKeys=false;h.accessFailure=true
 expect((await taroLocalDeviceDataPort.clearAllLocalData()).ok).toBe(false)
})
