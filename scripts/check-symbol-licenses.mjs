import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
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
const manifestPath = path.join(projectRoot, 'src/generated/cboardDefaultBoards.manifest.json')
const reviewPath = path.join(
  projectRoot,
  'compliance/symbol-release-review.json'
)
const inventoryPath = path.join(
  projectRoot,
  'compliance/symbol-license-inventory.json'
)

const sourceBoardsOption = process.argv.find(argument => argument.startsWith('--source-boards='))
const sourceBoardsPath = sourceBoardsOption
  ? path.resolve(sourceBoardsOption.slice('--source-boards='.length))
  : path.resolve(projectRoot, '../cboard/src/api/boards.json')
if (!existsSync(sourceBoardsPath)) {
  console.error('Source boards are missing. Pass --source-boards=<file> for the source listed in the generated boards manifest.')
  process.exit(1)
}
const sourceBoardsBytes = readFileSync(sourceBoardsPath)
const formalRelease = process.argv.includes('--formal-release')
const writeInventory = process.argv.includes('--write-inventory')
try {
  const generated = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (createHash('sha256').update(sourceBoardsBytes).digest('hex') !== generated.boardsSha256) {
    console.error('Source boards do not match the generated boards provenance hash: different CBoard source snapshot. Pass the matching source with --source-boards=<file>.')
    process.exit(1)
  }
} catch {
  console.error('Packaged boards need a readable source manifest for formal review or inventory updates.')
  process.exit(1)
}
const sourceBoards = JSON.parse(sourceBoardsBytes.toString('utf8')).advanced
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

function validateFrozenRelease(release, review, inventory, errors) {
  const isText = value => typeof value === 'string' && value.trim() === value && value.length > 0
  if (!release || !isText(release.releaseId) || !Array.isArray(release.assets) ||
      !Array.isArray(release.templates) || !Array.isArray(release.revokedSourceRefs) ||
      !release.revokedSourceRefs.every(isText)) {
    errors.push('Frozen symbol release is malformed.')
    return
  }

  const assetIds = new Set()
  const approvedIds = new Set()
  const files = new Set()
  const revoked = new Set(release.revokedSourceRefs)
  const allowedKinds = new Set(['quantity', 'negation', 'medication', 'role-direction'])
  const providersByFile = new Map()
  for (const item of inventory) {
    if (!item.image?.startsWith('/assets/')) continue
    const file = item.image.slice(1)
    if (!providersByFile.has(file)) providersByFile.set(file, new Set())
    providersByFile.get(file).add(item.provider)
  }
  const sourceRoot = realpathSync(path.join(projectRoot, 'src'))
  for (const asset of release.assets) {
    if (!asset || ![asset.assetId, asset.sourceRef, asset.sourceLicense, asset.reviewVersion].every(isText) ||
        asset.releaseId !== release.releaseId || typeof asset.abstainEligibility !== 'boolean' ||
        typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(asset.sha256)) {
      errors.push('Frozen symbol asset has an invalid identity, SHA-256 or review version.')
      continue
    }
    if (assetIds.has(asset.assetId)) errors.push(`Duplicate frozen asset ID ${asset.assetId}.`)
    assetIds.add(asset.assetId)
    if (asset.status !== 'approved' || revoked.has(asset.sourceRef)) {
      errors.push(`Frozen asset ${asset.assetId} is unchecked, revoked or has a revoked source.`)
      continue
    }
    if (typeof asset.file !== 'string' || !/^assets\/cboard-default\/[\w.-]+\.(?:png|jpe?g|gif)$/.test(asset.file)) {
      errors.push(`Frozen asset ${asset.assetId} has an invalid packaged image path.`)
      continue
    }
    if (files.has(asset.file)) errors.push(`Duplicate frozen asset file ${asset.file}.`)
    files.add(asset.file)
    const providers = providersByFile.get(asset.file) || []
    if ([...providers].some(provider => review.providers[provider]?.status !== 'approved')) {
      errors.push(`Frozen asset ${asset.assetId} has a built-in provider without approval.`)
      continue
    }
    const file = path.join(sourceRoot, asset.file)
    try {
      const resolvedFile = realpathSync(file)
      const relative = path.relative(sourceRoot, resolvedFile)
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error('Image escapes the source tree')
      }
      if (createHash('sha256').update(readFileSync(resolvedFile)).digest('hex') !== asset.sha256) {
        throw new Error('Incorrect SHA-256')
      }
      approvedIds.add(asset.assetId)
    } catch {
      errors.push(`Frozen asset ${asset.assetId} file is missing or does not match its SHA-256.`)
    }
  }

  const templateIds = new Set()
  for (const template of release.templates) {
    if (!template || ![template.templateId, template.reviewVersion].every(isText) ||
        typeof template.text !== 'string' || !template.text.trim() ||
        template.releaseId !== release.releaseId || template.status !== 'approved' ||
        !Array.isArray(template.assetIds) || !template.assetIds.length ||
        !template.assetIds.every(id => approvedIds.has(id)) ||
        !Array.isArray(template.kinds) || !template.kinds.every(kind => allowedKinds.has(kind))) {
      errors.push('Frozen combination template is unapproved, revoked, missing a review version or references invalid assets.')
      continue
    }
    if (templateIds.has(template.templateId)) errors.push(`Duplicate frozen template ID ${template.templateId}.`)
    templateIds.add(template.templateId)
  }
}

if (!existsSync(boardsPath) || !existsSync(reviewPath)) {
  throw new Error('Generated boards or symbol release review is missing.')
}

const boards = JSON.parse(readFileSync(boardsPath, 'utf8'))
const review = JSON.parse(readFileSync(reviewPath, 'utf8'))
const inventory = buildInventory(boards)
const counts = countByProvider(inventory)
const errors = []
if (Object.hasOwn(review, 'frozenRelease') || process.argv.includes('--require-frozen-release')) {
  validateFrozenRelease(review.frozenRelease, review, inventory, errors)
}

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

if (writeInventory && !errors.length) {
  writeFileSync(
    inventoryPath,
    JSON.stringify(
      {
        version: 1,
        generatedFrom: 'src/generated/cboardDefaultBoards.json',
        intent: '逐图卡定位正式发布前必须取得许可或替换的内置图符。',
        decision:
          'Mulberry 可在履行署名和同方式共享后使用；ARASAAC 与 CBoard 待处理项在批准前阻断正式发布。',
        reason: '公司主体发布可能构成商业使用，不能把非商业或不明确许可当作已批准。',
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
