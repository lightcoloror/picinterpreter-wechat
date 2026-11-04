import { useEffect, useRef, useState } from 'react'
import { Button, Text, View } from '@tarojs/components'
import Taro, { useDidHide, useDidShow, useRouter } from '@tarojs/taro'
import type { CommunicationPreferences } from '@cboard-communication-core/communicationPreferences'
import type {
  CommunicationServiceReadiness
} from '@cboard-communication-core/serviceReadiness'
import {
  getBoardDTOTilesInDisplayOrder,
  type BoardDTO,
  type TileDTO
} from '@cboard-communication-core/dto'
import type {
  CommunicationHistoryEntry,
  CommunicationSavedPhraseEntry
} from '@cboard-communication-core/repository'
import {
  applyPersonalImagePreferencesToBoards,
  type PersonalImagePreference
} from '@cboard-communication-core/personalImagePreferences'
import type {
  PictogramOrderingState
} from '@cboard-communication-core/pictogramOrdering'
import {
  buildWorkspaceCorrectionMemory
} from '@cboard-communication-core/correctionMemory'
import type {
  ReceiverCorrectionEntry
} from '@cboard-communication-core/receiverLifecycle'

import { careScopedKey, canEditCareLibrary } from '../../../../platform/taroCareContext'
import { createCarePageOperationContext } from '../../../../platform/carePageOperationContext'
import { runtimeCapabilities } from '../../../../config/runtimeCapabilities'
import { getTaroTextAiAvailability, useTaroTextAiAvailability } from '../../../../platform/taroTextAiAvailability'
import type {
  CboardAccountSession,
  CboardApiResult,
  CboardPhoneVerificationChallenge,
  CboardPhoneVerificationConfiguration,
  CboardPhoneVerificationConfirmation
} from '../../../../platform/cboardAccountPort'
import {
  executeCboardAccountDeletion
} from '../../../../platform/accountDeletion'
import { runPostLoginAccountMerge } from '../../../../platform/accountMerge'
import {
  createCommunicationCloudSyncService
} from '../../../../platform/communicationCloudSync'
import {
  taroCboardAccountPort,
  revokeCurrentCboardSession,
  taroCboardSessionStore
} from '../../../../platform/taroCboardAccountPort'
import {
  taroCommunicationNavigationIntent
} from '../../../../platform/taroCommunicationNavigationIntent'
import {
  taroCommunicationPreferencesStore as sharedPreferencesStore
} from '../../../../platform/taroCommunicationPreferencesStore'
import {
  taroPictogramOrderingStore as sharedOrderingStore
} from '../../../../platform/taroPictogramOrderingStore'
import {
  taroCommunicationAiPort
} from '../../../../platform/taroCommunicationAiPort'
import {
  taroCommunicationServiceReadinessPort
} from '../../../../platform/taroCommunicationServiceReadinessPort'
import {
  cboardApiSpeechPort
} from '../../../../platform/taroSpeechPort'
import {
  createTaroCommunicationRepository
} from '../../../../platform/taroCommunicationRepository'
import {
  taroPictureLibraryStore as sharedPictureLibraryStore
} from '../../../../platform/taroPictureLibraryStore'
import CommunicationSettingsPanel from '../../../../features/communication/CommunicationSettingsPanel'
import CompliancePanel from '../../../../features/compliance/CompliancePanel'
import { runCommunicationAiConnectionTest } from '../../../../features/communication/communicationAiConnectionTest'
import HistoryManager from '../../../../features/communication/HistoryManager'
import MatchingDiagnosticsPanel from '../../../../features/communication/MatchingDiagnosticsPanel'
import SavedPhraseManager from '../../../../features/communication/SavedPhraseManager'
import CarePageScopeBoundary, { useCarePageOwner, useCareOwnedRef } from '../../../../features/communication/CarePageScopeBoundary'
import { readSavedPhraseLifeContext } from '../../../../features/communication/savedPhraseNavigation'
import {
  createCommunicationManagementService
} from '../../../../features/communication/management'
import '../../../../features/communication/CommunicationPage.css'

type ManagementView = 'phrases' | 'history' | 'settings' | 'diagnostics'

function normalizeManagementView(value?: string): ManagementView {
  return value === 'phrases' ||
    value === 'history' ||
    value === 'settings' ||
    value === 'diagnostics'
    ? value
    : 'settings'
}

export default function CommunicationManagementPage() {
  return <CarePageScopeBoundary><CommunicationManagementWorkspace /></CarePageScopeBoundary>
}

function CommunicationManagementWorkspace() {
  const owner = useCarePageOwner()
  const router = useRouter()
  const view = normalizeManagementView(router.params.view)
  const repositoryRef = useCareOwnedRef(() => owner.guard(createTaroCommunicationRepository()))
  const taroCommunicationPreferencesStore = useCareOwnedRef(() => owner.guard(sharedPreferencesStore)).current
  const taroPictogramOrderingStore = useCareOwnedRef(() => owner.guard(sharedOrderingStore)).current
  const taroPictureLibraryStore = useCareOwnedRef(() => owner.guard(sharedPictureLibraryStore)).current
  const identityRef = useCareOwnedRef(() =>
    repositoryRef.current.loadCommunicationIdentity()
  )
  const initialBoardsRef = useCareOwnedRef<BoardDTO[]>(() =>
    taroPictureLibraryStore.load()
  )
  const initialPersonalImagesRef = useCareOwnedRef<PersonalImagePreference[]>(() =>
    repositoryRef.current.loadPersonalImagePreferences()
  )
  const initialPersonalizedBoardsRef = useCareOwnedRef(() =>
    applyPersonalImagePreferencesToBoards(
      initialBoardsRef.current,
      initialPersonalImagesRef.current,
      identityRef.current
    )
  )
  const createOwnedManagementService = (ownedBoards: BoardDTO[]) => {
    const service = createCommunicationManagementService({
      getScopeKey: () => careScopedKey('phrase-import'),
      canManage: canEditCareLibrary,
      repository: repositoryRef.current,
      boards: ownedBoards
    })
    return {
      ...owner.guard(service),
      // Unmount must still discard an in-memory preview after its owner became
      // foreign. This method never reads/writes the repository or shared data.
      cancelSavedPhrasesImport: service.cancelSavedPhrasesImport.bind(service)
    }
  }
  const managementServiceRef = useCareOwnedRef(() => createOwnedManagementService(initialPersonalizedBoardsRef.current))
  const cloudSyncServiceRef = useCareOwnedRef(() => owner.guard(
    createCommunicationCloudSyncService({
      repository: repositoryRef.current,
      settingsPort: taroCboardAccountPort
    })
  ))
  const initialSessionRef = useRef<
    CboardAccountSession | null | undefined
  >(undefined)
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = taroCboardSessionStore.load()
  }

  const [boards, setBoards] = useState(initialBoardsRef.current)
  const [personalImages, setPersonalImages] = useState(
    initialPersonalImagesRef.current
  )
  const [preferences, setPreferences] = useState<CommunicationPreferences>(
    () => taroCommunicationPreferencesStore.load()
  )
  const [canRestorePatientDefaults, setCanRestorePatientDefaults] = useState(() =>
    taroCommunicationPreferencesStore.canRestorePatientDefaults())
  const [pictogramOrdering, setPictogramOrdering] =
    useState<PictogramOrderingState>(
      () => taroPictogramOrderingStore.load()
    )
  const [accountSession, setAccountSession] = useState(
    initialSessionRef.current
  )
  const [accountBusy, setAccountBusy] = useState(false)
  const accountOperations = useCareOwnedRef(createCarePageOperationContext).current
  const accountRequestInFlightRef = useRef(false)
  const accountForegroundRef = useRef(true)
  const invalidateAccountOperations = () => {
    accountOperations.hide()
    if (accountForegroundRef.current) accountOperations.show()
    accountRequestInFlightRef.current = false
    setAccountBusy(false)
  }
  useDidHide(() => { accountForegroundRef.current = false; invalidateAccountOperations() })
  useEffect(() => {
    const events = ['care-ai-context-changed', 'care-identity-changed']
    events.forEach(event => Taro.eventCenter.on(event, invalidateAccountOperations))
    return () => {
      events.forEach(event => Taro.eventCenter.off(event, invalidateAccountOperations))
      accountOperations.dispose()
    }
  }, [])
  const accountDeletionInFlightRef = useRef(false)
  const [accountNotice, setAccountNotice] = useState('')
  const [serviceReadiness, setServiceReadiness] =
    useState<CommunicationServiceReadiness | null>(null)
  const [serviceBusy, setServiceBusy] = useState(false)
  const [serviceNotice, setServiceNotice] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiNotice, setAiNotice] = useState('')
  const [aiTestBusy, setAiTestBusy] = useState(false)
  const aiTestPendingRef = useRef(false)
  const aiUiGenerationRef = useRef(0)
  const textAi = useTaroTextAiAvailability()
  const invalidateAiUi = () => {
    aiUiGenerationRef.current += 1
    aiTestPendingRef.current = false
    setAiTestBusy(false)
    setAiBusy(false)
  }
  useDidHide(invalidateAiUi)
  useEffect(invalidateAiUi, [textAi.contextKey])
  const [aiTestNotice, setAiTestNotice] = useState('')
  const [speechVoiceDefault, setSpeechVoiceDefault] = useState('')
  const [speechVoices, setSpeechVoices] = useState<string[]>([])
  const [speechPreviewBusy, setSpeechPreviewBusy] = useState(false)
  const [speechPreviewNotice, setSpeechPreviewNotice] = useState('')
  const speechPreviewGenerationRef = useRef(0)
  const [historyItems, setHistoryItems] = useState(
    () => repositoryRef.current.loadCommunicationHistory()
  )
  const [receiverCorrections, setReceiverCorrections] = useState(
    () => repositoryRef.current.loadReceiverCorrections()
  )
  const [savedPhraseItems, setSavedPhraseItems] = useState(
    () => repositoryRef.current.loadCommunicationSavedPhrases()
  )

  const personalizedBoards = applyPersonalImagePreferencesToBoards(
    boards,
    personalImages,
    identityRef.current
  )
  const correctionMemory = buildWorkspaceCorrectionMemory(
    receiverCorrections,
    { workspaceId: identityRef.current.workspaceId }
  )
  const pageClassName = [
    'communication-page',
    preferences.highContrast ? 'communication-page--high-contrast' : '',
    `communication-page--font-${preferences.fontSize}`,
    `communication-page--grid-${preferences.gridColumns}`
  ].filter(Boolean).join(' ')

  useDidShow(() => {
    accountForegroundRef.current = true
    accountOperations.show()
    if (!owner.isCurrent()) return
    const nextBoards = taroPictureLibraryStore.load()
    const nextPersonalImages =
      repositoryRef.current.loadPersonalImagePreferences()
    setBoards(nextBoards)
    setPersonalImages(nextPersonalImages)
    setPreferences(taroCommunicationPreferencesStore.load())
    setCanRestorePatientDefaults(taroCommunicationPreferencesStore.canRestorePatientDefaults())
    setPictogramOrdering(taroPictogramOrderingStore.load())
    setAccountSession(taroCboardSessionStore.load())
    setHistoryItems(repositoryRef.current.loadCommunicationHistory())
    setReceiverCorrections(
      repositoryRef.current.loadReceiverCorrections()
    )
    setSavedPhraseItems(
      repositoryRef.current.loadCommunicationSavedPhrases()
    )
    managementServiceRef.current = createOwnedManagementService(applyPersonalImagePreferencesToBoards(
        nextBoards,
        nextPersonalImages,
        identityRef.current
      ))
  })

  const close = () => {
    speechPreviewGenerationRef.current += 1
    cboardApiSpeechPort.stop()
    // The retained page refreshes preferences in useDidShow. Keep its exact
    // ordered expression and feedback instead of remounting a recovery prompt.
    void Taro.navigateBack({ delta: 1 }).catch(() => {
      setAccountNotice('暂时无法返回；当前编辑仍保留，请从页面入口主动打开沟通。')
    })
  }

  const settingsScopeKey = owner.keyFor('communication-settings')
  const updatePreferences = (value: CommunicationPreferences) => {
    if (settingsScopeKey !== careScopedKey('communication-settings')) throw new Error('当前档案已切换，请重新打开设置。')
    const saved = taroCommunicationPreferencesStore.save(value)
    setPreferences(saved)
  }
  const restorePatientDefaults = () => {
    if (settingsScopeKey !== careScopedKey('communication-settings')) throw new Error('当前档案已切换，请重新打开设置。')
    const saved = taroCommunicationPreferencesStore.restorePatientDefaults()
    if (settingsScopeKey !== careScopedKey('communication-settings')) throw new Error('当前档案已切换，请重新打开设置。')
    setPreferences(saved)
    return saved
  }

  const movePictogram = (
    boardId: string,
    tileId: string,
    direction: 'up' | 'down'
  ) => {
    const board = boards.find(item => item.id === boardId)
    if (!board) return
    setPictogramOrdering(
      taroPictogramOrderingStore.moveManualOrder(
        getBoardDTOTilesInDisplayOrder(board) as TileDTO[],
        boardId,
        tileId,
        direction
      )
    )
  }

  const applyCloudValue = (value?: {
    savedPhrases: CommunicationSavedPhraseEntry[]
    history: CommunicationHistoryEntry[]
  }) => {
    if (!value) return
    setSavedPhraseItems(value.savedPhrases)
    setHistoryItems(value.history)
  }

  const updateManagedHistory = (
    nextItems: CommunicationHistoryEntry[]
  ) => {
    const remainingIds = new Set(
      nextItems.map(entry => entry.id).filter(Boolean)
    )
    const receiverRecords = repositoryRef.current.loadReceiverRecords()
    const deletedReceiverIds = receiverRecords
      .filter(
        entry =>
          entry.recordStatus === 'confirmed' &&
          !remainingIds.has(entry.id)
      )
      .map(entry => entry.id)
      .filter(Boolean) as string[]
    if (deletedReceiverIds.length) {
      repositoryRef.current.overwriteReceiverRecords(
        receiverRecords.filter(
          entry => !deletedReceiverIds.includes(String(entry.id || ''))
        )
      )
    }
    const deleteAll = historyItems.length > 0 && nextItems.length === 0
    setHistoryItems(nextItems)

    if (accountSession && (deleteAll || deletedReceiverIds.length)) {
      void cloudSyncServiceRef.current
        .deleteReceiverRecords(
          accountSession.token,
          deletedReceiverIds,
          { deleteAll }
        )
        .then(result => {
          if (result.value) setHistoryItems(result.value.history)
          if (!result.ok) setAccountNotice(result.message)
        })
    }
  }

  const recordReceiverCorrection = (entry: ReceiverCorrectionEntry) => {
    try {
      const saved = repositoryRef.current.appendReceiverCorrection(entry)
      if (!saved) return false
      setReceiverCorrections(
        repositoryRef.current.loadReceiverCorrections()
      )
      return true
    } catch (error) {
      return false
    }
  }

  const completeAccountLogin = async (
    result: CboardApiResult<CboardAccountSession>
  ) => {
    if (!owner.isCurrent()) return false
    if (!result.ok || !result.value) {
      setAccountNotice(result.message)
      return false
    }
    const previousSession = taroCboardSessionStore.load()
    const session = taroCboardSessionStore.save(result.value)
    if (!session) {
      setAccountNotice('登录信息无法保存，请检查设备存储后重试。')
      // Persistence did not complete this login. Revoke only a token newly
      // issued for it, not an already existing session or another login token.
      if (result.value.token !== previousSession?.token) {
        await revokeCurrentCboardSession(result.value.token)
      }
      return false
    }
    setAccountSession(session)
    if (process.env.TARO_APP_CARE_COLLABORATION === 'true') {
      setAccountNotice('登录成功，正在选择患者档案。')
      await Taro.reLaunch({ url: '/pages/index/index' })
      return true
    }
    const syncResult = await runPostLoginAccountMerge({
      session,
      repository: repositoryRef.current,
      cloudSync: cloudSyncServiceRef.current,
      confirm: async dialog => {
        const response = await Taro.showModal({
          title: dialog.title,
          content: dialog.content,
          confirmText: dialog.confirmText,
          cancelText: dialog.cancelText
        })
        return Boolean(response.confirm)
      }
    })
    applyCloudValue(syncResult.value)
    setAccountNotice(`${result.message} ${syncResult.message}`)
    return true
  }

  const runAccountLogin = async (
    request: () => Promise<CboardApiResult<CboardAccountSession>>
  ) => {
    if (!owner.isCurrent() || accountBusy || accountRequestInFlightRef.current) return false
    const operation = accountOperations.capture()
    if (!operation.isCurrent()) return false
    accountRequestInFlightRef.current = true
    setAccountBusy(true)
    try {
      const result = await request()
      if (!operation.isCurrent() || !owner.isCurrent()) {
        // Abandon only the newly issued session, never a newer adopted login.
        if (result.ok && result.value?.token &&
            taroCboardSessionStore.load()?.token !== result.value.token) {
          await revokeCurrentCboardSession(result.value.token)
        }
        return false
      }
      return await completeAccountLogin(result)
    } catch (_) {
      if (operation.isCurrent() && owner.isCurrent()) setAccountNotice('登录请求未能完成，请检查网络或设备存储后重试。')
      return false
    } finally {
      if (operation.isCurrent()) {
        accountRequestInFlightRef.current = false
        setAccountBusy(false)
      }
    }
  }

  const loginAccount = (input: {
    email: string
    password: string
  }) => runAccountLogin(() => taroCboardAccountPort.login(input))

  const loginAccountWithPhone = (input: {
    phone: string
    phoneVerificationToken: string
  }) => runAccountLogin(() => taroCboardAccountPort.loginWithPhone(input))

  const registerAccount = async (input: {
    name: string
    email: string
    phone: string
    password: string
    phoneVerificationToken?: string
  }) => {
    if (accountBusy) return false
    setAccountBusy(true)
    try {
      const result = await taroCboardAccountPort.register(input)
      setAccountNotice(result.message)
      return result.ok
    } finally {
      setAccountBusy(false)
    }
  }

  const getPhoneVerificationConfiguration = async (): Promise<
    CboardApiResult<CboardPhoneVerificationConfiguration>
  > => taroCboardAccountPort.getPhoneVerificationConfiguration()

  const requestPhoneVerification = async (input: {
    phone: string
    purpose?: 'registration' | 'login' | 'password-reset'
  }): Promise<CboardApiResult<CboardPhoneVerificationChallenge>> => {
    const result = await taroCboardAccountPort.requestPhoneVerification(input)
    setAccountNotice(result.message)
    return result
  }

  const confirmPhoneVerification = async (input: {
    challengeId: string
    phone: string
    code: string
    purpose?: 'registration' | 'login' | 'password-reset'
  }): Promise<CboardApiResult<CboardPhoneVerificationConfirmation>> => {
    const result = await taroCboardAccountPort.confirmPhoneVerification(input)
    setAccountNotice(result.message)
    return result
  }

  const requestPasswordReset = async (input: { email: string }) => {
    if (accountBusy) return false
    setAccountBusy(true)
    try {
      const result = await taroCboardAccountPort.requestPasswordReset(input)
      setAccountNotice(result.message)
      return result.ok
    } finally {
      setAccountBusy(false)
    }
  }

  const resendVerificationEmail = async (input: { email: string }) => {
    if (accountBusy) return false
    setAccountBusy(true)
    try {
      const result = await taroCboardAccountPort.resendVerificationEmail(input)
      setAccountNotice(result.message)
      return result.ok
    } finally {
      setAccountBusy(false)
    }
  }

  const resetPasswordWithPhone = async (input: {
    phone: string
    phoneVerificationToken: string
    password: string
  }) => {
    if (accountBusy) return false
    setAccountBusy(true)
    try {
      const result =
        await taroCboardAccountPort.resetPasswordWithPhone(input)
      setAccountNotice(result.message)
      return result.ok
    } finally {
      setAccountBusy(false)
    }
  }

  const syncAccount = async () => {
    if (!owner.isCurrent()) return
    if (!accountSession || accountBusy) {
      if (!accountSession) setAccountNotice('请先登录，再同步云端数据。')
      return
    }
    setAccountBusy(true)
    try {
      const result = await cloudSyncServiceRef.current.sync(
        accountSession.token,
        { accountUserId: accountSession.user.id }
      )
      if (!owner.isCurrent()) return
      applyCloudValue(result.value)
      setAccountNotice(result.message)
    } finally {
      setAccountBusy(false)
    }
  }

  const uploadAccount = async () => {
    if (!owner.isCurrent()) return
    if (!accountSession || accountBusy) {
      if (!accountSession) setAccountNotice('请先登录，再上传本机数据。')
      return
    }
    setAccountBusy(true)
    try {
      const result = await cloudSyncServiceRef.current.upload(
        accountSession.token,
        { accountUserId: accountSession.user.id }
      )
      if (!owner.isCurrent()) return
      applyCloudValue(result.value)
      setAccountNotice(result.message)
    } finally {
      setAccountBusy(false)
    }
  }

  const logoutAccount = async () => {
    if (!owner.isCurrent() || accountBusy || accountRequestInFlightRef.current) return
    const operation = accountOperations.capture()
    if (!operation.isCurrent()) return
    accountRequestInFlightRef.current = true
    setAccountBusy(true)
    try {
      const revoked = !accountSession || await revokeCurrentCboardSession(accountSession.token)
      if (!operation.isCurrent() || !owner.isCurrent()) {
        // Cancelling a page operation cannot undo an already completed server
        // logout. Remove only its exact still-current credential; a new login
        // (including the same user with a new token) must remain untouched.
        const current = taroCboardSessionStore.load()
        if (revoked && accountSession && current?.token === accountSession.token &&
            current.user.id === accountSession.user.id) taroCboardSessionStore.clear()
        return
      }
      if (!taroCboardSessionStore.clear()) {
        setAccountNotice(revoked
          ? '云端会话已撤销，但本机登录信息未能清除。请检查设备存储后重试退出。'
          : '本机登录信息未能清除，云端撤销也未确认。请检查设备存储并联网后重试退出。')
        return
      }
      setAccountSession(null)
      setAccountNotice(revoked ? '当前设备已退出，其他设备不受影响。' : '本机已退出，但云端撤销未确认；联网后请在设备管理中撤销该设备。')
    } catch (_) {
      if (operation.isCurrent() && owner.isCurrent()) setAccountNotice('无法确认本机退出是否完成，请检查设备存储后重试退出。')
    } finally {
      if (operation.isCurrent()) {
        accountRequestInFlightRef.current = false
        setAccountBusy(false)
      }
    }
  }

  const deleteAccount = async () => {
    if (!accountSession || accountBusy || accountDeletionInFlightRef.current) {
      if (!accountSession) setAccountNotice('请先登录，再删除云端账号。')
      return false
    }

    accountDeletionInFlightRef.current = true
    setAccountBusy(true)
    try {
      const result = await executeCboardAccountDeletion({
        session: accountSession,
        accountPort: taroCboardAccountPort,
        clearSession: () => taroCboardSessionStore.clear(),
        confirm: async () => {
          const confirmation = await Taro.showModal({
            title: '永久删除 CBoard 云端账号',
            content:
              '此操作无法撤销。云端账号和同步数据会被删除；当前设备上的图卡、家庭图片和沟通历史仍会保留。',
            confirmText: '永久删除',
            confirmColor: '#b91c1c',
            cancelText: '取消'
          })
          return Boolean(confirmation.confirm)
        },
        confirmFamilyClose: async familyIds => {
          const confirmation = await Taro.showModal({
            title: '同时关闭家庭并删除云端账号',
            content:
              `将关闭这 ${familyIds.length} 个家庭，并删除对应云端资料及账号。` +
              '本机图卡、图片和沟通历史仍保留。',
            confirmText: '确认关闭',
            confirmColor: '#b91c1c',
            cancelText: '取消'
          })
          return Boolean(confirmation.confirm)
        }
      })
      if (result.deleted) setAccountSession(null)
      setAccountNotice(result.message)
      return result.deleted
    } finally {
      accountDeletionInFlightRef.current = false
      setAccountBusy(false)
    }
  }

  const checkServiceReadiness = async () => {
    if (serviceBusy) return
    setServiceBusy(true)
    try {
      const result = await taroCommunicationServiceReadinessPort.check()
      setServiceReadiness(result.value || null)
      setServiceNotice(result.message)
    } finally {
      setServiceBusy(false)
    }
  }

  const checkAiService = async () => {
    if (aiBusy || aiTestPendingRef.current) return
    const generation = ++aiUiGenerationRef.current
    const contextKey = getTaroTextAiAvailability().contextKey
    setAiBusy(true)
    try {
      const result = await taroCommunicationAiPort.health()
      const usageResult = result.ok
        ? await taroCommunicationAiPort.usage()
        : null
      if (generation !== aiUiGenerationRef.current || contextKey !== getTaroTextAiAvailability().contextKey) return
      if (!result.ok || !result.value) {
        setSpeechVoiceDefault('')
        setSpeechVoices([])
        setAiNotice(result.message)
        return
      }
      setSpeechVoiceDefault(runtimeCapabilities.aiFeatures ? result.value.speechVoice : '')
      setSpeechVoices(runtimeCapabilities.aiFeatures ? result.value.speechVoices : [])
      const voiceWasRemoved = Boolean(
        runtimeCapabilities.aiFeatures && result.value.speechConfigured &&
        result.value.speechVoices.length &&
        preferences.speechVoice &&
        !result.value.speechVoices.includes(preferences.speechVoice)
      )
      if (voiceWasRemoved) {
        updatePreferences({ ...preferences, speechVoice: '' })
        setSpeechPreviewNotice(
          '之前选择的音色已不在服务器清单中，已恢复服务器默认音色。'
        )
      }
      if (
        !result.value.configured &&
        !result.value.speechConfigured &&
        !result.value.dialectAsrConfigured &&
        !result.value.backgroundRemovalConfigured
      ) {
        setAiNotice('cboard-api 尚未配置可选增强服务，当前继续使用本地能力。')
        return
      }
      const capabilities: string[] = []
      if (result.value.configured) {
        capabilities.push(
          `AI：${result.value.provider} / ${result.value.model}`
        )
      }
      if (result.value.imageAiConfigured) {
        capabilities.push('图片识字与图卡建议：已配置同一图片 AI 模型')
      }
      if (result.value.dialectAsrConfigured) {
        capabilities.push(
          `粤语录音识别：${result.value.dialectAsrProvider} / ${result.value.dialectAsrEngine}`
        )
      }
      if (result.value.backgroundRemovalConfigured) {
        capabilities.push(
          `图片去背景：${result.value.backgroundRemovalProvider}`
        )
      }
      if (result.value.speechConfigured) {
        capabilities.push(
          `语音回退：${result.value.speechProvider} / ${result.value.speechModel} / ${result.value.speechVoices.length} 个音色`
        )
      }
      if (result.value.enhancementRateLimitEnabled) {
        capabilities.push(
          `增强服务额度：每分钟 ${result.value.enhancementPointsPerMinute} 点 / 每月 ${result.value.enhancementMonthlyPoints} 点`
        )
      }
      if (result.value.aiTokenQuotaEnabled) {
        capabilities.push(
          `AI Token 月额度：${result.value.aiMonthlyTokenQuota}`
        )
      }
      if (usageResult && usageResult.ok && usageResult.value) {
        const usage = usageResult.value
        if (usage.tokenQuota && usage.tokenQuota.enabled) {
          capabilities.push(
            `AI Token 剩余（${usage.tokenQuota.month}）：${usage.tokenQuota.remainingTokens} / ${usage.tokenQuota.limitTokens}`
          )
        }
        capabilities.push(
          usage.requestCount > 0
            ? `AI 用量（${usage.month}）：${usage.totalTokens} 个服务商回报 Token / ${usage.requestCount} 次调用${
                usage.unreportedRequestCount > 0
                  ? `，其中 ${usage.unreportedRequestCount} 次未回报 Token`
                  : ''
              }`
            : `AI 用量（${usage.month}）：暂无计量模型调用`
        )
      }
      setAiNotice('服务器配置状态（不代表本版本已开放）：' + capabilities.join('；'))
    } finally {
      if (generation === aiUiGenerationRef.current) setAiBusy(false)
    }
  }

  const testAiConnection = async () => {
    if (aiTestPendingRef.current) return
    const availability = getTaroTextAiAvailability()
    if (!availability.available) { setAiTestNotice(availability.message); return }
    const generation = ++aiUiGenerationRef.current
    aiTestPendingRef.current = true
    setAiTestBusy(true)
    try {
      const result = await runCommunicationAiConnectionTest(
        taroCommunicationAiPort
      )
      if (generation === aiUiGenerationRef.current && availability.contextKey === getTaroTextAiAvailability().contextKey)
        setAiTestNotice(result.message)
    } finally {
      if (generation === aiUiGenerationRef.current) {
        aiTestPendingRef.current = false
        setAiTestBusy(false)
      }
    }
  }

  const previewSpeechVoice = async (voice: string) => {
    if (speechPreviewBusy) {
      speechPreviewGenerationRef.current += 1
      cboardApiSpeechPort.stop()
      setSpeechPreviewBusy(false)
      setSpeechPreviewNotice('试听已停止。')
      return
    }
    if (!accountSession) {
      setSpeechPreviewNotice('请先登录 CBoard 账号，再试听服务端音色。')
      return
    }
    if (!voice || !speechVoices.includes(voice)) {
      setSpeechPreviewNotice('当前音色不在服务器允许清单中，请重新检测。')
      return
    }

    const generation = ++speechPreviewGenerationRef.current
    setSpeechPreviewBusy(true)
    setSpeechPreviewNotice('正在生成并试听服务端后备音色…')
    const result = await cboardApiSpeechPort.speak(
      '你好，我是图语家。这是服务端后备音色试听。',
      {
        rate: preferences.speechRate,
        voice
      }
    )
    if (generation !== speechPreviewGenerationRef.current) return
    setSpeechPreviewBusy(false)
    setSpeechPreviewNotice(result.message)
  }

  const reusePhrase = (entry: CommunicationSavedPhraseEntry) => {
    if (!owner.isCurrent()) return
    if (!entry.id) return
    if (
      taroCommunicationNavigationIntent.save({
        reuseSavedPhraseId: entry.id
      })
    ) {
      close()
    }
  }

  const replayOnboarding = () => {
    updatePreferences({
      ...preferences,
      onboardingComplete: false
    })
    close()
  }

  const title =
    view === 'phrases'
      ? '常用语管理'
      : view === 'history'
        ? '全部沟通历史'
        : view === 'diagnostics'
          ? '图文匹配诊断'
          : '照护设置'

  return (
    <View className={pageClassName}>
      {process.env.TARO_APP_CARE_COLLABORATION === 'true' && <Button onClick={() => Taro.navigateTo({ url: '/packages/management/pages/care/index' })}>患者档案与家庭协作</Button>}
      <View className='utility-page__header'>
        <View>
          <Text className='utility-page__eyebrow'>图语家 · 照护工具</Text>
          <Text className='utility-page__title'>{title}</Text>
        </View>
        <Button className='utility-page__back' onClick={close}>
          返回沟通
        </Button>
      </View>

      {view === 'phrases' && (
        <SavedPhraseManager
          key={owner.keyFor('phrase-manager')}
          initialLifeContext={readSavedPhraseLifeContext(router.params.lifeContext)}
          service={managementServiceRef.current}
          items={savedPhraseItems}
          speechRate={preferences.speechRate}
          onItemsChange={setSavedPhraseItems}
          onReuse={reusePhrase}
        />
      )}
      {view === 'history' && (
        <HistoryManager
          service={managementServiceRef.current}
          items={historyItems}
          boards={personalizedBoards}
          receiverCorrections={receiverCorrections}
          speechRate={preferences.speechRate}
          onItemsChange={updateManagedHistory}
          onRecordReceiverCorrection={recordReceiverCorrection}
        />
      )}
      {view === 'diagnostics' && (
        <MatchingDiagnosticsPanel
          boards={personalizedBoards}
          correctionMemory={correctionMemory}
        />
      )}
      {view === 'settings' && (
        <>
        <CommunicationSettingsPanel
          key={settingsScopeKey}
          boards={boards}
          value={preferences}
          pictogramOrdering={pictogramOrdering}
          accountConfigured={taroCboardAccountPort.configured}
          accountSession={accountSession}
          accountBusy={accountBusy}
          accountNotice={accountNotice}
          serviceConfigured={taroCommunicationServiceReadinessPort.configured}
          serviceReadiness={serviceReadiness}
          serviceBusy={serviceBusy}
          serviceNotice={serviceNotice}
          aiConfigured={taroCommunicationAiPort.configured}
          aiBusy={aiBusy}
          aiNotice={aiNotice}
          aiTestBusy={aiTestBusy}
          aiTestNotice={aiTestNotice}
          speechVoiceDefault={speechVoiceDefault}
          speechVoices={speechVoices}
          speechPreviewBusy={speechPreviewBusy}
          speechPreviewNotice={speechPreviewNotice}
          onChange={updatePreferences}
          canRestorePatientDefaults={canRestorePatientDefaults}
          onRestorePatientDefaults={restorePatientDefaults}
          onMovePictogram={movePictogram}
          onAccountLogin={loginAccount}
          onAccountPhoneLogin={loginAccountWithPhone}
          onAccountRegister={registerAccount}
          onGetPhoneVerificationConfiguration={
            getPhoneVerificationConfiguration
          }
          onRequestPhoneVerification={requestPhoneVerification}
          onConfirmPhoneVerification={confirmPhoneVerification}
          onAccountRequestPasswordReset={requestPasswordReset}
          onAccountResendVerificationEmail={resendVerificationEmail}
          onAccountResetPasswordWithPhone={resetPasswordWithPhone}
          onAccountDelete={deleteAccount}
          onAccountLogout={logoutAccount}
          onAccountSync={syncAccount}
          onAccountUpload={uploadAccount}
          onCheckService={checkServiceReadiness}
          onCheckAi={checkAiService}
          onTestAi={testAiConnection}
          onPreviewSpeechVoice={previewSpeechVoice}
          onOpenPictureLibraryManagement={() => {
            void Taro.navigateTo({
              url: '/packages/backup/pages/personal-images/index'
            })
          }}
          onOpenPictureLibraryBackup={() => {
            void Taro.navigateTo({
              url: '/packages/backup/pages/library/index'
            })
          }}
          onReplayOnboarding={replayOnboarding}
        />
        <CompliancePanel />
        </>
      )}
    </View>
  )
}
