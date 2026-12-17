import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'

import { DEFAULT_BOARD_TILES, DEFAULT_BOARD_FIXTURES } from './defaultBoard'
import { resolveCboardDefaultPictogramAttribution } from './cboardDefaultAttribution'

interface SourceTile {
  id: string
  labelKey?: string
  image?: string
  pictogramProvider?: string
  pictogramOriginalId?: string
}

interface SourceBoard {
  id: string
  tiles?: SourceTile[]
}

function getExpectedProvider(image: string) {
  if (image === '/symbols/arasaac/opensymbols/wait-12085.png') return 'opensymbols'
  const match = image.match(/\/symbols\/([^/]+)\//)
  if (match?.[1] === 'picom' || match?.[1] === 'jellow') return 'globalsymbols'
  return match ? match[1] : 'unknown'
}

describe('CBoard default pictogram attribution', () => {
  const source = JSON.parse(
    readFileSync(
      path.resolve(process.cwd(), '../cboard/src/api/boards.json'),
      'utf8'
    )
  ) as { advanced: SourceBoard[] }
  const sourceTiles = source.advanced.flatMap(board => board.tiles || [])

  test('matches every upstream CBoard image provider', () => {
    sourceTiles.forEach(tile => {
      expect(
        resolveCboardDefaultPictogramAttribution(tile).provider,
        tile.image
      ).toBe(getExpectedProvider(String(tile.image || '')))
    })
  })

  test('keeps provider-specific attribution on every packaged TileDTO', () => {
    expect(DEFAULT_BOARD_TILES).toHaveLength(sourceTiles.length)
    const packagedBoards = new Map(DEFAULT_BOARD_FIXTURES.map(board => [board.id, board]))
    for (const sourceBoard of source.advanced) {
      const packagedTiles = new Map(packagedBoards.get(sourceBoard.id)?.tiles.map(tile => [tile.id, tile]))
      for (const tile of sourceBoard.tiles || []) {
        expect(packagedTiles.get(tile.id)?.pictogramAttribution, `${sourceBoard.id}/${tile.id}`)
          .toEqual(resolveCboardDefaultPictogramAttribution(tile))
      }
    }
    expect(
      DEFAULT_BOARD_TILES.find(
        tile => tile.pictogramAttribution?.provider === 'arasaac'
      )?.pictogramAttribution?.license
    ).toBe('CC BY-NC-SA 4.0')
    expect(
      DEFAULT_BOARD_TILES.find(
        tile => tile.pictogramAttribution?.provider === 'mulberry'
      )?.pictogramAttribution?.license
    ).toBe('CC BY-SA 4.0')
  })
})
