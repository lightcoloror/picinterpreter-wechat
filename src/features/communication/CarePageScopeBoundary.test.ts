import { beforeEach, expect, test, vi } from 'vitest'

// A small hook runner, following taroCareRefresh.lifecycle.test.ts. It executes
// the actual boundary and handlers; IDE rendering remains a separate acceptance.
const h = vi.hoisted(() => ({
  scope: 'synthetic-A:', token: 'synthetic-token', privacy: null as string | null,
  cursor: 0, cells: [] as any[], cleanups: [] as (()=>void)[],
  show: () => {}, hide: () => {}, listeners: new Map<string,Set<()=>void>>(),
  navigate: vi.fn(), speechStop: vi.fn(), tileStop: vi.fn()
  , privacyReads: 0, failPrivacyReadAt: 0
}))
vi.mock('react', () => ({
  createContext: () => ({ Provider:'synthetic-provider' }),
  useContext: () => null,
  useRef: (value: unknown) => {
    const i=h.cursor++;if(!(i in h.cells))h.cells[i]={current:value};return h.cells[i]
  },
  useState: (value: unknown) => {
    const i=h.cursor++;if(!(i in h.cells))h.cells[i]=typeof value==='function'?(value as ()=>unknown)():value
    return [h.cells[i],(next:unknown)=>{h.cells[i]=typeof next==='function'?(next as (old:unknown)=>unknown)(h.cells[i]):next}]
  },
  useEffect: (effect:()=>void|(()=>void)) => {
    const i=h.cursor++;if(i in h.cells)return;h.cells[i]=true;const cleanup=effect();if(cleanup)h.cleanups.push(cleanup)
  }
}))
vi.mock('@tarojs/components',()=>({Button:'button',Text:'text',View:'view'}))
vi.mock('@tarojs/taro',()=>({
  useDidShow:(cb:()=>void)=>{h.show=cb},useDidHide:(cb:()=>void)=>{h.hide=cb},
  default:{ env:{USER_DATA_PATH:'wxfile://synthetic-boundary'},getFileSystemManager:()=>({}),
    navigateTo:(options:unknown)=>h.navigate(options),
    eventCenter:{on:(name:string,cb:()=>void)=>{
      if(!h.listeners.has(name))h.listeners.set(name,new Set());h.listeners.get(name)!.add(cb)
    },off:(name:string,cb:()=>void)=>h.listeners.get(name)?.delete(cb)} }
}))
vi.mock('../../platform/taroCareContext',()=>({careScopedKey:(key:string)=>h.scope+key}))
vi.mock('../../platform/taroCboardAccountPort',()=>({taroCboardSessionStore:{load:()=>({user:{id:'synthetic-account'},token:h.token})}}))
vi.mock('../../platform/expressionLocalFileStorage',()=>({EXPRESSION_LOCAL_CLEAR_FILE:'synthetic-clear.json'}))
vi.mock('../../platform/verifiedLocalTextFile',()=>({readOptionalLocalTextFile:()=>{
  h.privacyReads++
  if(h.privacyReads===h.failPrivacyReadAt)throw Error('synthetic transient marker read failure')
  return h.privacy===null?null:JSON.stringify({version:1,denyLegacyMigration:true,generation:h.privacy})
}}))
vi.mock('../../platform/taroSpeechPort',()=>({wechatSpeechPort:{stop:()=>h.speechStop()},wechatTileAudioPort:{stop:()=>h.tileStop()}}))

import Boundary from './CarePageScopeBoundary'

const child={type:'synthetic-workspace',key:'original-A',props:{snapshot:{sentence:'合成林明今晚不回家吃饭',rejected:true,personIds:['same-A','same-B']}}} as any
function render(next=child) {h.cursor=0;return Boundary({children:next}) as any}
function nodes(root:any):any[]{
  if(!root||typeof root!=='object')return[]
  const children=root.props?.children
  return[root,...(Array.isArray(children)?children:[children]).flatMap(nodes)]
}
function find(root:any,id:string) {const node=nodes(root).find(n=>n.props?.id===id);expect(node,id).toBeTruthy();return node}
function emit(name='care-content-changed'){for(const cb of [...(h.listeners.get(name)||[])])cb()}
function foreign(){render();h.scope='synthetic-B:';emit('care-ai-context-changed');return render()}

beforeEach(()=>{
  for(const cleanup of h.cleanups)cleanup()
  h.scope='synthetic-A:';h.token='synthetic-token';h.privacy=null;h.cursor=0;h.cells=[];h.cleanups=[];h.listeners.clear()
  h.navigate.mockReset().mockResolvedValue({});h.speechStop.mockReset();h.tileStop.mockReset()
  h.privacyReads=0;h.failPrivacyReadAt=0
})

test('pausing and returning A retain the exact workspace element and its in-memory snapshot',()=>{
  const first=render(),original=find(first,'care-page-owned-workspace').props.children
  h.scope='synthetic-B:';emit('care-ai-context-changed')
  const paused=render({...child,props:{snapshot:{empty:true}}})
  expect(find(paused,'care-page-owned-workspace').props.style.display).toBe('none')
  expect(find(paused,'care-page-owned-workspace').props.children).toBe(original)
  h.hide();h.scope='synthetic-A:';h.show()
  const resumed=render()
  expect(find(resumed,'care-page-owned-workspace').props.style.display).toBe('block')
  expect(find(resumed,'care-page-owned-workspace').props.children.props.snapshot).toEqual(child.props.snapshot)
})

test('hidden scope events neither stop another page audio nor change the hidden boundary',()=>{
  render();h.hide();h.scope='synthetic-B:';emit('care-ai-context-changed')
  expect(h.speechStop).not.toHaveBeenCalled();expect(h.tileStop).not.toHaveBeenCalled()
  h.show();expect(find(render(),'care-page-owned-workspace').props.style.display).toBe('none')
})

test('content events and double clicks cannot unlock the same in-flight navigation',async()=>{
  let finish:()=>void=()=>{};h.navigate.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve}))
  const view=foreign();find(view,'care-page-open-current').props.onClick()
  emit();find(render(),'care-page-open-current').props.onClick()
  expect(h.navigate).toHaveBeenCalledTimes(1)
  expect(h.navigate.mock.calls[0][0]).toEqual({url:'/pages/index/index'})
  expect(find(render(),'care-page-open-current').props.disabled).toBe(true)
  finish();await Promise.resolve();await Promise.resolve()
})

test('navigation stack failure keeps the original subtree and offers retry without reLaunch',async()=>{
  h.navigate.mockRejectedValue(new Error('synthetic stack full'))
  const view=foreign();find(view,'care-page-open-current').props.onClick()
  await Promise.resolve();await Promise.resolve()
  const failed=render()
  expect(find(failed,'care-page-scope-notice').props.children).toMatch(/原页面仍保留/)
  expect(find(failed,'care-page-owned-workspace').props.children).toBe(child)
  expect(find(failed,'care-page-open-current').props.disabled).toBe(false)
})

test('late navigation failure after hide or another scope cannot change a newer page notice',async()=>{
  let reject:(error:Error)=>void=()=>{};h.navigate.mockImplementation(()=>new Promise((_resolve,r)=>{reject=r}))
  const view=foreign();find(view,'care-page-open-current').props.onClick();h.hide();h.scope='synthetic-C:'
  reject(new Error('synthetic late failure'));await Promise.resolve();await Promise.resolve()
  expect(nodes(render()).some(n=>n.props?.id==='care-page-scope-notice')).toBe(false)
})

test('scope switch during a pending navigation invalidates it but does not let its failure unlock the next one',async()=>{
  const rejects:Array<(error:Error)=>void>=[];h.navigate.mockImplementation(()=>new Promise((_resolve,reject)=>rejects.push(reject)))
  let view=foreign();find(view,'care-page-open-current').props.onClick()
  h.scope='synthetic-C:';emit('care-ai-context-changed');view=render();find(view,'care-page-open-current').props.onClick()
  expect(h.navigate).toHaveBeenCalledTimes(2)
  rejects[0](new Error('old B failure'));await Promise.resolve();await Promise.resolve()
  expect(find(render(),'care-page-open-current').props.disabled).toBe(true)
  rejects[1](new Error('current C failure'));await Promise.resolve();await Promise.resolve()
})

test('a privacy clear marker cannot resume an old page with the same account and profile',()=>{
  render();h.privacy='a'.repeat(64);emit('care-content-changed')
  expect(find(render(),'care-page-owned-workspace').props.style.display).toBe('none')
  h.hide();h.show()
  expect(find(render(),'care-page-owned-workspace').props.style.display).toBe('none')
})

test('transient current-owner read failure keeps recovery controls and can mount the original child',()=>{
  // Capture succeeds, then the first current check fails. It must not become a
  // blank unpaused page or permanently cache an unmounted child.
  h.failPrivacyReadAt=2
  let view=render()
  expect(find(view,'care-page-owned-workspace').props.style.display).toBe('none')
  expect(find(view,'care-page-open-current')).toBeTruthy()
  emit();view=render()
  expect(find(view,'care-page-owned-workspace').props.style.display).toBe('block')
  expect(find(view,'care-page-owned-workspace').props.children).toBe(child)
})

test('navigation error belongs to its paused target and is cleared when that target changes',async()=>{
  h.navigate.mockRejectedValue(new Error('synthetic unavailable route'))
  let view=foreign();find(view,'care-page-open-current').props.onClick()
  await Promise.resolve();await Promise.resolve()
  expect(find(render(),'care-page-scope-notice')).toBeTruthy()
  h.scope='synthetic-C:';emit();view=render()
  expect(nodes(view).some(n=>n.props?.id==='care-page-scope-notice')).toBe(false)
})

test('hiding clears an old navigation failure instead of showing it on the next visit',async()=>{
  h.navigate.mockRejectedValue(new Error('synthetic navigation error'))
  find(foreign(),'care-page-open-current').props.onClick()
  await Promise.resolve();await Promise.resolve()
  expect(find(render(),'care-page-scope-notice')).toBeTruthy()
  h.hide();h.show()
  expect(nodes(render()).some(n=>n.props?.id==='care-page-scope-notice')).toBe(false)
})
