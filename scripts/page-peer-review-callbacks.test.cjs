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

// Faults are injected only after a synthetic product write returns successfully.
// These execute actual page callbacks; they do not prove a Taro/IDE workflow.
const failRead = () => { throw Error('synthetic post-write read failure'); };
const saved = { id: 'synthetic-saved-record', sentence: '合成林明今晚不回家吃饭' };
const noop = () => {};

function expressionContext(repository, draftService) {
  const notices=[];
  return { repositoryRef:{current:repository}, draftServiceRef:{current:draftService},
    conversationSession:{id:'synthetic-session'}, setHistoryItems:noop,
    setConversationContext:noop, setCandidateFeedbackDrafts:noop,
    setConversationNotice:message=>notices.push(message), notices };
}

test('expression: confirmed write is retained when refreshing history fails',()=>{
  let writes=0;
  const context=expressionContext({loadCommunicationHistory:failRead,loadConversationContext:failRead},
    {getCurrent:()=>({}),confirm:()=>{writes++;return saved;}});
  // The helper is evaluated from source if the product factors refresh logic.
  try { context.refreshExpressionHistory=evaluate(variable('expression','refreshExpressionHistory'),context); } catch(error) {
    if(!String(error.message).includes('missing actual expression'))throw error;
  }
  assert.equal(evaluate(variable('expression','appendHistory'),context)(saved),saved);
  assert.equal(writes,1);
  assert.ok(context.notices.some(text=>/已保存/.test(text)));
});

for(const [name,method,expected] of [
  ['saveCandidateFeedbackDraft','saveExpressionCandidateFeedbackDraft',saved],
  ['discardCandidateFeedbackDraft','removeExpressionCandidateFeedbackDraft',true]
])test(`expression: ${name} preserves committed result when cache refresh fails`,()=>{
  let writes=0;
  const context=expressionContext({[method]:()=>{writes++;return expected;},loadExpressionCandidateFeedbackDrafts:failRead},{});
  try { context.refreshCandidateFeedback=evaluate(variable('expression','refreshCandidateFeedback'),context); } catch(error) {
    if(!String(error.message).includes('missing actual expression'))throw error;
  }
  assert.equal(evaluate(variable('expression',name),context)('synthetic-input'),expected);
  assert.equal(writes,1);
});

function receiverContext(method, result, writeFails=false) {
  const notices=[],calls=[];
  const context={repositoryRef:{current:{[method]:()=>{
    calls.push(method);if(writeFails)throw Error('synthetic write failure');return result;
  },loadReceiverRecords:failRead,loadCommunicationHistory:failRead}},
    setReceiverRecordItems:noop,setHistoryItems:noop,setReceiverWorkspaceResumeState:noop,
    syncReceiverRecords:noop,setConversationNotice:message=>notices.push(message),notices,calls};
  try { context.refreshReceiverRecordItems=evaluate(variable('receiver','refreshReceiverRecordItems'),context); } catch(error) {
    if(!String(error.message).includes('missing actual expression'))throw error;
  }
  return context;
}
for(const [name,result] of [
  ['createReceiverDraft',saved],['updateReceiverDraft',saved],
  ['confirmReceiverDraft',saved],['discardResumableReceiverRecord',true],
  ['recordReceiverPatientFeedback',true]
]){
  test(`receiver: ${name} does not turn a committed write into failure on cache read`,()=>{
    const context=receiverContext(name,result);
    assert.equal(evaluate(variable('receiver',name),context)('synthetic-id',saved),result);
    assert.equal(context.calls.length,1);
    assert.ok(context.notices.some(text=>/已保存/.test(text)));
  });
  test(`receiver: ${name} still rejects an actual write failure`,()=>{
    const context=receiverContext(name,result,true);
    const actual=evaluate(variable('receiver',name),context)('synthetic-id',saved);
    assert.equal(actual,typeof result==='boolean'?false:null);
    assert.equal(context.calls.length,1);
    assert.equal(context.notices.length,0);
  });
}
