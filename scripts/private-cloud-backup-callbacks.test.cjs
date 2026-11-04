'use strict';
// Reuse the project's actual-source TypeScript AST callback harness.
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
const file = path.join(__dirname, '../src/packages/backup/pages/library/index.tsx');
const source = fs.readFileSync(file, 'utf8');
const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function extract(name, context) {
  let expression;
  function visit(n) { if (ts.isVariableDeclaration(n) && n.name.getText(ast) === name) expression = n.initializer.getText(ast); ts.forEachChild(n, visit); }
  visit(ast); assert.ok(expression, name);
  const box = { ...context, module: { exports: null } };
  vm.runInNewContext(ts.transpileModule('module.exports=' + expression, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, box);
  return box.module.exports;
}
for (const name of ['uploadPrivateLibrary','downloadPrivateLibrary','deletePrivateLibrary','uploadPrivateDeviceData','downloadPrivateDeviceData','deletePrivateDeviceData']) {
  test(name + ' refuses stale callbacks before reading identity, prompting or sending data', async () => {
    const notices = [];
    const message = '本版本暂未开放私有云备份。可使用本机 ZIP 导出和恢复。';
    const allow = extract('allowPrivateCloudBackup', { privateCloudBackupAvailable: false, finish: r => notices.push(r), PRIVATE_CLOUD_BACKUP_UNAVAILABLE_MESSAGE: message });
    const action = extract(name, { allowPrivateCloudBackup: allow });
    // Any access to the original callback's later dependencies would throw.
    await action(); assert.equal(notices.length, 1); assert.equal(notices[0].ok, false); assert.equal(notices[0].message, message);
  });
}
test('cloud controls have an explicit unavailable branch while local backup controls remain', () => {
  let branch;
  function visit(n) { if (ts.isConditionalExpression(n) && n.condition.getText(ast) === 'privateCloudBackupAvailable') branch = n; ts.forEachChild(n, visit); }
  visit(ast); assert.ok(branch);
  assert.match(branch.whenTrue.getText(ast), /private-library-cloud-upload-button/);
  assert.match(branch.whenTrue.getText(ast), /private-device-data-cloud-upload-button/);
  assert.match(branch.whenFalse.getText(ast), /private-cloud-backup-unavailable/);
  assert.doesNotMatch(branch.whenFalse.getText(ast), /<Button|<Input/);
  assert.match(source, /id='local-device-data-export-button'/);
  assert.match(source, /选择 ZIP 并恢复/);
});
