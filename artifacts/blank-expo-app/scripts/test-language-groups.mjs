import assert from 'node:assert/strict';
import {test} from 'node:test';
import {groupLanguages,languageGroup,LANGUAGE_GROUPS} from '../../../lib/api-client-react/src/language-groups.ts';
test('six shared groups preserve every entry exactly once',()=>{
  assert.deepEqual(LANGUAGE_GROUPS,['International','Indian','Asian','European','African','Latin American']);
  const entries=['en-IN','en-US','as','brx','doi','ks','mni','ne','sa','sat','ar','fa','tr','es-ES','es-US','pt-BR','pt-PT','yo','hi','zh','cy','su','ln','ht'].map(code=>({code}));
  const groups=groupLanguages(entries);
  assert.equal(groups.flatMap(g=>g.languages).length,entries.length);
  assert.equal(new Set(groups.flatMap(g=>g.languages.map(l=>l.code))).size,entries.length);
  assert.deepEqual(groups[0].languages.map(l=>l.code),['en-IN','en-US']);
  for(const code of ['as','brx','doi','ks','mni','ne','sa','sat']) assert.equal(languageGroup(code),'Indian');
  for(const code of ['ar-XA','fa','tr-TR']) assert.equal(languageGroup(code),'Asian');
  for(const code of ['pt-BR','es-US','ht']) assert.equal(languageGroup(code),'Latin American');
  for(const code of ['es-ES','pt-PT','cy']) assert.equal(languageGroup(code),'European');
});
