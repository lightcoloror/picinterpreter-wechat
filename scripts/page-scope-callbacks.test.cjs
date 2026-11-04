'use strict';
// Execute the actual page initializer/handler expressions, following the existing
// callback AST harness. This is not a Taro renderer or a device/IDE acceptance.
// PAGE_SCOPE_FIXTURE_ROOT may point at R41/baseline-source (which contains src/).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(process.env.PAGE_SCOPE_FIXTURE_ROOT || path.join(__dirname, '..'));
const files = {
  expression: 'src/features/communication/CommunicationPage.tsx',
  receiver: 'src/packages/caregiver/pages/receiver/index.tsx',
  management: 'src/packages/management/pages/index/index.tsx'
};
function parse(page) {
  const filename = path.join(root, files[page]);
  return ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function find(page, predicate) {
  const ast = parse(page);
  let found;
  function visit(node) {
    if (!found && predicate(node, ast)) found = node;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(found, `missing actual expression in ${files[page]}`);
  return found.getText(ast);
}
function variable(page, name) {
  const text = find(page, node => ts.isVariableDeclaration(node) && node.name.getText() === name);
  const ast = ts.createSourceFile('declaration.tsx', `const ${text};`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return ast.statements[0].declarationList.declarations[0].initializer.getText(ast);
}
function lifecycle(page, hook, marker) {
  const call = find(page, node => ts.isCallExpression(node) && node.expression.getText() === hook && node.arguments[0]?.getText().includes(marker));
  const ast = ts.createSourceFile('hook.tsx', call, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  return ast.statements[0].expression.arguments[0].getText(ast);
}
function jsxProp(page, component, prop) {
  const text = find(page, node => (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText() === component);
  const ast = ts.createSourceFile('element.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let result;
  function visit(node) {
    if (ts.isJsxAttribute(node) && node.name.getText(ast) === prop) result = node.initializer.expression.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(result, `${component}.${prop}`);
  return result;
}
function evaluate(expression, context) {
  const box = { module: { exports: null }, ...context };
  vm.runInNewContext(ts.transpileModule(`module.exports = (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 }
  }).outputText, box);
  return box.module.exports;
}
function foreignFixture() {
  const calls = [];
  const draft = { sentence: '合成林明今晚不回家吃饭', candidates: ['合成句一', '合成句二'], rejected: true,
    output: [{ id: 'same', personId: 'person-A' }, { id: 'same', personId: 'person-B' }] };
  const unchanged = JSON.stringify(draft);
  const repo = new Proxy({}, { get(_target, name) { return () => { calls.push(`repo:${String(name)}`); throw new Error('FAVORITE_STORAGE_FAILED'); }; } });
  const touch = name => () => { calls.push(name); return []; };
  const owner = { isCurrent: () => false, keyFor: suffix => `A:${suffix}` };
  return { calls, draft, unchanged, touch, context: {
    owner, repositoryRef: { current: repo }, expressionScopeRef: { current: 'A' },
    careScopedKey: () => 'B', draftServiceRef: { current: { getCurrent: () => draft } },
    clearSavedPhraseUndoSession: touch('undo'), loadedPhraseRef: { current: 'A' },
    expressionSessionRef: { current: draft }, createExpressionSession: () => ({ empty: true }),
    expressionDispatch: touch('dispatch'), communicationIdentityRef: { current: { patientId: 'A' } },
    missingTokenRequestsRef: { current: { clear: touch('requests.clear') } },
    taroCommunicationPreferencesStore: { load: touch('preferences.load') },
    taroPictureLibraryStore: { load: touch('library.load') }, loadCommunicationBoards: touch('boards.load'),
    initialPreferencesRef: { current: draft }, initialLibraryBoardsRef: { current: [] },
    taroImageTextRecognitionIntent: { take: touch('ocr.take') }, setImageTextRecognitionIntent: touch('ocr.set'),
    setPendingDraft: touch('pending'), setRestoredDraft: touch('restored'), setDraftDeferred: touch('deferred'),
    setWorkspaceRevision: touch('revision'), setDraftReadError: touch('read-error')
  } };
}

// Expected to fail against frozen R41 baseline: old lifecycle handlers perform
// reads/reset state before rejecting a page whose global scope is now B.
for (const [page, expression] of [
  ['expression', () => variable('expression', 'refreshCareWorkspace')],
  ['receiver', () => lifecycle('receiver', 'useCareRefresh', 'initialPreferencesRef')],
  ['management', () => lifecycle('management', 'useDidShow', 'nextBoards')]
]) test(`${page}: foreign-scope refresh does not read or reset the retained A workspace`, () => {
  const fixture = foreignFixture();
  assert.doesNotThrow(() => evaluate(expression(), fixture.context)());
  assert.deepEqual(fixture.calls, []);
  assert.equal(JSON.stringify(fixture.draft), fixture.unchanged);
  assert.equal(fixture.context.expressionSessionRef.current, fixture.draft);
});

test('receiver: showing old A does not consume the single-slot OCR intent for B', () => {
  const fixture = foreignFixture();
  evaluate(lifecycle('receiver', 'useDidShow', 'taroImageTextRecognitionIntent'), fixture.context)();
  assert.deepEqual(fixture.calls, []);
});

for (const page of Object.keys(files)) test(`${page}: rerender after a scope event does not construct another repository`, () => {
  let current = true, constructions = 0, cell;
  const repository = { synthetic: true };
  const context = {
    owner: { guard: value => value },
    createTaroCommunicationRepository() { constructions++; assert.ok(current, 'foreign repository construction'); return repository; },
    useRef(value) { return cell || (cell = { current: value }); },
    useCareOwnedRef(factory) { return cell || (cell = { current: factory() }); }
  };
  const initializer = variable(page, 'repositoryRef');
  assert.equal(evaluate(initializer, context).current, repository);
  current = false;
  assert.doesNotThrow(() => evaluate(initializer, context));
  assert.equal(constructions, 1);
});

for (const [page, component, prop, name] of [
  ['expression', 'ExpressionWorkspace', 'conversationContext', 'conversationContext'],
  ['receiver', 'ReceiverWorkspace', 'receiverRecords', 'receiverRecordItems']
]) test(`${page}: retained workspace render uses its cached snapshot without repository IO`, () => {
  const cached = { owner: 'A', values: ['repeat', 'repeat'] };
  const fixture = foreignFixture();
  assert.equal(evaluate(jsxProp(page, component, prop), { ...fixture.context, [name]: cached }), cached);
  assert.deepEqual(fixture.calls, []);
});

test('management: a rerender cannot recapture B as the owner of the unsaved A settings', () => {
  let currentScope = 'A:communication-settings', writes = 0;
  const owner = { keyFor: suffix => `A:${suffix}` };
  const careScopedKey = () => currentScope;
  evaluate(variable('management', 'settingsScopeKey'), { owner, careScopedKey });
  currentScope = 'B:communication-settings';
  const settingsScopeKey = evaluate(variable('management', 'settingsScopeKey'), { owner, careScopedKey });
  const save = evaluate(variable('management', 'updatePreferences'), {
    settingsScopeKey, careScopedKey,
    taroCommunicationPreferencesStore: { save() { writes++; }, canRestorePatientDefaults: () => true },
    setPreferences() {}, setCanRestorePatientDefaults() {}
  });
  assert.throws(() => save({ fontSize: 'extra-large' }), /档案/);
  assert.equal(writes, 0);
});

test('management: old A cannot enqueue a phrase navigation intent after B is selected', () => {
  let saves = 0, closes = 0;
  const reuse = evaluate(variable('management', 'reusePhrase'), {
    owner: { isCurrent: () => false },
    taroCommunicationNavigationIntent: { save() { saves++; return true; } }, close() { closes++; }
  });
  reuse({ id: 'synthetic-A-phrase' });
  assert.equal(saves, 0);
  assert.equal(closes, 0);
});

test('management: failed back navigation retains the page instead of destroying its stack', async () => {
  const calls = [], notices = [];
  const close = evaluate(variable('management', 'close'), {
    speechPreviewGenerationRef: { current: 0 }, cboardApiSpeechPort: { stop() {} },
    Taro: { navigateBack: async () => { calls.push('back'); throw Error('synthetic stack failure'); },
      reLaunch: async () => { calls.push('relaunch'); } },
    setAccountNotice: message => notices.push(message)
  });
  close();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(calls, ['back']);
  assert.match(notices.at(-1), /仍保留/);
});

test('management: foreign-scope cleanup can cancel its private preview while business methods remain guarded', () => {
  // Use the actual pure owner guard, not a permissive mock. The baseline page
  // has no local safe-cancel composition and is expected to fail this case.
  const ownerFile = path.resolve(__dirname, '../src/platform/carePageScope.ts');
  const box = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(ownerFile, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS }
  }).outputText, box);
  let scope = 'A:', canceled = 0, repositoryCalls = 0;
  const owner = box.exports.createCarePageOwner({ readScopePrefix: () => scope, readIdentity: () => null });
  const repository = { read() { repositoryCalls++; } };
  const raw = { cancelSavedPhrasesImport() { assert.equal(this, raw); canceled++; },
    list() { repository.read(); } };
  const create = evaluate(variable('management', 'createOwnedManagementService'), {
    owner, createCommunicationManagementService: () => raw,
    careScopedKey: () => scope, canEditCareLibrary: () => true, repositoryRef: { current: repository }
  });
  const service = create([]);
  scope = 'B:';
  assert.doesNotThrow(() => service.cancelSavedPhrasesImport());
  assert.equal(canceled, 1);
  assert.equal(repositoryCalls, 0);
  assert.throws(() => service.list(), error => error.code === 'CARE_PAGE_SCOPE_CHANGED');
  assert.equal(repositoryCalls, 0);
});
