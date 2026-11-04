// Product adapter + installed Taro 4.2 serializer; no real wx/AT/model calls.
'use strict';
const {test,before}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const plugin=require('../config/nativeAccessibilityPlugin.cjs');
const {RawSource}=require('webpack').sources;
let runtime,hydrate;
before(async()=>{
  // Taro normally supplies these optional DOM-feature compile constants.
  for(const k of ['ENABLE_INNER_HTML','ENABLE_ADJACENT_HTML','ENABLE_CLONE_NODE','ENABLE_CONTAINS','ENABLE_SIZE_APIS','ENABLE_TEMPLATE_CONTENT'])globalThis[k]=false;
  const file=p=>pathToFileURL(require.resolve(p)).href;
  await import(file('@tarojs/plugin-platform-weapp/dist/runtime.js'));
  runtime=await import(file('@tarojs/runtime/dist/index.js'));
  ({hydrate}=await import(file('@tarojs/runtime/dist/hydrate.js')));
});
test('template bindings match actual WeChat Taro hydration and live updates, including removal',()=>{
  const element=runtime.document.createElement('button');
  element.setAttribute('aria-label','合成停止');element.setAttribute('aria-role','button');
  const data=hydrate(element);assert.equal(data.ariaLabel,'合成停止');assert.equal(data.ariaRole,'button');
  const template=plugin.addSemanticBindings('<button class="{{i.cl}}" id="{{i.uid}}"></button>');
  for(const [attr,key]of [['aria-label','ariaLabel'],['aria-role','ariaRole']]){
    assert.ok(template.includes(attr+'="{{i.'+key+'}}"'));assert.ok(data[key]);
  }
  const root=runtime.document.createElement('root'),updates=[];root.enqueueUpdate=p=>updates.push(p);root.appendChild(element);updates.length=0;
  element.setAttribute('aria-label','合成返回');assert.ok(updates.some(p=>p.path.endsWith('.ariaLabel')&&p.value==='合成返回'));
  element.removeAttribute('aria-label');assert.ok(updates.some(p=>p.path.endsWith('.ariaLabel')&&p.value===''));
  assert.equal(hydrate(element).ariaLabel,undefined);
});
test('hidden boolean and string false stay visible; only explicit true hides',()=>{
  const expression=plugin.addSemanticBindings('<image />').match(/aria-hidden="{{(.*?)}}"/)[1];
  for(const [value,expected]of [[undefined,false],[false,false],['false',false],['',false],[true,true],['true',true]]){
    const element=runtime.document.createElement('image');if(value!==undefined)element.setAttribute('aria-hidden',value);
    const i=hydrate(element);assert.equal(vm.runInNewContext(expression,{i}),expected);
  }
});
test('existing native attributes and quoted comparisons are preserved; adapter is idempotent',()=>{
  const input='<view wx:if="{{i.n > 0}}" aria-label="已有标签"><text aria-hidden>装饰</text><image aria-role="img" /></view>';
  const once=plugin.addSemanticBindings(input);assert.equal(plugin.addSemanticBindings(once),once);
  assert.ok(once.includes('wx:if="{{i.n > 0}}"'));assert.ok(once.includes('aria-label="已有标签"'));
  assert.equal((once.match(/aria-label=/g)||[]).length,3);assert.ok(once.includes('<text aria-hidden '));
});
test('native input/textarea, unknown components, event bindings and comments are not rewritten',()=>{
  const input='<!-- <view aria-label="example"/> --><textarea bindinput="eh" focus="{{i.focus}}"/><input bindfocus="eh"/><custom-view role="status" />';
  assert.equal(plugin.addSemanticBindings(input),input);
  const view=plugin.addSemanticBindings('<view bindtap="eh" role="status" />');
  assert.ok(view.includes('role="status"'));assert.ok(!view.includes('i.role'));assert.ok(view.includes('bindtap="eh"'));
});
test('official hook patches every generated base template and leaves data/script assets byte-identical',()=>{
  const assets={'base.wxml':new RawSource('<view><button>返回</button></view>'),'packages/a/base.wxml':new RawSource('<image />'),'app.js':new RawSource('synthetic-runtime'),'record.json':new RawSource('{"original":"unchanged"}')};
  const js=assets['app.js'],record=assets['record.json'];let callback;
  plugin({modifyBuildAssets(fn){callback=fn;}});assert.equal(typeof callback,'function');
  const old=process.env.TARO_ENV;try{process.env.TARO_ENV='weapp';callback({assets});}finally{if(old===undefined)delete process.env.TARO_ENV;else process.env.TARO_ENV=old;}
  assert.ok(assets['base.wxml'].source().includes('i.ariaLabel'));assert.ok(assets['packages/a/base.wxml'].source().includes('i.ariaHidden'));
  assert.equal(assets['app.js'],js);assert.equal(assets['record.json'],record);
});
test('other platforms and non-base files are not changed',()=>{
  const value=new RawSource('<view />'),assets={'base.wxml':value,'page.wxml':value};
  assert.deepEqual(plugin.applySemanticBindings(assets,'h5'),[]);assert.equal(assets['base.wxml'],value);
  plugin.applySemanticBindings(assets,'weapp');assert.equal(assets['page.wxml'],value);
});
test('actual patient action JSX retains a meaningful button label and marks glyph/image as decorative',()=>{
  const ts=require('typescript'),React=require('react');
  const core=path.resolve(__dirname,'../../cboard/src/common/communicationSupport/patientActionLanguage.js');
  const coreBox={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(core,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,coreBox);
  const filename=path.resolve(__dirname,'../src/features/communication/PatientActionButton.tsx'),box={exports:{},require:name=>{
    if(name==='react')return React;if(name==='@tarojs/components')return {Button:'button',Image:'image',Text:'text'};
    if(name.includes('patientActionLanguage'))return coreBox.exports;if(name.endsWith('.svg'))return 'synthetic-icon.svg';throw Error(name);
  }};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2020}}).outputText,{...box,require:name=>name==='react/jsx-runtime'?require('react/jsx-runtime'):box.require(name)});
  const tree=box.exports.default({action:'clear',outputIcon:'clear',onClick(){}});
  assert.equal(tree.type,'button');assert.ok(tree.props.ariaLabel.includes('清空'));
  const children=React.Children.toArray(tree.props.children);assert.equal(children[0].props['aria-hidden'],true);
  const e=runtime.document.createElement('button');e.setAttribute('ariaLabel',tree.props.ariaLabel);assert.equal(hydrate(e).ariaLabel,tree.props.ariaLabel);
});
