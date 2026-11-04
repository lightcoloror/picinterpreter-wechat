'use strict';
// Reuse the actual-source TypeScript AST callback harness used by the receiver
// and text-AI callback tests; no renderer, platform request or copied callback.
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const filename = path.join(__dirname, '../src/features/communication/ProductSupportPanel.tsx');
const source = fs.readFileSync(filename, 'utf8');
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function walk(fn) { const visit = n => { fn(n); ts.forEachChild(n, visit); }; visit(ast); }
function extract(name, context) {
  let value; walk(n => { if (ts.isVariableDeclaration(n) && n.name.getText(ast) === name) value = n.initializer.getText(ast); });
  assert.ok(value, name);
  const box = { ...context, module: { exports: {} } };
  vm.runInNewContext(ts.transpileModule('module.exports=' + value,
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, box);
  return box.module.exports;
}
function feedbackButton() {
  let value; walk(n => { if (ts.isJsxOpeningElement(n) && n.tagName.getText(ast) === 'Button' &&
    n.attributes.properties.some(p => p.name?.getText(ast) === 'id' && p.initializer?.text === 'product-support-feedback-button')) value = n; });
  assert.ok(value); return value;
}
function clipboardCalls() {
  const calls = [];
  walk(n => {
    if (ts.isCallExpression(n) && /(?:^|\.)setClipboardData$/.test(n.expression.getText(ast))) calls.push(n);
  });
  return calls;
}
function trapTaro(payloads) {
  const used = [];
  const Taro = new Proxy({}, {
    get(_target, key) {
      if (key === 'setClipboardData') {
        used.push('setClipboardData');
        return async ({ data }) => { payloads.push(data); };
      }
      used.push(String(key));
      throw Error('unexpected Taro.' + String(key));
    },
  });
  return { used, Taro };
}
test('native feedback is reachable without inventing a support address or attaching private data', () => {
  const b = feedbackButton(), attributes = b.attributes.properties;
  assert.equal(attributes.find(p => p.name?.getText(ast) === 'openType').initializer.text, 'feedback');
  assert.deepEqual(attributes.map(p => p.name?.getText(ast)), ['id', 'openType', 'onError']);
  assert.doesNotMatch(source, /反馈入口尚未开放|setClipboardData\(\{ data: (?:session|history|draft)/);
  assert.match(source, /提交申请不等于已经删除数据/);
  assert.match(source, /不要附上患者姓名、病历、照片、密码或验证码/);
});
test('native-feedback failure gives guidance without claiming submission or deletion', () => {
  const attr = feedbackButton().attributes.properties.find(p => p.name?.getText(ast) === 'onError');
  const notices = [], box = { module: { exports: {} }, setNotice: x => notices.push(x) };
  vm.runInNewContext(ts.transpileModule('module.exports=' + attr.initializer.expression.getText(ast),
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, box);
  box.module.exports();
  assert.match(notices[0], /暂时无法打开/); assert.doesNotMatch(notices[0], /已提交|已删除/);
});
test('configured support copy stays explicit and copies only the configured address', async () => {
  const data = [], notices = [];
  const copy = extract('copy', { target: { kind: 'email', value: 'support@example.test' },
    Taro: { setClipboardData: async x => { data.push(x.data); } }, setNotice: x => notices.push(x) });
  assert.deepEqual(data, []); await copy();
  assert.deepEqual(data, ['support@example.test']); assert.match(notices.at(-1), /邮箱已复制/);
});
test('copy failure or absent configured address cannot become successful feedback', async () => {
  const notices = []; let calls = 0;
  const context = { Taro: { setClipboardData: async () => { calls++; throw Error('synthetic'); } }, setNotice: x => notices.push(x) };
  await extract('copy', { ...context, target: null })(); assert.equal(calls, 0);
  await extract('copy', { ...context, target: { kind: 'link', value: 'https://support.example.test' } })();
  assert.equal(calls, 1); assert.match(notices.at(-1), /复制失败/); assert.doesNotMatch(notices.at(-1), /已提交|已删除/);
  assert.doesNotMatch(notices.at(-1), /已复制|已核验|已受理/);
});
test('configured copy entry is labelled as the privacy consultation and account/data deletion URL', () => {
  assert.match(source, /复制隐私咨询与删除申请网址/);
  assert.match(source, /隐私咨询与账号\/数据删除申请网址/);
  assert.match(source, /浏览器中打开/);
  assert.match(source, /保存申请编号和查询码/);
  assert.match(source, /主动回到该页面查看办理反馈/);
  assert.match(source, /复制不等于提交/);
  assert.match(source, /提交也不等于完成身份核验或实际删除/);
});
test('copying the configured website address reports browser opening without claiming submission', async () => {
  const data = [], notices = [];
  const copy = extract('copy', { target: { kind: 'link', value: 'https://tuyujia.com.cn/support/' },
    Taro: { setClipboardData: async x => { data.push(x.data); } }, setNotice: x => notices.push(x) });
  assert.deepEqual(data, []); await copy();
  assert.deepEqual(data, ['https://tuyujia.com.cn/support/']);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /浏览器中打开/);
  assert.match(notices[0], /隐私咨询与删除申请/);
  assert.doesNotMatch(notices[0], /已提交|已删除|已核验|已受理/);
});
test('copied payload is exactly the configured static address, never private account data', async () => {
  assert.doesNotMatch(source, /https?:\/\/|tuyujia\.com\.cn|process\.env/);
  assert.doesNotMatch(source, /getUserProfile|getUserInfo|getStorage|useSelector|useContext|queryCode|requestNumber|realName|fullName|avatar|photo|token/i);
  const calls = clipboardCalls();
  assert.equal(calls.length, 1);
  const [arg] = calls[0].arguments;
  assert.ok(ts.isObjectLiteralExpression(arg));
  assert.equal(arg.properties.length, 1);
  const property = arg.properties[0];
  assert.ok(ts.isPropertyAssignment(property));
  assert.equal(property.name.getText(ast), 'data');
  assert.equal(property.initializer.getText(ast), 'target.value');
  let targetCall; walk(n => { if (ts.isCallExpression(n) && n.expression.getText(ast) === 'productSupportTarget') targetCall = n; });
  assert.ok(targetCall); assert.equal(targetCall.arguments.length, 0);
  const data = [];
  const copy = extract('copy', { target: { kind: 'link', value: 'https://tuyujia.com.cn/support/' },
    Taro: { setClipboardData: async x => { data.push(x.data); } }, setNotice: () => {} });
  await copy();
  assert.deepEqual(data, ['https://tuyujia.com.cn/support/']);
  assert.doesNotMatch(data[0], /[?#]|token|name|photo/i);
});
test('copy performs no proactive network, submission or broadcast and only writes on explicit call', async () => {
  assert.doesNotMatch(source, /useEffect|onSubmit|<form/i);
  assert.doesNotMatch(source, /Taro\.(?:request|uploadFile|downloadFile|getClipboardData|navigateTo|redirectTo)|fetch\(|XMLHttpRequest|WebView|web-view|eventCenter|\.emit\(|\.publish\(|textToSpeech|WechatSI|createInnerAudioContext|playVoice/);
  const payloads = [], notices = [], trap = trapTaro(payloads);
  const copy = extract('copy', { target: { kind: 'link', value: 'https://tuyujia.com.cn/support/' },
    ...trap, setNotice: x => notices.push(x) });
  assert.deepEqual(payloads, []);
  await copy();
  assert.deepEqual(trap.used, ['setClipboardData']);
  assert.deepEqual(payloads, ['https://tuyujia.com.cn/support/']);
  assert.equal(notices.length, 1);
});
