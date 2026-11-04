import { beforeEach, expect, test, vi } from 'vitest'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { createBoardDTO } from '@cboard-communication-core/dto'

// Reuse the existing file/KV fixture shapes. All payloads below are synthetic;
// no application data is read by this test process.
const h=vi.hoisted(()=>({kv:new Map<string,unknown>(),disk:new Map<string,string>(),gets:[] as string[],reads:[] as string[],writes:[] as string[],session:null as null|{user:{id:string}}}))
vi.mock('@tarojs/taro',()=>({default:{
  env:{USER_DATA_PATH:'/synthetic'},
  getStorageSync:(key:string)=>{h.gets.push(key);return h.kv.get(key)},
  setStorageSync:(key:string,value:unknown)=>{h.kv.set(key,value)},
  removeStorageSync:(key:string)=>{h.kv.delete(key)},
  eventCenter:{trigger:vi.fn()},
  getFileSystemManager:()=>({
    mkdirSync:()=>{},
    readFileSync:(path:string)=>{h.reads.push(path);if(!h.disk.has(path))throw Object.assign(new Error('missing'),{code:'ENOENT'});return h.disk.get(path)!},
    writeFileSync:(path:string,value:string)=>{h.writes.push(path);h.disk.set(path,value)},
    renameSync:(from:string,to:string)=>{if(!h.disk.has(from))throw Object.assign(new Error('missing'),{code:'ENOENT'});h.writes.push(to);h.disk.set(to,h.disk.get(from)!);h.disk.delete(from)},
    unlinkSync:(path:string)=>{h.writes.push(path);h.disk.delete(path)},
    readdirSync:()=>[...h.disk.keys()].map(path=>path.split('/').pop()!)
  })
}}))
vi.mock('./taroCboardAccountPort',()=>({taroCboardSessionStore:{load:()=>h.session}}))

import { careScopedKey } from './taroCareContext'
import { taroPictureLibraryStore } from './taroPictureLibraryStore'
import { PICTURE_LIBRARY_STORAGE_KEY } from './pictureLibraryStore'
import { PICTURE_LIBRARY_FILE_SLOT_KEY } from './rotatingPictureLibraryFileStorage'
import { createTaroExpressionLocalFileStorage } from './taroExpressionLocalFileStorage'
import { createTaroReceiverLocalFileStorage } from './taroReceiverLocalFileStorage'
import { createTaroFavoriteLocalFileStorage } from './taroFavoriteLocalFileStorage'
import { EXPRESSION_LOCAL_KEYS } from './expressionLocalFileStorage'
import { RECEIVER_LOCAL_KEYS } from './receiverLocalFileStorage'
import { FAVORITE_LOCAL_KEYS } from './favoriteLocalFileStorage'

const old={id:'synthetic-old-profile',familyId:'synthetic-old-family'}
const fresh={id:'synthetic-fresh-profile',familyId:'synthetic-fresh-family'}
const prefix=(p:typeof old)=>`communication-v2:offline:${p.familyId}:${p.id}:`
const hash=(text:string)=>bytesToHex(sha256(text))
const board=(id:string)=>createBoardDTO({id,name:id,tiles:[],layout:{rows:1,columns:1,tileIds:[]}})
const oldBoard=board('device_private_board_synthetic_old')
const guestBoard=board('device_private_board_synthetic_guest')
const freshBoard=board('device_private_board_synthetic_fresh')
const root=(p:typeof old)=>`/synthetic/care-library-${hash(prefix(p)+'library')}`
function select(p:typeof old){h.kv.set('care-offline-selection-v1',p)}
beforeEach(()=>{
  vi.stubEnv('TARO_APP_CARE_COLLABORATION','true');h.kv.clear();h.disk.clear();h.gets=[];h.reads=[];h.writes=[];h.session=null
  h.kv.set(PICTURE_LIBRARY_STORAGE_KEY,JSON.stringify([guestBoard]))
  h.kv.set(PICTURE_LIBRARY_FILE_SLOT_KEY,'a')
  h.disk.set('/synthetic/picture-library/boards-a.json',JSON.stringify([guestBoard]))
  h.kv.set(prefix(old)+PICTURE_LIBRARY_FILE_SLOT_KEY,'a')
  h.disk.set(root(old)+'/boards-a.json',JSON.stringify([oldBoard]))
  h.kv.set(prefix(old)+'care-pending-boards','synthetic-old-pending')
  select(fresh)
})

test('fresh offline scope cannot read guest or another profile library during fallback',()=>{
  const diskBefore=[...h.disk],legacy=h.kv.get(PICTURE_LIBRARY_STORAGE_KEY)
  expect(taroPictureLibraryStore.load()).toEqual([])
  expect(h.gets).not.toContain(PICTURE_LIBRARY_STORAGE_KEY)
  expect(h.gets).not.toContain(PICTURE_LIBRARY_FILE_SLOT_KEY)
  expect(h.reads).not.toContain('/synthetic/picture-library/boards-a.json')
  expect(h.reads).not.toContain(root(old)+'/boards-a.json')
  expect([...h.disk]).toEqual(diskBefore);expect(h.kv.get(PICTURE_LIBRARY_STORAGE_KEY)).toBe(legacy)
})

test('creating a library and pending edit in fresh scope preserves old files, slots and pending data',()=>{
  const original=[...h.disk],oldPending=h.kv.get(prefix(old)+'care-pending-boards')
  taroPictureLibraryStore.save([freshBoard])
  expect(h.writes.every(path=>path.startsWith(root(fresh)+'/'))).toBe(true)
  for(const [name,value]of original)expect(h.disk.get(name)).toBe(value)
  expect(h.kv.get(prefix(old)+'care-pending-boards')).toBe(oldPending)
  expect(h.kv.get(prefix(old)+PICTURE_LIBRARY_FILE_SLOT_KEY)).toBe('a')
  expect(h.kv.has(careScopedKey('care-pending-boards'))).toBe(true)
  select(old);expect(taroPictureLibraryStore.load().map(b=>b.id)).toEqual([oldBoard.id])
  select(fresh);expect(taroPictureLibraryStore.load().map(b=>b.id)).toEqual([freshBoard.id])
})

test.each([
  ['expression',createTaroExpressionLocalFileStorage,EXPRESSION_LOCAL_KEYS],
  ['receiver',createTaroReceiverLocalFileStorage,RECEIVER_LOCAL_KEYS],
  ['favorite',createTaroFavoriteLocalFileStorage,FAVORITE_LOCAL_KEYS]
] as const)('new %s file migration only reads this scope and leaves old data intact',(kind,make,keys)=>{
  for(const key of keys)h.kv.set(key,'synthetic-unscoped-trap')
  const oldPath=`/synthetic/picinterpreter-${kind}-local-${hash(prefix(old)+kind+'-local')}.json`
  h.disk.set(oldPath,'synthetic-existing-record-not-to-be-read')
  const originals=[...h.disk]
  const store=make();expect(store.getStorageSync(keys[0])).toBeNull()
  const wanted=`/synthetic/picinterpreter-${kind}-local-${hash(prefix(fresh)+kind+'-local')}.json`
  expect(h.disk.has(wanted)).toBe(true)
  expect(h.writes.every(path=>path===wanted||path===wanted+'.tmp')).toBe(true)
  expect(h.reads).not.toContain(oldPath)
  for(const key of keys){expect(h.gets).not.toContain(key);expect(h.kv.get(key)).toBe('synthetic-unscoped-trap')}
  for(const [name,value]of originals)expect(h.disk.get(name)).toBe(value)
})
