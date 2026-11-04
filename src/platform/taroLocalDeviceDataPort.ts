import { isFavoriteLocalFileName } from './favoriteLocalFileStorage'
import { createTaroFavoriteLocalFileStorage } from './taroFavoriteLocalFileStorage'
import Taro from '@tarojs/taro'
import { isExpressionLocalFileName } from './expressionLocalFileStorage'
import { createTaroExpressionLocalFileStorage } from './taroExpressionLocalFileStorage'
import { createTaroReceiverLocalFileStorage } from './taroReceiverLocalFileStorage'
import { isReceiverLocalFileName } from './receiverLocalFileStorage'

import {
  createLocalDeviceDataPort,
  isGeneratedLocalDataFileName
} from './localDeviceDataPort'

const fs = Taro.getFileSystemManager()

function getUserDataPath() {
  const path = String(Taro.env.USER_DATA_PATH || '').trim()
  if (!path) {
    throw new TypeError('Wechat user data path is unavailable')
  }
  return path
}

function isMissingFileError(error: unknown) {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return true
  const message = String(
    error && typeof error === 'object' && 'errMsg' in error
      ? (error as { errMsg?: unknown }).errMsg
      : error || ''
  ).toLocaleLowerCase()
  return message.includes('no such file') || message.includes('not exist')
}

function assertRemoved(path: string) {
  try {
    fs.accessSync(path)
  } catch (error) {
    if (isMissingFileError(error)) return
    throw error
  }
  throw new Error('本机资料尚未完整删除，请重试。')
}

function unlinkFile(filePath: string) {
  return new Promise<void>((resolve, reject) => {
    fs.unlink({
      filePath,
      success: () => resolve(),
      fail: reject
    })
  })
}

async function removeFile(filePath: string) {
  try {
    await Taro.removeSavedFile({ filePath })
  } catch (error) {
    try {
      await unlinkFile(filePath)
    } catch (unlinkError) {
      if (!isMissingFileError(unlinkError)) throw unlinkError
    }
  }
  assertRemoved(filePath)
}

function listGeneratedFiles() {
  const userDataPath = getUserDataPath()
  return new Promise<string[]>((resolve, reject) => {
    fs.readdir({
      dirPath: userDataPath,
      success: result =>
        resolve(
          result.files
            .filter(name => isGeneratedLocalDataFileName(name) && !isExpressionLocalFileName(name) && !isReceiverLocalFileName(name) && !isFavoriteLocalFileName(name))
            .map(name => userDataPath + '/' + name)
        ),
      fail: error => {
        if (isMissingFileError(error)) {
          resolve([])
          return
        }
        reject(error)
      }
    })
  })
}

async function removePictureLibraryRoot() {
  const userDataPath = getUserDataPath()
  // Full-device clear includes every account/profile library, not just guest.
  // Only exact application-generated directory names are eligible.
  const roots = ['picture-library', ...fs.readdirSync(userDataPath)
    .filter(name => /^care-library-[a-f0-9]{64}$/.test(name))]
  for (const name of roots) {
    const dirPath = userDataPath + '/' + name
    await new Promise<void>((resolve, reject) => {
      fs.rmdir({
        dirPath,
        recursive: true,
        success: () => resolve(),
        fail: error => {
          if (isMissingFileError(error)) { resolve(); return }
          reject(error)
        }
      })
    })
    assertRemoved(dirPath)
  }
}

export const taroLocalDeviceDataPort = createLocalDeviceDataPort({
  clearExpressionState: async () => {
    createTaroExpressionLocalFileStorage().clearAllScopes()
    createTaroReceiverLocalFileStorage().clearAllScopes()
    createTaroFavoriteLocalFileStorage().clearAllScopes()
  },
  removeFile,
  listSavedFiles: async () => {
    const result = await Taro.getSavedFileList()
    return result.fileList.map(item => item.filePath).filter(path =>
      !isExpressionLocalFileName(path.slice(path.lastIndexOf('/') + 1)) &&
      !isReceiverLocalFileName(path.slice(path.lastIndexOf('/') + 1)) &&
      !isFavoriteLocalFileName(path.slice(path.lastIndexOf('/') + 1)))
  },
  listGeneratedFiles,
  removePictureLibraryRoot,
  clearStorage: async () => {
    await Taro.clearStorage()
    if (Taro.getStorageInfoSync().keys.length) {
      throw new Error('本机设置和登录信息尚未完整清除，请重试。')
    }
  }
})
