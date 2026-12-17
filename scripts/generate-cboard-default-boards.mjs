import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeCboardDefaultRuntimeBoards } from './cboard-default-runtime-format.mjs'
import { inspectGeneratedPng } from './generated-png-integrity.mjs'

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
)
const cboardRoot = path.resolve(projectRoot, '../cboard')
const boardsPath = path.join(cboardRoot, 'src/api/boards.json')
const translationsPath = path.join(cboardRoot, 'src/translations/zh-CN.json')
const reviewedTranslationsPath = path.join(
  cboardRoot,
  'src/translations/zh-CN.aac-review.json'
)
const generatedRoot = path.join(projectRoot, 'src/generated')
const assetsRoot = path.join(projectRoot, 'src/assets/cboard-default')
const boardsOutputPath = path.join(generatedRoot, 'cboardDefaultBoards.json')
const runtimeBoardsOutputPath = path.join(
  generatedRoot,
  'cboardDefaultBoards.runtime.json'
)
const manifestOutputPath = path.join(
  generatedRoot,
  'cboardDefaultBoards.manifest.json'
)
const IMAGE_SIZE = 96
const IMAGE_FORMAT = 'png'
const IMAGE_COLORS = 32
const IMAGE_BACKGROUND = 'white'
const IMAGE_VARIANT = 'png8-white-v1'
const manifestOnly = process.argv.includes('--manifest-only')

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function resolveMagick() {
  const candidates = [
    process.env.MAGICK_PATH,
    'magick',
    'D:/Program Files/ImageMagick-7.1.2-Q16-HDRI/magick.exe'
  ].filter(Boolean)
  const permissionDeniedCandidates = []

  for (const candidate of candidates) {
    const result = spawnSync(candidate, ['-version'], {
      encoding: 'utf8',
      windowsHide: true
    })
    if (result.status === 0) {
      return candidate
    }
    if (result.error?.code === 'EPERM') {
      permissionDeniedCandidates.push(candidate)
    }
  }

  if (permissionDeniedCandidates.length) {
    throw new Error(
      'ImageMagick exists but could not be started due to process permission: ' +
      permissionDeniedCandidates.join(', ') +
      '. Run generation in a runtime that permits child processes.'
    )
  }

  throw new Error(
    'ImageMagick was not found. Install it or set MAGICK_PATH before generating CBoard assets.'
  )
}

function resolveSourceImage(imagePath) {
  const normalized = String(imagePath || '').replace(/^[/\\]+/, '')
  const absolutePath = path.join(cboardRoot, 'public', normalized)

  if (existsSync(absolutePath)) {
    return { absolutePath, normalized }
  }

  if (!path.extname(absolutePath) && existsSync(absolutePath + '.png')) {
    return {
      absolutePath: absolutePath + '.png',
      normalized: normalized + '.png'
    }
  }

  throw new Error('Missing CBoard image: ' + imagePath)
}

function convertImage(magick, sourcePath, outputPath) {
  const result = spawnSync(
    magick,
    [
      sourcePath,
      '-background',
      IMAGE_BACKGROUND,
      '-resize',
      IMAGE_SIZE + 'x' + IMAGE_SIZE,
      '-alpha',
      'remove',
      '-alpha',
      'off',
      '-strip',
      '-dither',
      'None',
      '-colors',
      String(IMAGE_COLORS),
      '-define',
      'png:compression-level=9',
      'PNG8:' + outputPath
    ],
    {
      encoding: 'utf8',
      windowsHide: true
    }
  )

  if (result.status !== 0) {
    throw new Error(
      'Image conversion failed for ' +
        sourcePath +
        ': ' +
        String(result.stderr || result.stdout || 'unknown ImageMagick error')
    )
  }
}

const boardsSource = readFileSync(boardsPath, 'utf8')
const translationsSource = readFileSync(translationsPath, 'utf8')
const reviewedTranslationsSource = readFileSync(
  reviewedTranslationsPath,
  'utf8'
)
const boardCollection = JSON.parse(boardsSource)
const translations = {
  ...JSON.parse(translationsSource),
  ...JSON.parse(reviewedTranslationsSource)
}
const sourceBoards = Array.isArray(boardCollection.advanced)
  ? boardCollection.advanced
  : []

if (!sourceBoards.length) {
  throw new Error('CBoard advanced default boards are empty.')
}

if (!assetsRoot.startsWith(projectRoot) || !generatedRoot.startsWith(projectRoot)) {
  throw new Error('Generated output escaped the WeChat project root.')
}

const magick = manifestOnly ? null : resolveMagick()
if (!manifestOnly) {
  rmSync(assetsRoot, { recursive: true, force: true })
  mkdirSync(assetsRoot, { recursive: true })
  mkdirSync(generatedRoot, { recursive: true })
}

const convertedImages = new Map()
const generatedBoards = sourceBoards.map(board => ({
  ...board,
  name: translations[board.nameKey] || board.name || board.id,
  nameKey: board.nameKey || '',
  tiles: (board.tiles || []).map(tile => {
    const sourceImage = resolveSourceImage(tile.image)
    let outputName = convertedImages.get(sourceImage.normalized)

    if (!outputName) {
      const imageFingerprint = [
        sourceImage.normalized,
        sha256(readFileSync(sourceImage.absolutePath)),
        IMAGE_VARIANT
      ].join('\0')
      outputName =
        sha256(imageFingerprint).slice(0, 16) + '.' + IMAGE_FORMAT
      if (!manifestOnly) {
        convertImage(
          magick,
          sourceImage.absolutePath,
          path.join(assetsRoot, outputName)
        )
      }
      convertedImages.set(sourceImage.normalized, outputName)
    }

    return {
      ...tile,
      label: translations[tile.labelKey] || tile.label || tile.labelKey,
      labelKey: tile.labelKey || '',
      vocalization:
        translations[tile.vocalizationKey] ||
        tile.vocalization ||
        translations[tile.labelKey] ||
        tile.label ||
        tile.labelKey,
      image: '/assets/cboard-default/' + outputName,
      sourceImage: tile.image,
      backgroundColor: tile.backgroundColor || '',
      loadBoard: tile.loadBoard || ''
    }
  })
}))

// Default-card repairs must not break images referenced by earlier confirmed
// records. Reuse the same source/fingerprint/conversion rules for this small,
// explicit compatibility list; do not silently retain arbitrary orphan files.
const retainedImages = JSON.parse(readFileSync(
  path.join(projectRoot, 'scripts/cboard-retained-images.json'), 'utf8'
)).map(({ sourceImage: image }) => {
  const source = resolveSourceImage(image)
  let outputName = convertedImages.get(source.normalized)
  if (!outputName) {
    outputName = sha256([
      source.normalized, sha256(readFileSync(source.absolutePath)), IMAGE_VARIANT
    ].join('\0')).slice(0, 16) + '.' + IMAGE_FORMAT
    if (!manifestOnly) {
      convertImage(magick, source.absolutePath, path.join(assetsRoot, outputName))
    }
    convertedImages.set(source.normalized, outputName)
  }
  return outputName
})

const manifest = {
  version: 1,
  source:
    'cboard/src/api/boards.json#advanced + zh-CN.json + zh-CN.aac-review.json',
  boardsSha256: sha256(boardsSource),
  translationsSha256: sha256(translationsSource),
  reviewedTranslationsSha256: sha256(reviewedTranslationsSource),
  boardCount: generatedBoards.length,
  tileCount: generatedBoards.reduce(
    (count, board) => count + board.tiles.length,
    0
  ),
  imageCount: convertedImages.size,
  retainedImages,
  imageSize: IMAGE_SIZE,
  imageFormat: IMAGE_FORMAT,
  imageColors: IMAGE_COLORS,
  imageBackground: IMAGE_BACKGROUND,
  imageVariant: IMAGE_VARIANT
}

const generatedRuntimeBoards = encodeCboardDefaultRuntimeBoards(generatedBoards)
if (manifestOnly) {
  // A new source fingerprint must never bless stale labels, board structure,
  // or pictures. Reuse the complete generation above before allowing this
  // metadata-only write; no ImageMagick process or asset writes are needed.
  assert.deepEqual(
    JSON.parse(readFileSync(boardsOutputPath, 'utf8')),
    generatedBoards,
    'Default boards changed; run full generation instead of --manifest-only.'
  )
  assert.deepEqual(
    JSON.parse(readFileSync(runtimeBoardsOutputPath, 'utf8')),
    generatedRuntimeBoards,
    'Default runtime boards changed; run full generation instead of --manifest-only.'
  )
  const previousManifest = JSON.parse(readFileSync(manifestOutputPath, 'utf8'))
  const withoutSourceFingerprints = value => {
    const { boardsSha256, translationsSha256, reviewedTranslationsSha256, ...rest } = value
    return rest
  }
  assert.deepEqual(withoutSourceFingerprints(previousManifest), withoutSourceFingerprints(manifest),
    'Default package metadata changed; run full generation instead of --manifest-only.')
  const imageNames = [...convertedImages.values()].sort()
  const assets = readdirSync(assetsRoot, { withFileTypes: true })
  assert(assets.every(entry => entry.isFile()), 'Unexpected directory in default assets.')
  assert.deepEqual(assets.map(entry => entry.name).sort(), imageNames,
    'Default assets are missing or contain unexpected files.')
  for (const imageName of imageNames) {
    const bytes = readFileSync(path.join(assetsRoot, imageName))
    assert(bytes.length >= 200, 'Default image is suspiciously small: ' + imageName)
    inspectGeneratedPng(bytes, {
      expectedMaxSize: IMAGE_SIZE,
      expectedPaletteColors: IMAGE_COLORS
    })
  }
} else {
  writeFileSync(boardsOutputPath, JSON.stringify(generatedBoards) + '\n')
  writeFileSync(runtimeBoardsOutputPath, JSON.stringify(generatedRuntimeBoards) + '\n')
}
writeFileSync(manifestOutputPath, JSON.stringify(manifest, null, 2) + '\n')

console.log(
  (manifestOnly ? 'Refreshed manifest only; preserved ' : 'Generated ') +
    manifest.boardCount +
    ' boards, ' +
    manifest.tileCount +
    ' tiles and ' +
    manifest.imageCount +
    ' compressed images.'
)
