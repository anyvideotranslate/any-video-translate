import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const ts=createRequire(import.meta.url)('typescript');
async function load(path) {
  const source=await readFile(new URL(path,import.meta.url),'utf8');
  const m={exports:{}};
  new Function('module','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText)(m,m.exports);
  return m.exports;
}
const {sourceLanguages,sourceLanguageName,groupLanguages}=await load('../../../lib/api-client-react/src/language-groups.ts');
const catalog=[
  {code:'en-IN',name:'English (India)',native:'English',voiceAvailable:true},
  {code:'en-US',name:'English (US)',native:'English',voiceAvailable:true},
  {code:'en-GB',name:'English (UK)',native:'English',voiceAvailable:true},
  {code:'es-ES',name:'Spanish (Spain)',native:'Español'},
  {code:'es-419',name:'Spanish (Latin America)',native:'Español'},
  {code:'pt-PT',name:'Portuguese (Portugal)',native:'Português'},
  {code:'pt-BR',name:'Portuguese (Brazil)',native:'Português'},
  {code:'fr',name:'French',native:'Français'}, {code:'ar',name:'Arabic',native:'العربية'},
];
const before=JSON.stringify(catalog), sources=sourceLanguages(catalog);
assert.deepEqual(sources.map(l=>l.code),['en','es','pt','fr','ar']);
assert.deepEqual(sources.map(l=>l.name),['English','Spanish','Portuguese','French','Arabic']);
assert.equal(sourceLanguageName('en-IN',catalog),'English');
assert.equal(sourceLanguageName('pt_BR',catalog),'Portuguese');
assert.equal(JSON.stringify(catalog),before,'target variants unchanged');
assert.equal(groupLanguages(sources)[0].languages.length,1);
const {purchaseDrafts}=await load('../lib/topUpReturn.ts');
const media={uri:'file:///private/clip.mp4',name:'clip.mp4',sizeBytes:12,mimeType:'video/mp4'};
const entries=[{id:1,media,languageCode:'ta',sourceLanguage:'en',audioMode:'mute',ready:false,
  previewId:'guest-only-preview',confirmedMinutes:176,confirmedMultiplier:1},
  {id:2,media,languageCode:'ta',audioMode:'mute',ready:true,jobId:'running'}];
const drafts=purchaseDrafts(entries);
assert.equal(drafts.length,1);
assert.equal(drafts[0].media,media);
assert.equal(drafts[0].languageCode,'ta');
for(const key of ['id','jobId','previewId','confirmedMinutes','confirmedMultiplier']) assert.equal(key in drafts[0],false,key);
assert.equal(drafts[0].ready,false);
const home=await readFile(new URL('../components/TranslateHome.tsx',import.meta.url),'utf8');
assert.match(home,/Not enough minutes\. Top up to continue\./);
assert.match(home,/if\(needsTopUp\) \{ onTopUp\?\.\(\); return; \}/);
assert.doesNotMatch(home,/home-change-selection|Change video or language/);
assert.match(home,/testID="upload-gradient"/);
const index=await readFile(new URL('../app/index.tsx',import.meta.url),'utf8');
assert.match(index,/onClose=\{\(\) => setAuthVisible\(false\)\}/,
  'AuthDialog invokes close on success too: retain purchase intent until the signed-in effect consumes it');
console.log('Build14: shared source uniqueness, unchanged target variants, safe draft handoff and top-up action passed.');
