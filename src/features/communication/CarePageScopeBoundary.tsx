import { createContext, useContext, useEffect, useRef, useState, type ReactElement } from 'react'
import { Button, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow } from '@tarojs/taro'
import { captureCareOperation } from '@cboard-communication-core/careOperationContext'
import { createCarePageOwner, type CarePageOwner } from '../../platform/carePageScope'
import { createCarePageOperationContext } from '../../platform/carePageOperationContext'
import { careScopedKey } from '../../platform/taroCareContext'
import { taroCboardSessionStore } from '../../platform/taroCboardAccountPort'
import { EXPRESSION_LOCAL_CLEAR_FILE } from '../../platform/expressionLocalFileStorage'
import { readOptionalLocalTextFile } from '../../platform/verifiedLocalTextFile'
import { wechatSpeechPort, wechatTileAudioPort } from '../../platform/taroSpeechPort'

const OwnerContext = createContext<CarePageOwner | null>(null)

export function useCarePageOwner() {
  const owner = useContext(OwnerContext)
  if (!owner) throw new Error('Care page owner is required')
  return owner
}

// useRef(factory()) still executes a repository constructor on every render.
// Store a separate initialized cell so null/undefined are also valid results.
export function useCareOwnedRef<T>(factory: () => T): { current: T } {
  const slot = useRef<{ current: T } | null>(null)
  if (slot.current === null) slot.current = { current: factory() }
  return slot.current
}

function identity() {
  const session = taroCboardSessionStore.load()
  return session ? { id: session.user.id, token: session.token } : null
}

function privacyGeneration() {
  const root = String(Taro.env.USER_DATA_PATH || '').replace(/\/+$/, '')
  if (!root) throw new Error('Local data directory unavailable')
  const raw = readOptionalLocalTextFile(Taro.getFileSystemManager(), `${root}/${EXPRESSION_LOCAL_CLEAR_FILE}`)
  if (raw === null) return null
  const marker = JSON.parse(raw)
  if (marker?.version !== 1 || marker.denyLegacyMigration !== true || !/^[a-f0-9]{64}$/.test(marker.generation)) {
    throw new Error('Local privacy boundary unavailable')
  }
  return marker.generation as string
}

export default function CarePageScopeBoundary({ children }: { children: ReactElement }) {
  const owner = useCareOwnedRef(() => createCarePageOwner({
    readScopePrefix: () => careScopedKey(''), readIdentity: identity, readPrivacyGeneration: privacyGeneration
  })).current
  // Reuse the exact child element: boundary notices do not recreate its props or
  // unmount the workspace holding a failed save and its latest in-memory edits.
  const child = useCareOwnedRef(() => children).current
  // One snapshot drives both initial visibility and mounting. A transient
  // current-check read failure must not leave a permanently empty workspace.
  const initiallyCurrent = useCareOwnedRef(() => owner.isCurrent()).current
  const [mounted, setMounted] = useState(initiallyCurrent)
  const page = useCareOwnedRef(createCarePageOperationContext).current
  const foreground = useRef(true)
  const navigation = useRef(0)
  const navigationGuard = useRef<(() => boolean) | null>(null)
  const pending = useRef(false)
  const [paused, setPaused] = useState(!initiallyCurrent)
  const pausedRef = useRef(paused)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const check = () => {
    if (!foreground.current) return
    const current = owner.isCurrent()
    if (current) setMounted(true)
    // Keep a failure only while its exact navigation context is current.
    if (current || !navigationGuard.current?.()) setNotice('')
    setPaused(!current)
    if (!current) {
      if (pending.current && !navigationGuard.current?.()) {
        navigation.current += 1
        pending.current = false
        setBusy(false)
      }
      if (!pausedRef.current) {
        wechatSpeechPort.stop()
        wechatTileAudioPort.stop()
      }
    }
    pausedRef.current = !current
  }
  useDidHide(() => {
    foreground.current = false
    page.hide()
    navigation.current += 1
    navigationGuard.current = null
    pending.current = false
    setBusy(false)
    setNotice('')
  })
  useDidShow(() => { foreground.current = true; page.show(); check() })
  useEffect(() => {
    const events = ['care-ai-context-changed', 'care-identity-changed', 'care-content-changed']
    events.forEach(event => Taro.eventCenter.on(event, check))
    return () => { page.dispose(); events.forEach(event => Taro.eventCenter.off(event, check)) }
  }, [])

  const open = async (url: string) => {
    if (!foreground.current || owner.isCurrent() || pending.current) return
    const ticket = ++navigation.current
    const lifecycle = page.capture()
    let current: () => boolean
    try {
      const targetScope = careScopedKey('')
      const captured = captureCareOperation({ identity,
        isCurrent: () => ticket === navigation.current && lifecycle.isCurrent() && careScopedKey('') === targetScope })
      current = () => { try { return captured() } catch (_) { return false } }
    } catch (_) {
      setNotice('暂时无法核对当前账号和档案，原页面仍保留。请稍后重试。')
      return
    }
    navigationGuard.current = current
    pending.current = true
    setBusy(true)
    setNotice('')
    try {
      // A new Launch page may redirect itself after explicit profile entry. It
      // must never redirect/reLaunch this retained owner page out of the stack.
      await Taro.navigateTo({ url })
    } catch (_) {
      if (current()) setNotice('暂时无法打开新页面，原页面仍保留。请返回已有页面或重试；不会清空当前内容。')
    } finally {
      if (ticket === navigation.current && lifecycle.isCurrent()) {
        pending.current = false
        setBusy(false)
      }
    }
  }

  return <OwnerContext.Provider value={owner}>
    <View id='care-page-owned-workspace' style={{ display: paused ? 'none' : 'block' }}>
      {mounted ? child : null}
    </View>
    {paused && <View className='communication-page'>
      <View className='panel'>
        <Text id='care-page-scope-paused'>本页已暂停，避免把原档案的内容写入当前档案。</Text>
        <Text>如有尚未保存的编辑，它仅保留在本次运行中。请先不要关闭项目；切回原账号和档案后可继续。打开新档案不会清空原页面。</Text>
        <Button id='care-page-open-current' className='button button--primary' disabled={busy}
          onClick={() => { void open('/pages/index/index') }}>打开当前档案</Button>
        <Button id='care-page-select-profile' className='button' disabled={busy}
          onClick={() => { void open('/packages/management/pages/care/index') }}>返回档案选择</Button>
        {notice && <Text id='care-page-scope-notice'>{notice}</Text>}
      </View>
    </View>}
  </OwnerContext.Provider>
}
