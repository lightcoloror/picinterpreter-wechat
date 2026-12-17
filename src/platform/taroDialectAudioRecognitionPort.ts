import Taro from '@tarojs/taro'

import { apiBaseUrlFor } from '../config/runtimeCapabilities'

import {
  createDialectAudioRecognitionPort,
  type DialectAudioRecorderManager
} from './dialectAudioRecognitionPort'
import { taroCboardSessionStore } from './taroCboardAccountPort'

// SenseVoice defaults to bilingual automatic Mandarin + Cantonese recognition
// via POST ${apiBaseUrl}/sensevoice?lang=auto without requiring account login.
const dialectAsrProvider =
  process.env.TARO_APP_DIALECT_ASR_PROVIDER === 'cboard-api'
    ? 'cboard-api'
    : 'sensevoice'

export const taroDialectAudioRecognitionPort =
  createDialectAudioRecognitionPort({
    provider: dialectAsrProvider,
    apiBaseUrl: apiBaseUrlFor('dialectAsr'),
    getAuthToken: () => taroCboardSessionStore.getAuthToken(),
    getRecorderManager: () =>
      Taro.getRecorderManager() as unknown as DialectAudioRecorderManager,
    getFileSize: async filePath => {
      const result = await Taro.getFileInfo({ filePath })
      if (!('size' in result)) {
        throw new Error('Wechat did not return an audio size')
      }
      return Number(result.size)
    },
    uploadFile: async options => {
      const result = await Taro.uploadFile({
        url: options.url,
        filePath: options.filePath,
        name: options.name,
        header: options.header,
        timeout: options.timeout
      })
      return {
        statusCode: result.statusCode,
        data: result.data
      }
    },
    readFileArrayBuffer: filePath =>
      new Promise((resolve, reject) => {
        Taro.getFileSystemManager().readFile({
          filePath,
          success: result => {
            if (result.data instanceof ArrayBuffer) {
              resolve(result.data)
              return
            }
            reject(new Error('Wechat did not return an audio ArrayBuffer'))
          },
          fail: error => reject(error)
        })
      }),
    requestBinary: async options => {
      const result = await Taro.request({
        url: options.url,
        method: 'POST',
        data: options.data,
        header: options.header,
        timeout: options.timeout,
        dataType: 'json'
      })
      return {
        statusCode: result.statusCode,
        data: result.data
      }
    },
    unlinkFile: filePath =>
      new Promise(resolve => {
        Taro.getFileSystemManager().unlink({
          filePath,
          success: () => resolve(),
          fail: () => resolve()
        })
      }),
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: timer => clearTimeout(timer),
    cancelCleanupDelayMs: 1500
  })
