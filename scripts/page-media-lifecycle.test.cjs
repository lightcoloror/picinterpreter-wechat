'use strict';
// Execute actual component effect/cleanup expressions, without rendering Taro or
// opening media. Point PAGE_MEDIA_FIXTURE_ROOT (or PAGE_SCOPE_FIXTURE_ROOT) at
// R41/baseline-source for the frozen regression proof. All state is synthetic.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(process.env.PAGE_MEDIA_FIXTURE_ROOT || process.env.PAGE_SCOPE_FIXTURE_ROOT || path.join(__dirname, '..'));
const files = {
  expression: 'src/features/communication/ExpressionWorkspace.tsx',
  receiver: 'src/features/communication/ReceiverWorkspace.tsx'
};

function find(page, predicate) {
  const filename = path.join(root, files[page]);
  const ast = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found;
  function visit(node) {
    if (!found && predicate(node, ast)) found = node;
    if (!found) ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.ok(found, `missing actual lifecycle expression in ${files[page]}`);
  return { node: found, ast };
}
function variable(page, name) {
  const { node, ast } = find(page, node => ts.isVariableDeclaration(node) && node.name.getText() === name);
  return node.initializer.getText(ast);
}
function hook(page, name, predicate) {
  const { node, ast } = find(page, node => ts.isCallExpression(node) && node.expression.getText() === name && predicate(node));
  return node.arguments[0].getText(ast);
}
function contextEffect(page) {
  return hook(page, 'useEffect', node => node.arguments[1]?.getText().includes('textAi.contextKey'));
}
function unmountEffect(page) {
  const marker = page === 'expression' ? 'shareGenerationRef' : 'recognitionGenerationRef';
  return hook(page, 'useEffect', node => node.arguments[1]?.getText().replace(/\s/g, '') === '[]' && node.arguments[0].getText().includes(marker));
}
function evaluate(source, context) {
  const box = { module: { exports: null }, ...context };
  vm.runInNewContext(ts.transpileModule(`module.exports = (${source});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 }
  }).outputText, box);
  return box.module.exports;
}

function expressionFixture(active) {
  const transportStops = [], cancellations = [], state = [];
  const context = {
    pageActiveRef: { current: active }, aiContextRef: { current: 'synthetic-A' },
    textAi: { contextKey: 'synthetic-B' }, speechGenerationRef: { current: 4 },
    aiGenerationRef: { current: 5 }, aiPendingRef: { current: true },
    shareGenerationRef: { current: 6 }, sharePendingRef: { current: true },
    isSpeakingRef: { current: true },
    setIsSpeaking: value => state.push(['speaking', value]),
    setIsGeneratingAi: value => state.push(['generating', value]), setNotice() {},
    wechatSpeechPort: { synthetic: 'speech-B' }, wechatTileAudioPort: { synthetic: 'tile-B' },
    stopExpressionPlayback: () => transportStops.push('B'),
    candidateAutoplayControllerRef: { current: {
      cancel(options = {}) {
        cancellations.push(options.stopActivePlayback !== false);
        if (options.stopActivePlayback !== false) transportStops.push('B');
        return { hadActive: true };
      }
    } }
  };
  context.invalidatePendingAi = evaluate(variable('expression', 'invalidatePendingAi'), context);
  context.stopSpeechPlayback = evaluate(variable('expression', 'stopSpeechPlayback'), context);
  return { context, transportStops, cancellations, state };
}

function receiverFixture(active) {
  const transportStops = [], state = [], clearedTimers = [];
  const context = {
    pageActiveRef: { current: active }, textAi: { contextKey: 'synthetic-B' },
    aiGenerationRef: { current: 3 }, aiPendingRef: { current: true },
    recognitionGenerationRef: { current: 4 }, dialectGenerationRef: { current: 5 },
    dialectAudioGenerationRef: { current: 6 }, recognitionActivityTimerRef: { current: 'synthetic-timer' },
    assistanceRef: { current: 'synthetic-A-assistance' },
    isListening: true, isDialectNormalizing: true, dialectAudioPhase: 'recording',
    setIsAiResegmenting: value => state.push(['ai', value]),
    setPendingAiSuggestion: value => state.push(['suggestion', value]),
    setIsListening: value => state.push(['listening', value]),
    setIsDialectNormalizing: value => state.push(['dialect', value]),
    setDialectAudioConsent: value => state.push(['consent', value]),
    setDialectAudioPhase: value => state.push(['phase', value]),
    setAssistanceRequest: value => state.push(['assistance', value]), setNotice() {},
    clearRecognitionActivity: () => state.push(['activity', false]),
    clearTimeout: timer => clearedTimers.push(timer)
  };
  const stop = port => () => transportStops.push({ port, foregroundAtCall: context.pageActiveRef.current });
  context.wechatSpeechPort = { stop: stop('speech-B') };
  context.wechatRecognitionPort = { cancel: stop('recognition-B') };
  context.taroDialectAudioRecognitionPort = { cancel: stop('dialect-B') };
  context.invalidateTextAi = evaluate(variable('receiver', 'invalidateTextAi'), context);
  context.cancelHiddenRecognition = evaluate(variable('receiver', 'cancelHiddenRecognition'), context);
  return { context, transportStops, state, clearedTimers };
}

test('expression: hidden A context change invalidates local continuations without stopping B', () => {
  const f = expressionFixture(false);
  evaluate(contextEffect('expression'), f.context)();
  assert.deepEqual(f.transportStops, []);
  assert.deepEqual(f.cancellations, [false]);
  assert.equal(f.context.aiGenerationRef.current, 6);
  assert.equal(f.context.speechGenerationRef.current, 5);
  assert.equal(f.context.aiPendingRef.current, false);
  assert.equal(f.context.isSpeakingRef.current, false);
});

test('expression: foreground context change still cancels playback exactly once', () => {
  const f = expressionFixture(true);
  evaluate(contextEffect('expression'), f.context)();
  assert.deepEqual(f.cancellations, [false]);
  assert.deepEqual(f.transportStops, ['B']);
  assert.equal(f.context.aiGenerationRef.current, 6);
});

test('expression: unchanged context performs no invalidation or transport stop', () => {
  const f = expressionFixture(true);
  f.context.textAi.contextKey = 'synthetic-A';
  evaluate(contextEffect('expression'), f.context)();
  assert.deepEqual(f.cancellations, []);
  assert.deepEqual(f.transportStops, []);
  assert.equal(f.context.aiGenerationRef.current, 5);
});

for (const activeAtUnmount of [false, true]) test(`expression: ${activeAtUnmount ? 'foreground' : 'hidden'} unmount preserves the transport ownership boundary`, () => {
  const f = expressionFixture(true);
  const cleanup = evaluate(unmountEffect('expression'), f.context)();
  f.context.pageActiveRef.current = activeAtUnmount;
  cleanup();
  assert.deepEqual(f.transportStops, activeAtUnmount ? ['B'] : []);
  assert.deepEqual(f.cancellations, [false]);
  assert.equal(f.context.pageActiveRef.current, false);
  assert.equal(f.context.speechGenerationRef.current, 5);
  assert.equal(f.context.aiGenerationRef.current, 6);
  assert.equal(f.context.shareGenerationRef.current, 7);
});

for (const mode of ['hidden', 'rejected', 'restoration-muted']) test(`expression: candidate scheduling ${mode} branch cancels only its permitted transport`, () => {
  const f = expressionFixture(mode !== 'hidden');
  Object.assign(f.context, {
    rejectionSelectionRef: { current: 'synthetic-output' },
    session: { pipeline: { outputSignature: 'synthetic-output', candidateSentences: ['合成原句'] } },
    previousAiSelectionRef: { current: 'synthetic-selection' }, selectionSignature: 'synthetic-selection',
    candidatesRejectedRef: { current: mode === 'rejected' },
    restorationMutedRef: { current: mode === 'restoration-muted' }
  });
  const source = hook('expression', 'useEffect', node => node.arguments[0].getText().includes('controller.schedule'));
  evaluate(source, f.context)();
  assert.deepEqual(f.transportStops, mode === 'hidden' ? [] : ['B']);
  assert.deepEqual(f.cancellations, [mode !== 'hidden']);
});

test('receiver: hidden A context change keeps local generations invalid but does not stop B media', () => {
  const f = receiverFixture(false);
  evaluate(contextEffect('receiver'), f.context)();
  assert.deepEqual(f.transportStops, []);
  assert.equal(f.context.aiGenerationRef.current, 4);
  assert.equal(f.context.recognitionGenerationRef.current, 5);
  assert.equal(f.context.dialectGenerationRef.current, 6);
  assert.equal(f.context.dialectAudioGenerationRef.current, 7);
  assert.equal(f.context.aiPendingRef.current, false);
  assert.equal(f.context.assistanceRef.current, null);
});

test('receiver: foreground context change still stops speech and both recognition transports', () => {
  const f = receiverFixture(true);
  evaluate(contextEffect('receiver'), f.context)();
  assert.deepEqual(f.transportStops.map(x => x.port), ['speech-B', 'recognition-B', 'dialect-B']);
  assert.ok(f.transportStops.every(x => x.foregroundAtCall));
});

test('receiver: hide cancels the current page before marking it hidden, then late events cannot stop B', () => {
  const f = receiverFixture(true);
  const hide = hook('receiver', 'useDidHide', node => node.arguments[0].getText().includes('assistanceRef'));
  evaluate(hide, f.context)();
  assert.equal(f.context.pageActiveRef.current, false);
  assert.equal(f.transportStops.length, 3);
  assert.ok(f.transportStops.every(x => x.foregroundAtCall));
  f.transportStops.length = 0;
  evaluate(contextEffect('receiver'), f.context)();
  assert.deepEqual(f.transportStops, []);
});

test('receiver: showing the page restores foreground cancellation without starting media', () => {
  const f = receiverFixture(false);
  const show = hook('receiver', 'useDidShow', node => node.arguments[0].getText().includes('pageActiveRef'));
  evaluate(show, f.context)();
  assert.equal(f.context.pageActiveRef.current, true);
  assert.deepEqual(f.transportStops, []);
  evaluate(contextEffect('receiver'), f.context)();
  assert.equal(f.transportStops.length, 3);
});

for (const activeAtUnmount of [false, true]) test(`receiver: ${activeAtUnmount ? 'foreground' : 'hidden'} unmount clears local timers and respects media ownership`, () => {
  const f = receiverFixture(activeAtUnmount);
  const cleanup = evaluate(unmountEffect('receiver'), f.context)();
  cleanup();
  assert.deepEqual(f.transportStops.map(x => x.port), activeAtUnmount ? ['recognition-B', 'speech-B', 'dialect-B'] : []);
  assert.equal(f.context.pageActiveRef.current, false);
  assert.deepEqual(f.clearedTimers, ['synthetic-timer']);
  assert.equal(f.context.recognitionActivityTimerRef.current, null);
  assert.equal(f.context.recognitionGenerationRef.current, 5);
  assert.equal(f.context.aiGenerationRef.current, 4);
  assert.equal(f.context.dialectGenerationRef.current, 6);
  assert.equal(f.context.dialectAudioGenerationRef.current, 7);
});
