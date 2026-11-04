import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const boardsPath = path.join(
  projectRoot,
  'src/generated/cboardDefaultBoards.json'
)
const reviewPath = path.join(
  projectRoot,
  'compliance/symbol-release-review.json'
)
const inventoryPath = path.join(
  projectRoot,
  'compliance/symbol-license-inventory.json'
)

const sourceBoardsPath = path.resolve(projectRoot, '../cboard/src/api/boards.json')
const sourceBoards = JSON.parse(readFileSync(sourceBoardsPath, 'utf8')).advanced
const sourceImages = new Map(Object.values(sourceBoards).flatMap(board =>
  Object.values(board.tiles).map(tile => [`${board.id}:${tile.id}`, tile.image])
))
function resolveProvider(boardId, tile) {
  const image = sourceImages.get(`${boardId}:${tile.id}`) || ''
  const provider = /^\/symbols\/([^/]+)\//.exec(image)?.[1] || 'unknown'
  const declared = String(tile.pictogramProvider || '').trim().toLowerCase()
  return declared && declared !== provider ? 'source-mismatch' : provider
}

function buildInventory(boards) {
  return boards.flatMap(board =>
    board.tiles.map(tile => ({
      boardId: board.id,
      boardName: board.name,
      tileId: tile.id,
      label: tile.label,
      labelKey: tile.labelKey || '',
      provider: resolveProvider(board.id, tile),
      sourceImage: sourceImages.get(`${board.id}:${tile.id}`) || null,
      originalId: tile.pictogramOriginalId || '',
      image: tile.image
    }))
  )
}

function countByProvider(inventory) {
  return inventory.reduce((counts, item) => {
    counts[item.provider] = (counts[item.provider] || 0) + 1
    return counts
  }, {})
}

if (!existsSync(boardsPath) || !existsSync(reviewPath)) {
  throw new Error('Generated boards or symbol release review is missing.')
}

const boards = JSON.parse(readFileSync(boardsPath, 'utf8'))
const review = JSON.parse(readFileSync(reviewPath, 'utf8'))
const inventory = buildInventory(boards)
const counts = countByProvider(inventory)
const errors = []

for (const provider of Object.keys(counts)) {
  if (!Object.prototype.hasOwnProperty.call(review.providers, provider)) {
    errors.push(`${provider} has no release review; add licensing evidence before approval.`)
  }
}

for (const [provider, decision] of Object.entries(review.providers)) {
  if ((counts[provider] || 0) !== decision.expectedTileCount) {
    errors.push(
      `${provider} expected ${decision.expectedTileCount} tiles, found ${counts[provider] || 0}.`
    )
  }
}

const formalRelease = process.argv.includes('--formal-release')
const emergencyRoot = path.join(projectRoot, 'src/assets/emergency')
const emergency = JSON.parse(readFileSync(path.join(emergencyRoot, 'manifest.json'), 'utf8'))
for (const asset of emergency.assets) {
  const provider = ({ 'Mulberry Symbols': 'mulberry', ARASAAC: 'arasaac' })[asset.provider]
  const decision = provider && review.providers[provider]
  if (!decision) errors.push(`Emergency ${asset.id} has no reviewed provider.`)
  if (path.basename(asset.file) !== asset.file) {
    errors.push(`Emergency ${asset.id} has an invalid file path.`)
    continue
  }
  const file = path.join(emergencyRoot, asset.file)
  if (!existsSync(file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== String(asset.sha256).toLowerCase()) {
    errors.push(`Emergency ${asset.id} file is missing or does not match its provenance hash.`)
  }
  if (!asset.source || !asset.license) errors.push(`Emergency ${asset.id} has incomplete provenance.`)
  if (formalRelease && decision && decision.status !== 'approved') {
    errors.push(`Emergency ${asset.id} (${provider}) is ${decision.status}; formal release requires approval or replacement.`)
  }
}
if (formalRelease) {
  for (const [provider, decision] of Object.entries(review.providers)) {
    if ((counts[provider] || 0) > 0 && decision.status !== 'approved') {
      errors.push(
        `${provider} is ${decision.status}; formal release requires approved licensing or replacement.`
      )
    }
  }
}

if (process.argv.includes('--write-inventory')) {
  writeFileSync(
    inventoryPath,
    JSON.stringify(
      {
        version: 1,
        generatedFrom: 'src/generated/cboardDefaultBoards.json',
        intent: '逐图卡保留来源、适用许可与发布核对状态。',
        decision:
          '按 symbol-release-review.json 的实际证据与条件检查；未完成项保留，已有来源不重复记为缺失。',
        reason: '代码许可、不同图库条件及实际使用范围分别核对；公司主体或收费本身不自动证明许可违反。',
        evidence: counts,
        effectiveScope: `微信小程序随包的 ${boards.length} 个默认板和 ${inventory.length} 个图卡。`,
        items: inventory
      },
      null,
      2
    ) + '\n'
  )
}

if (errors.length) {
  console.error('Symbol license validation failed:')
  errors.forEach(error => console.error(`- ${error}`))
  process.exitCode = 1
} else {
  console.log(
    `Symbol license inventory is consistent: ${JSON.stringify(counts)}.`
  )
}
