import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {reviewBrowser,wait} from './review-browser.mjs';
import {buildTranslateFixture} from './translate-review-fixture.mjs';
const browser=await reviewBrowser('build14',9559);
const {cmd,ev,size}=browser;
const root=new URL('../../../generated-artifacts/build14/',import.meta.url);
const q=id=>`document.querySelector('#translate-review [data-testid="${id}"]')`;
const evidence=[];
async function ready(expression){
  for(let i=0;i<600;i++){if(await ev(expression))return;await wait(250);}
  throw Error(`Timed out: ${expression}`);
}
async function shot(name){
  const r=await cmd('Page.captureScreenshot',{format:'png'});
  await fs.mkdir(root,{recursive:true});
  await fs.writeFile(new URL(name+'.png',root),Buffer.from(r.data,'base64'));
}
try{
  await size(320,568);
  await cmd('Page.navigate',{url:process.env.TRANSLATE_REVIEW_URL||'http://127.0.0.1:25876'});
  await ready(`typeof __r!=='undefined' && [...__r.getModules().values()].some(m=>m.publicModule?.exports?.TranslateHome) && document.fonts.status==='loaded'`);
  await ready(`!!document.querySelector('[data-testid="choose-media"]')`);
  await shot('app-live-settled');
  await ev(await buildTranslateFixture());
  await ready(`!!${q('upload-gradient')}`);
  for(const [width,height] of [[320,568],[430,932]]){
    await size(width,height);
    await ev(`window.__translateReview.state({step:'home',entries:[],prepared:null,insufficient:false})`);
    await wait(500);
    const geometry=await ev(`(()=>{const g=${q('upload-gradient')},d=${q('upload-dashed')},a=g.getBoundingClientRect(),b=d.getBoundingClientRect(),s=getComputedStyle(g);
      return {width:${width},tag:g.tagName,paintedGradient:getComputedStyle(g).backgroundImage.includes('gradient')||!!g.querySelector('[style*="linear-gradient"]'),gradientWidth:a.width,parentWidth:g.parentElement.getBoundingClientRect().width,
      insets:[b.left-a.left,b.top-a.top,a.right-b.right,a.bottom-b.bottom],
      corners:[s.borderTopLeftRadius,s.borderTopRightRadius,s.borderBottomLeftRadius,s.borderBottomRightRadius],
      overflow:document.documentElement.scrollWidth>innerWidth};})()`);
    assert.ok(Math.abs(geometry.gradientWidth-geometry.parentWidth)<1,JSON.stringify(geometry));
    assert.ok(geometry.insets.every(n=>Math.abs(n-10)<1),JSON.stringify(geometry));
    assert.ok(geometry.corners.every(n=>parseFloat(n)===24));
    assert.equal(geometry.tag,'DIV');
    assert.equal(geometry.paintedGradient,true,'must paint a real gradient, not the SVG definition with the same export name');
    assert.equal(geometry.overflow,false);
    evidence.push({screen:'upload',...geometry});
    await shot(`upload-${width}`);
    await ev(`window.__translateReview.pick(1);window.__translateReview.state({insufficient:true,prepared:{quote:{can_translate:false}}})`);
    await ready(`!!${q('top-up')}`);
    const before=await ev(`window.__translateReview.log.starts`);
    await ev(`${q('top-up')}.click()`);
    assert.equal(await ev(`window.__translateReview.log.starts`),before);
    assert.ok(await ev(`window.__translateReview.log.topups>0`));
    assert.ok(await ev(`${q('insufficient-minutes')}.textContent.includes('Not enough minutes. Top up to continue.')`));
    assert.equal(await ev(`!!${q('home-change-selection')}`),false);
    await shot(`top-up-${width}`);
    await ev(`window.__translateReview.state({step:'player'})`);
    await ready(`!!${q('result-video-area')}`);
    await wait(400);
    const player=await ev(`(()=>{const v=${q('result-video-area')}.getBoundingClientRect(),d=document.querySelector('#translate-review [aria-label="Download translated file"]').getBoundingClientRect(),s=document.querySelector('#translate-review [aria-label="Share translated file"]').getBoundingClientRect();return{width:${width},height:${height},playerBottom:v.bottom,downloadTop:d.top,shareTop:s.top,downloadBottom:d.bottom,shareBottom:s.bottom};})()`);
    assert.ok(player.downloadTop>=player.playerBottom,JSON.stringify(player));
    assert.ok(player.shareTop>=player.playerBottom,JSON.stringify(player));
    assert.ok(Math.max(player.downloadBottom,player.shareBottom)<=height,JSON.stringify(player));
    evidence.push({screen:'finished',...player});
    await shot(`finished-${width}`);
  }
  await ev(`window.__translateReview.state({step:'progress'})`);
  await ready(`!!${q('progress-stage-preparing')}`);
  assert.doesNotMatch(await ev(`${q('progress-stage-preparing')}.textContent`),/\(0:00\)/);
  assert.doesNotMatch(await ev(`${q('progress-stage-transcribing')}.textContent`),/\(0:00\)/);
  assert.match(await ev(`${q('progress-stage-translating')}.textContent`),/\(0:04\)/);
  await shot('progress');
  await fs.writeFile(new URL('layout-checks.json',root),JSON.stringify(evidence,null,2));
  console.log(JSON.stringify(evidence,null,2));
}finally{browser.close();}
