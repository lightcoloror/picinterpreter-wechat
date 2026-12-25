import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, test, vi } from 'vitest'
import {
  buildLocalDialectNormalization,
  hasLocalDialectNormalization
} from '@cboard-communication-core/dialectNormalization'
import { buildReceiverHistoryEntry } from '@cboard-communication-core/receiverPipeline'
import { withReceiverRepair } from '@cboard-communication-core/receiverRepair'

import { DEFAULT_BOARD_FIXTURES } from '../../fixtures/defaultBoard'
import {
  createEmptyReceiverSession,
  formatReceiverSegmentation,
  runReceiverSession,
  updateReceiverInput
} from './receiverSession'

const RECEIVER_FILE = path.resolve(__dirname, 'ReceiverWorkspace.tsx')
const RECEIVER_SOURCE = fs.readFileSync(RECEIVER_FILE, 'utf8')
const RECEIVER_AST = ts.createSourceFile(
  RECEIVER_FILE,
  RECEIVER_SOURCE,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX
)

function extractReceiverSymbol<T>(
  name: string,
  context: Record<string, unknown>
): T {
  let source: string | undefined
  function visit(node: ts.Node) {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(RECEIVER_AST) === name &&
      node.initializer
    ) {
      source = node.initializer.getText(RECEIVER_AST)
    }
    ts.forEachChild(node, visit)
  }
  visit(RECEIVER_AST)
  expect(source, `Expected symbol ${name} in ReceiverWorkspace.tsx`).toBeTruthy()
  const box: Record<string, unknown> = { module: { exports: {} as T } }
  Object.defineProperties(box, Object.getOwnPropertyDescriptors(context))
  const transpiled = ts.transpileModule(`module.exports = ${source}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 }
  }).outputText
  vm.runInNewContext(transpiled, box)
  return (box.module as { exports: T }).exports
}

function createVoiceHarness(options: {
  senseVoiceConfigured: boolean
  initialConsent?: boolean
  modalConfirm?: boolean
  senseVoiceResult?: {
    ok: boolean
    message: string
    detectedLang?: 'yue' | 'zh' | 'auto'
    value?: { text: string }
  }
  wechatSiResult?: { ok: boolean; text: string; message: string }
}) {
  const storage = new Map<string, unknown>()
  if (typeof options.initialConsent === 'boolean') {
    storage.set('tuyujia_voice_asr_consent_v1', options.initialConsent)
  }
  let session = createEmptyReceiverSession()
  let dialectSourceText = ''
  let notice = ''
  let dialectAudioPhase: 'idle' | 'recording' | 'recognizing' = 'idle'
  let isListening = false
  const missingTokenCalls: Array<{
    tokens: string[]
    rawText: string
    scene: string
  }> = []
  const openDisplaySpy = vi.fn()
  const showModal = vi.fn(async () => ({
    confirm: options.modalConfirm ?? true,
    cancel: !(options.modalConfirm ?? true)
  }))
  const getStorageSync = vi.fn((key: string) => storage.get(key))
  const setStorageSync = vi.fn((key: string, value: unknown) => {
    storage.set(key, value)
  })

  let resolveSenseVoice:
    | ((value: {
        ok: boolean
        message: string
        detectedLang?: 'yue' | 'zh' | 'auto'
        value?: { text: string }
      }) => void)
    | null = null
  const senseVoiceStart = vi.fn(
    () =>
      new Promise(resolve => {
        if (options.senseVoiceResult) {
          resolve(options.senseVoiceResult)
        } else {
          resolveSenseVoice = resolve
        }
      })
  )
  const senseVoiceStop = vi.fn()
  const senseVoiceCancel = vi.fn()

  const wechatStart = vi.fn(async () => {
    return (
      options.wechatSiResult || {
        ok: true,
        text: '我想喝水',
        message: '语音识别完成。'
      }
    )
  })
  const wechatStop = vi.fn()
  const wechatCancel = vi.fn()

  const context: Record<string, unknown> = {
    VOICE_ASR_CONSENT_STORAGE_KEY: 'tuyujia_voice_asr_consent_v1', // gitleaks:allow
    preparationMode: false,
    boards: DEFAULT_BOARD_FIXTURES,
    missingTokenRecords: [],
    correctionMemory: { rules: [] },
    repairSource: null,
    activeDraftRef: { current: null },
    dialectAudioGenerationRef: { current: 0 },
    dialectGenerationRef: { current: 0 },
    recognitionGenerationRef: { current: 0 },
    voiceConsentPendingRef: { current: false },
    get dialectAudioPhase() {
      return dialectAudioPhase
    },
    get isListening() {
      return isListening
    },
    get session() {
      return session
    },
    Taro: {
      getStorageSync,
      setStorageSync,
      showModal
    },
    taroDialectAudioRecognitionPort: {
      configured: options.senseVoiceConfigured,
      start: senseVoiceStart,
      stop: senseVoiceStop,
      cancel: senseVoiceCancel
    },
    wechatRecognitionPort: {
      available: true,
      start: wechatStart,
      stop: wechatStop,
      cancel: wechatCancel
    },
    hasLocalDialectNormalization,
    buildLocalDialectNormalization,
    runReceiverSession,
    formatReceiverSegmentation,
    buildReceiverHistoryEntry,
    withReceiverRepair,
    createEmptyReceiverSession,
    updateReceiverInput,
    setSession: (next: unknown) => {
      session =
        typeof next === 'function'
          ? (next as (current: typeof session) => typeof session)(session)
          : (next as typeof session)
    },
    setSegmentationDraft: vi.fn(),
    closePictogramPicker: vi.fn(),
    setDialectSourceText: (value: string) => {
      dialectSourceText = value
    },
    setDialectAudioPhase: (value: 'idle' | 'recording' | 'recognizing') => {
      dialectAudioPhase = value
    },
    setIsListening: (value: boolean) => {
      isListening = value
    },
    setIsDialectNormalizing: vi.fn(),
    clearRecognitionActivity: vi.fn(),
    markRecognitionActivity: vi.fn(),
    setNotice: (value: string) => {
      notice = value
    },
    setActiveDraft: vi.fn(),
    setDraftSaveError: vi.fn(),
    onCreateDraft: vi.fn((entry: unknown) => ({
      ...(entry as Record<string, unknown>),
      id: 'draft-1',
      recordStatus: 'draft'
    })),
    onUpdateDraft: vi.fn((draft: unknown, entry: unknown) => ({
      ...(draft as Record<string, unknown>),
      ...(entry as Record<string, unknown>)
    })),
    onRecordMissingTokens: vi.fn(
      (payload: { tokens: string[]; rawText: string; scene: string }) => {
        missingTokenCalls.push(payload)
        return true
      }
    ),
    onOpenDisplay: openDisplaySpy
  }

  context.handleMatchForText = extractReceiverSymbol(
    'handleMatchForText',
    context
  )
  context.applyVoiceRecognitionText = extractReceiverSymbol(
    'applyVoiceRecognitionText',
    context
  )
  const handleVoiceInput = extractReceiverSymbol<() => Promise<void>>(
    'handleVoiceInput',
    context
  )

  return {
    handleVoiceInput,
    applyVoiceRecognitionText: context.applyVoiceRecognitionText as (
      text: string
    ) => void,
    showModal,
    getStorageSync,
    setStorageSync,
    senseVoiceStart,
    senseVoiceStop,
    wechatStart,
    wechatStop,
    missingTokenCalls,
    openDisplaySpy,
    storage,
    resolveSenseVoice: (value: {
      ok: boolean
      message: string
      detectedLang?: 'yue' | 'zh' | 'auto'
      value?: { text: string }
    }) => resolveSenseVoice?.(value),
    getState: () => ({
      session,
      dialectSourceText,
      notice,
      dialectAudioPhase,
      isListening
    })
  }
}

describe('ReceiverWorkspace unified auto-language voice flow (Option 1)', () => {
  test('removes manual Cantonese and per-recording consent switches while preserving unified controls', () => {
    expect(RECEIVER_SOURCE).not.toContain('receiver-cantonese-mode-switch')
    expect(RECEIVER_SOURCE).not.toContain(
      'receiver-dialect-audio-consent-switch'
    )
    expect(RECEIVER_SOURCE).not.toContain('receiver-dialect-audio-button')
    expect(RECEIVER_SOURCE).not.toContain('粤语输入与转图卡词')
    expect(RECEIVER_SOURCE).toContain('receiver-voice-input-button')
    expect(RECEIVER_SOURCE).toContain('receiver-voice-capability-hint')
    expect(RECEIVER_SOURCE).toContain('支持普通话 / 粤语自动识别')
    expect(RECEIVER_SOURCE).toContain('普通话语音输入')
    expect(RECEIVER_SOURCE).toContain('receiver-dialect-detected-notice')
    expect(RECEIVER_SOURCE).toContain('receiver-normalize-dialect-button')
    expect(RECEIVER_SOURCE).toContain('receiver-restore-dialect-source-button')
    expect(RECEIVER_SOURCE).toContain('tuyujia_voice_asr_consent_v1')
  })

  test('asks one-time privacy consent modal on first SenseVoice tap, persists on confirm, and skips modal afterwards', async () => {
    const harness = createVoiceHarness({
      senseVoiceConfigured: true,
      modalConfirm: true
    })

    await harness.handleVoiceInput()

    expect(harness.showModal).toHaveBeenCalledTimes(1)
    expect(harness.showModal).toHaveBeenCalledWith({
      title: '语音识别说明',
      content:
        '录音将临时发送至图语家语音识别服务转为文字（支持普通话与粤语自动识别），服务端不保存录音。',
      confirmText: '同意并开始',
      cancelText: '暂不使用'
    })
    expect(harness.setStorageSync).toHaveBeenCalledWith(
      'tuyujia_voice_asr_consent_v1',
      true
    )
    expect(harness.senseVoiceStart).toHaveBeenCalledWith({ consent: true })
    expect(harness.getState().dialectAudioPhase).toBe('recording')

    // Tap again while recording stops & uploads
    await harness.handleVoiceInput()
    expect(harness.senseVoiceStop).toHaveBeenCalledTimes(1)
    expect(harness.getState().dialectAudioPhase).toBe('recognizing')

    harness.resolveSenseVoice({
      ok: true,
      message: '语音识别原文已返回，请人工确认。',
      detectedLang: 'zh',
      value: { text: '我想喝水' }
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(harness.getState().dialectAudioPhase).toBe('idle')
    expect(harness.getState().session.inputText).toBe('我想喝水')

    // Subsequent tap uses persisted consent without showing modal again
    await harness.handleVoiceInput()
    expect(harness.showModal).toHaveBeenCalledTimes(1)
    expect(harness.senseVoiceStart).toHaveBeenCalledTimes(2)
  })

  test('cancelling privacy consent keeps manual typing usable without error or recording', async () => {
    const harness = createVoiceHarness({
      senseVoiceConfigured: true,
      modalConfirm: false
    })

    await harness.handleVoiceInput()

    expect(harness.showModal).toHaveBeenCalledTimes(1)
    expect(harness.setStorageSync).not.toHaveBeenCalled()
    expect(harness.senseVoiceStart).not.toHaveBeenCalled()
    expect(harness.getState().dialectAudioPhase).toBe('idle')
    expect(harness.getState().notice).toBe('')
  })

  test('auto-normalizes Cantonese voice transcript to pictograms with raw source preserved and zero raw-Cantonese missing-token pollution', async () => {
    const harness = createVoiceHarness({
      senseVoiceConfigured: true,
      initialConsent: true,
      senseVoiceResult: {
        ok: true,
        message: '语音识别原文已返回，请人工确认。',
        detectedLang: 'yue',
        value: { text: '我唔舒服，想飲水' }
      }
    })

    await harness.handleVoiceInput()
    await Promise.resolve()
    await Promise.resolve()

    const state = harness.getState()
    expect(state.dialectSourceText).toBe('我唔舒服，想飲水')
    expect(state.session.inputText).toBe('我不舒服，想喝水')
    expect(state.session.matched).toBe(true)
    expect(state.session.reviewItems.length).toBeGreaterThan(0)
    expect(state.notice).toBe(
      '已自动将粤语「我唔舒服，想飲水」转为图卡词，请核对后展示'
    )
    expect(harness.openDisplaySpy).not.toHaveBeenCalled()
    const recordedTokens = harness.missingTokenCalls.flatMap(call => call.tokens)
    expect(recordedTokens).not.toContain('唔')
    expect(recordedTokens).not.toContain('飲')
    expect(recordedTokens).not.toContain('唔舒服')
    expect(recordedTokens).not.toContain('飲水')
  })

  test('passes Mandarin voice transcript straight to matching and clears stale dialectSourceText', async () => {
    const harness = createVoiceHarness({
      senseVoiceConfigured: true,
      initialConsent: true
    })

    harness.applyVoiceRecognitionText('返屋企食飯')
    expect(harness.getState().dialectSourceText).toBe('返屋企食飯')
    expect(harness.getState().session.inputText).toBe('回家吃饭')

    harness.applyVoiceRecognitionText('想喝水')
    const state = harness.getState()
    expect(state.dialectSourceText).toBe('')
    expect(state.session.inputText).toBe('想喝水')
    expect(state.session.outputPreview.map(item => item.label)).toEqual([
      '想',
      '喝',
      '水'
    ])
    expect(harness.openDisplaySpy).not.toHaveBeenCalled()
  })

  test('auto-normalizes updated shared-core Cantonese phrases (同埋 / 沖涼同瞓覺) without altering Mandarin words (同学/同意/同时)', () => {
    const harness = createVoiceHarness({
      senseVoiceConfigured: true,
      initialConsent: true
    })

    harness.applyVoiceRecognitionText('沖涼同瞓覺')
    expect(harness.getState().dialectSourceText).toBe('沖涼同瞓覺')
    expect(harness.getState().session.inputText).toBe('洗澡和睡觉')
    expect(harness.getState().notice).toBe(
      '已自动将粤语「沖涼同瞓覺」转为图卡词，请核对后展示'
    )

    harness.applyVoiceRecognitionText('食藥同埋飲水')
    expect(harness.getState().dialectSourceText).toBe('食藥同埋飲水')
    expect(harness.getState().session.inputText).toBe('吃药和喝水')

    harness.applyVoiceRecognitionText('同学同意同时来')
    expect(harness.getState().dialectSourceText).toBe('')
    expect(harness.getState().session.inputText).toBe('同学同意同时来')
  })

  test('falls back cleanly to WechatSI when SenseVoice is not configured', async () => {
    const harness = createVoiceHarness({
      senseVoiceConfigured: false,
      wechatSiResult: {
        ok: true,
        text: '想喝水',
        message: '语音识别完成。'
      }
    })

    await harness.handleVoiceInput()
    await Promise.resolve()
    await Promise.resolve()

    expect(harness.showModal).not.toHaveBeenCalled()
    expect(harness.senseVoiceStart).not.toHaveBeenCalled()
    expect(harness.wechatStart).toHaveBeenCalledTimes(1)
    expect(harness.getState().session.inputText).toBe('想喝水')
    expect(harness.getState().session.matched).toBe(true)
  })
})
