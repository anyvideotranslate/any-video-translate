export const adminPricingPanel = `<div style="max-width:1080px;margin:auto;padding:0 24px">
<section aria-labelledby="pricing-heading"><h2 id="pricing-heading">Minute pack prices</h2>
<p>Approved display prices. Google Play charges its store prices, configured separately in Play Console.</p>
<div id="admin-price-catalog" style="overflow-x:auto">Loading prices…</div>
<p>Location-based currency is display-only. Future web charges require verified card or billing country. INR is only for Indian cards or Indian payment methods. No VPN blocking.</p>
</section></div>`;

export const adminPricingScript = `
void(async()=>{
const container=document.getElementById('admin-price-catalog');
try{
 const clerk=await adminAuth,token=await clerk.session?.getToken();
 if(!token)throw Error('Sign in to view administration prices.');
 const response=await fetch('/api/admin/pricing',{credentials:'same-origin',headers:{Authorization:'Bearer '+token}});
 const data=await response.json();if(!response.ok)throw Error(data.error||'Prices unavailable');
 const currencies=['USD','EUR','GBP','INR'],table=document.createElement('table'),head=document.createElement('tr');
 for(const label of ['Pack / product',...currencies]){const th=document.createElement('th');th.textContent=label;head.append(th)}table.append(head);
 const money=(amount,currency,rate)=>new Intl.NumberFormat(currency==='INR'?'en-IN':'en-US',{style:'currency',currency,currencyDisplay:'narrowSymbol',minimumFractionDigits:rate||currency!=='INR'?2:0,maximumFractionDigits:rate||currency!=='INR'?2:0}).format(amount);
 for(const pack of data.currencies.USD){
  const row=document.createElement('tr'),label=document.createElement('td');
  label.textContent=pack.minutes+' minutes'+(pack.minutes===60?' · Most popular':pack.minutes===400?' · Best value':'')+' / avt_minutes_'+(pack.minutes===60?'60b':pack.minutes);row.append(label);
  for(const currency of currencies){const p=data.currencies[currency].find(p=>p.minutes===pack.minutes),cell=document.createElement('td');cell.textContent=money(p.amount,currency,false)+' ('+money(p.amount/p.minutes,currency,true)+'/min)';row.append(cell)}
  table.append(row);
 }
 container.replaceChildren(table);
}catch(error){container.textContent=error.message||'Prices unavailable.'}
})();
`;
