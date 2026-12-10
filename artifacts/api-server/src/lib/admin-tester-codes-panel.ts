export const testerCodesPanel = `<section><h2>Tester codes</h2><p>Each redemption adds 30:00 bonus minutes, used first and expiring 30 days after redemption. One redemption per account per code.</p><form id="tester-code-form"><label>Maximum accounts <input id="tester-code-uses" type="number" min="1" max="1000" value="1" required></label><button>Create code</button></form><p id="tester-code-result" role="status"></p></section>`;
export const testerCodesScript = `
let codeRequest=null;
document.getElementById('tester-code-form').onsubmit=async e=>{
  e.preventDefault();
  if(!codeRequest)codeRequest={id:crypto.randomUUID(),code:crypto.randomUUID().replaceAll('-','').toUpperCase(),maxUses:Number(document.getElementById('tester-code-uses').value)};
  const out=document.getElementById('tester-code-result');
  try{await request('/tester-codes',{method:'POST',body:JSON.stringify(codeRequest)});out.textContent='Tester code: '+codeRequest.code+' · 30:00 per account · '+codeRequest.maxUses+' accounts · valid 30 days';codeRequest=null;}
  catch(e){out.textContent=e.message+' Retry preserves the same code and request ID.'}
};`;
