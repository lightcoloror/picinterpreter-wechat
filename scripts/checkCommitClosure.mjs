import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const roots = ['src', 'types', 'config', 'scripts']
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const dependencyExtension = /\.(?:[cm]?[jt]s|[jt]sx|json)$/i
const tracked = new Set(execFileSync('git', ['ls-files', '--cached', '-z'], {
  cwd: root,
  encoding: 'utf8'
}).split('\0').filter(Boolean))
const importers = [...tracked].filter(file =>
  roots.includes(file.split('/')[0]) && sourceExtension.test(file)
)
const compilerOptions = {
  moduleResolution: ts.ModuleResolutionKind.Node10,
  resolveJsonModule: true
}
const resolutionCache = ts.createModuleResolutionCache(root, file => file, compilerOptions)
const problems = new Map()

for (const importer of importers) {
  const absoluteImporter = path.join(root, importer)
  const source = ts.createSourceFile(importer, readFileSync(absoluteImporter, 'utf8'), ts.ScriptTarget.Latest, true)
  const references = new Set(source.referencedFiles.map(reference => reference.fileName))

  function visit(node) {
    let specifier
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier
    } else if (ts.isExternalModuleReference(node)) {
      specifier = node.expression
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      specifier = node.argument.literal
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
        specifier = node.arguments[0]
      } else if (importer.startsWith('config/') &&
                 ts.isPropertyAccessExpression(node.expression) &&
                 ts.isIdentifier(node.expression.expression) &&
                 node.expression.expression.text === 'path' &&
                 node.expression.name.text === 'resolve' &&
                 node.arguments.length === 2 &&
                 ts.isIdentifier(node.arguments[0]) &&
                 node.arguments[0].text === '__dirname') {
        // The WeChat build config supplies source paths as webpack replacement targets.
        const target = node.arguments[1]
        if (ts.isStringLiteralLike(target) && sourceExtension.test(target.text)) {
          specifier = target
        }
      }
    }
    if (specifier && ts.isStringLiteralLike(specifier) && /^\.\.?($|\/)/.test(specifier.text)) {
      references.add(specifier.text)
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  for (const specifier of references) {
    const requestedPath = path.resolve(path.dirname(absoluteImporter), specifier)
    const requestedFile = path.relative(root, requestedPath).split(path.sep).join('/')
    if (requestedFile === '..' || requestedFile.startsWith('../') || path.isAbsolute(requestedFile)) {
      continue
    }
    const resolved = dependencyExtension.test(requestedPath) && ts.sys.fileExists(requestedPath)
      ? requestedPath
      : ts.resolveModuleName(specifier, absoluteImporter, compilerOptions, ts.sys, resolutionCache)
        .resolvedModule?.resolvedFileName
    if (resolved && !dependencyExtension.test(resolved)) continue
    if (!resolved && path.extname(specifier) && !dependencyExtension.test(specifier)) continue

    const target = resolved ? path.relative(root, resolved).split(path.sep).join('/') : requestedFile
    if (resolved && tracked.has(target)) continue

    const problem = resolved ? `Untracked dependency ${target}` : `Unresolved dependency ${target}`
    const importersForTarget = problems.get(problem) ?? []
    importersForTarget.push(importer)
    problems.set(problem, importersForTarget)
  }
}

if (problems.size) {
  for (const [problem, importersForTarget] of [...problems].sort()) {
    console.error(`${problem} (from ${importersForTarget.join(', ')})`)
  }
  process.exitCode = 1
} else {
  console.log(`Commit closure verified across ${importers.length} tracked source files.`)
}
