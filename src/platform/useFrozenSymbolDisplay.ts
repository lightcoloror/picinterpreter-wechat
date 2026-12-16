import { useEffect, useState } from 'react'
import Taro from '@tarojs/taro'
import type { CommunicationOutputItem } from '@cboard-communication-core/symbolMatching'
import releaseReview from '../../compliance/symbol-release-review.json'
import { prepareFrozenSymbolDisplay, type FrozenSymbolRelease } from './symbolReleaseGate'

const frozenRelease = (releaseReview as { frozenRelease?: FrozenSymbolRelease }).frozenRelease

function readPackagedSymbol(file: string) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    Taro.getFileSystemManager().readFile({
      filePath: file,
      success: ({ data }) => typeof data === 'string' ? reject(new Error('Expected image bytes')) : resolve(data),
      fail: reject
    })
  })
}

export function useFrozenSymbolDisplay(proposedItems: CommunicationOutputItem[], text: string) {
  const [checked, setChecked] = useState<{
    proposedItems: CommunicationOutputItem[]
    text: string
    items: CommunicationOutputItem[]
  }>()
  useEffect(() => {
    if (!frozenRelease) return
    let active = true
    void prepareFrozenSymbolDisplay(frozenRelease, proposedItems, text, readPackagedSymbol,
      buffer => Taro.arrayBufferToBase64(buffer)).then(items => {
      if (active) setChecked({ proposedItems, text, items })
    })
    return () => { active = false }
  }, [proposedItems, text])

  const items = frozenRelease
    ? (checked?.proposedItems === proposedItems && checked.text === text ? checked.items : [])
    : proposedItems
  return { items, frozenTextOnly: Boolean(frozenRelease && !items.length), freezeEnabled: Boolean(frozenRelease) }
}
