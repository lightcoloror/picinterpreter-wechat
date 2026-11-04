'use strict';
// Reuses the existing receiver-display AST harness; invokes product handlers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript');
const filename = path.resolve(__dirname, '../src/features/communication/CommunicationSettingsPanel.tsx');
const globalAst = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function extract(name, context, sourceFile) {
  const ast = sourceFile ? ts.createSourceFile(sourceFile, fs.readFileSync(sourceFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) : globalAst;
  let source;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(ast) === name) source = node.initializer.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(source, name);
  const box = { module: { exports: {} }, ...context };
  vm.runInNewContext(ts.transpileModule('module.exports = ' + source,
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, box);
  return box.module.exports;
}
test('settings retain failed changes, expose retry, and acknowledge only a verified callback', async () => {
  const desired = { fontSize: 'extra-large', highContrast: true }, notices = [], failures = [], pending = [], calls = [];
  let fail = true, scrolls = 0;
  const save = extract('save', {
    onChange(value) { calls.push(value); if (fail) throw new Error('write/readback failed'); },
    setPendingValue: value => pending.push(value), setSaveNotice: value => notices.push(value),
    setSaveFailed: value => failures.push(value), setRestoreFailed() {},
    Taro: { pageScrollTo: () => { scrolls++; return Promise.resolve(); } }
  });
  save(desired);
  assert.equal(failures.at(-1), true);
  assert.match(notices.at(-1), /尚未核对保存/);
  assert.equal(pending.at(-1), desired);
  assert.equal(scrolls, 1);
  fail = false;
  save(pending.at(-1));
  assert.deepEqual(calls, [desired, desired]);
  assert.equal(pending.at(-1), null);
  assert.match(notices.at(-1), /已保存到本机/);
  assert.match(notices.at(-1), /不表示已同步/);
});


test('restore failures use a distinct retry and never call ordinary save', () => {
  let fail=true;const notices=[],failures=[],pending=[];let calls=0;
  const restore=extract('restoreDefaults',{
    canRestorePatientDefaults:true,onRestorePatientDefaults(){calls++;if(fail)throw Error('disk');return {fontSize:'large'};},
    setSaveFailed:value=>failures.push(value),setRestoreFailed(){},setSaveNotice:value=>notices.push(value),setPendingValue:value=>pending.push(value)
  });
  restore();assert.equal(failures.at(-1),true);assert.match(notices.at(-1),/尚未核对保存/);
  fail=false;restore();assert.equal(calls,2);assert.match(notices.at(-1),/已恢复患者默认/);assert.equal(pending.at(-1),null);
});

test('missing defaults and unverified restore result cannot claim success', () => {
  let calls=0;const notices=[],failures=[];
  const base={canRestorePatientDefaults:false,onRestorePatientDefaults(){calls++;},setSaveFailed:value=>failures.push(value),setRestoreFailed(){},setSaveNotice:value=>notices.push(value),setPendingValue(){}};
  extract('restoreDefaults',base)();assert.equal(calls,0);assert.equal(notices.length,0);
  extract('restoreDefaults',{...base,canRestorePatientDefaults:true})();assert.equal(calls,1);assert.equal(failures.at(-1),true);assert.match(notices.at(-1),/尚未核对保存/);
});

test('management callbacks captured by old profile refuse writes into a new scope', () => {
  const owner=path.resolve(__dirname,'../src/packages/management/pages/index/index.tsx');
  for(const name of ['updatePreferences','restorePatientDefaults']){
    let calls=0,updates=0;
    const fn=extract(name,{settingsScopeKey:'profile-A',careScopedKey:()=> 'profile-B',
      taroCommunicationPreferencesStore:{save(){calls++;},restorePatientDefaults(){calls++;}},
      setPreferences(){updates++;},preferencesChangedRef:{current:false}},owner);
    assert.throws(()=>fn({fontSize:'extra-large'}),/档案/);assert.equal(calls,0);assert.equal(updates,0);
  }
});


for(const changed of [false,true]) test(`settings return keeps the existing expression page even after preference edits (${changed})`,async()=>{
  const owner=path.resolve(__dirname,'../src/packages/management/pages/index/index.tsx');
  const calls=[];let stops=0;const generation={current:4};
  const close=extract('close',{speechPreviewGenerationRef:generation,cboardApiSpeechPort:{stop(){stops++;}},
    preferencesChangedRef:{current:changed},Taro:{navigateBack:async value=>{calls.push(['back',value.delta]);},
      reLaunch:async value=>{calls.push(['relaunch',value.url]);}}},owner);
  close();await Promise.resolve();await Promise.resolve();
  assert.deepEqual(calls,[['back',1]]);assert.equal(stops,1);assert.equal(generation.current,5);
});
test('failed back navigation preserves the management page and reports the retained edit',async()=>{
  const owner=path.resolve(__dirname,'../src/packages/management/pages/index/index.tsx');
  const calls=[],notices=[];
  const close=extract('close',{speechPreviewGenerationRef:{current:0},cboardApiSpeechPort:{stop(){}},
    setAccountNotice:value=>notices.push(value),
    preferencesChangedRef:{current:false},Taro:{navigateBack:async()=>{calls.push('back');throw Error('synthetic no previous page');},
      reLaunch:async value=>{calls.push(value.url);}}},owner);
  close();await Promise.resolve();await Promise.resolve();
  assert.deepEqual(calls,['back']);
  assert.match(notices.at(-1),/当前编辑仍保留/);
});
