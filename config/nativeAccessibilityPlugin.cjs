// Taro modifyBuildAssets adapter. Runtime serialization and actions stay original.
// WeChat WeUI references and build evidence are recorded in the AAC stage note.
'use strict';
const { RawSource } = require('webpack').sources;
const TAGS = ['view', 'button', 'text', 'image', 'icon'];
const BINDINGS = {
  'aria-label': "{{i.ariaLabel}}",
  'aria-role': "{{i.ariaRole}}",
  // Do not treat a persisted string "false" as truthy.
  'aria-hidden': "{{i.ariaHidden === true || i.ariaHidden === 'true'}}"
};
const opening = /<!--[\s\S]*?-->|<(?:view|button|text|image|icon)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/g;
function addSemanticBindings(source) {
  return source.replace(opening, tag => {
    if (tag.startsWith('<!--')) return tag;
    let added = '';
    for (const [name, binding] of Object.entries(BINDINGS)) {
      if (!new RegExp('\\s' + name + '(?=[\\s=/>])').test(tag)) added += ` ${name}="${binding}"`;
    }
    return tag.replace(/(\/?)>$/, (_, slash) => `${added}${slash}>`);
  });
}
function applySemanticBindings(assets, platform) {
  if (platform !== 'weapp') return [];
  const changed=[];
  for (const [name, asset] of Object.entries(assets)) {
    if (!/(^|\/)base\.wxml$/.test(name)) continue;
    const before=String(asset.source());
    const after=addSemanticBindings(before);
    if (after !== before) { assets[name]=new RawSource(after); changed.push(name); }
  }
  return changed;
}
function nativeAccessibilityPlugin(ctx) {
  // Documented Taro plugin hook, called before artifact hashing/afterEmit.
  ctx.modifyBuildAssets(({assets}) => applySemanticBindings(assets, process.env.TARO_ENV));
}
module.exports=nativeAccessibilityPlugin;
module.exports.addSemanticBindings=addSemanticBindings;
module.exports.applySemanticBindings=applySemanticBindings;
module.exports.TAGS=TAGS;
