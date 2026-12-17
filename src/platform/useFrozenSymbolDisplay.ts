import { useEffect, useState } from 'react'
import Taro from '@tarojs/taro'
import type { CommunicationOutputItem } from '@cboard-communication-core/symbolMatching'
import releaseReview from '../../compliance/symbol-release-review.json'
import { prepareFrozenSymbolDisplay, type FrozenSymbolRelease } from './symbolReleaseGate'

const packagedRelease = (releaseReview as { frozenRelease?: FrozenSymbolRelease }).frozenRelease

function readPackagedSymbol(file: string) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    Taro.getFileSystemManager().readFile({
      filePath: file,
      success: ({ data }) => typeof data === 'string' ? reject(new Error('Expected image bytes')) : resolve(data),
      fail: reject
    })
  })
}

export function useFrozenSymbolDisplay(
  proposedItems: CommunicationOutputItem[], text: string, release: FrozenSymbolRelease | undefined = packagedRelease
) {
  const [checked, setChecked] = useState<{
    release: FrozenSymbolRelease
    proposedItems: CommunicationOutputItem[]
    text: string
    items: CommunicationOutputItem[]
  }>()
  useEffect(() => {
    if (!release) return
    let active = true
    void prepareFrozenSymbolDisplay(release, proposedItems, text, readPackagedSymbol,
      buffer => Taro.arrayBufferToBase64(buffer)).then(items => {
      if (active) setChecked({ release, proposedItems, text, items })
    })
    return () => { active = false }
  }, [release, proposedItems, text])

  const items = checked && checked.release === release &&
    checked.proposedItems === proposedItems && checked.text === text ? checked.items : []
  return { items, frozenTextOnly: items.length === 0 }
}
