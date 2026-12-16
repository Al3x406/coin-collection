/* Screenshot importer. No screenshot bytes or OCR text are sent to an AI service. */
(() => {
  'use strict';
  const $ = (root, sel) => root.querySelector(sel);
  const cards = [];
  const queue = [];
  let processing = false, saving = false, worker = null, ocrFailed = false;
  let automaticSearchStopped = false, automaticSearches = 0;
  const hasDOM=typeof document!=='undefined';
  const list = hasDOM && document.getElementById('import-list');
  const progress = hasDOM && document.getElementById('import-progress');
  const count = hasDOM && document.getElementById('import-count');
  const saveReady = hasDOM && document.getElementById('save-ready');
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const yearValid = s => /^-?\d{1,5}$/.test(String(s).trim());
  const moneyValid = s => String(s).trim() !== '' && Number.isFinite(Number(s)) && Number(s) >= 0;
  const typeId = s => String(s || '').match(/^\s*(?:N\s*#\s*)?(\d+)\s*$/i)?.[1] || '';
  function parseText(text) {
    const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let result = {};
    for (const line of lines) {
      const m = line.match(/^(.+?)\s+(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?\s+[^0-9]+?)\s*[·•.\-–—|:]?\s*((?:1[5-9]|20)\d{2})\b/i);
      if (m) { result = {country:m[1].trim(), denomination:m[2].replace(/[·•.\-–—|:]+\s*$/,'').trim(),year:m[3]}; break; }
    }
    const g = String(text).match(/\b(MS|AU|XF|EF|VF|VG|UNC|F|G)\s*\(/i);
    if (g) result.condition = g[1].toUpperCase()==='EF'?'XF':g[1].toUpperCase();
    return result;
  }
  function el(tag, text, cls) { const n=document.createElement(tag); if(text!=null)n.textContent=text;if(cls)n.className=cls;return n; }
  function message(c, text, tone='muted') { const box=$(c.root,'.import-status');box.textContent=text;box.className='import-status mt-2 text-'+tone; }
  function field(c, name) {return $(c.root,'[data-field="'+name+'"]');}
  function val(c,name){return field(c,name).value.trim();}
  function set(c,name,value){field(c,name).value=value??'';}
  function ready(c){
    return !c.removed && !c.saved && !c.busy && !c.uncertain && !c.issueRequired && c.match &&
      c.blobs.obverse && c.blobs.reverse && field(c,'photosConfirmed').checked &&
      field(c,'approved').checked && yearValid(val(c,'year')) && moneyValid(val(c,'estimated')) && moneyValid(val(c,'paid')) &&
      (!c.duplicates.length || c.allowDuplicate);
  }
  function refresh(){
    const active=cards.filter(c=>!c.removed);
    const n=active.filter(ready).length, done=active.filter(c=>c.saved).length;
    count.textContent=active.length?done+' saved · '+n+' ready · '+(active.length-done-n)+' to review':'No screenshots selected';
    saveReady.disabled=saving||!n;
    for(const c of active) $(c.root,'[data-action="save"]').disabled=saving||!ready(c);
  }
  function invalidate(c){
    c.match=null;c.issueRequired=false;c.duplicates=[];c.allowDuplicate=false;field(c,'approved').checked=false;
    $(c.root,'.import-results').replaceChildren();$(c.root,'.import-details').replaceChildren();$(c.root,'.import-duplicates').replaceChildren();
    message(c,'Review the details and find a catalogue match.');refresh();
  }
  function makeCard(file){
    const root=document.getElementById('import-card').content.firstElementChild.cloneNode(true);
    const c={root,file,blobs:{},urls:{},duplicates:[],match:null,busy:true,allowDuplicate:false};
    const uid='import-'+cards.length+'-';
    root.querySelectorAll('[data-field]').forEach(input=>{input.id=uid+input.dataset.field;const label=input.parentElement.querySelector('label');if(label)label.htmlFor=input.id;});
    $(root,'.import-file').textContent=file.name;
    set(c,'acquired',document.getElementById('import-batch-date').value);
    for(const name of ['country','denomination','year','typeId']){
      field(c,name).addEventListener('input',()=>{c.version=(c.version||0)+1;invalidate(c);});
    }
    for(const name of ['condition','estimated','paid','acquired','photosConfirmed','approved'])field(c,name).addEventListener('input',()=>{if(name!=='approved')field(c,'approved').checked=false;refresh();});
    root.querySelectorAll('[data-action]').forEach(btn=>btn.addEventListener('click',async()=>{
      if(c.saved||c.busy||saving)return;
      switch(btn.dataset.action){
        case 'remove': c.removed=true;Object.values(c.urls).forEach(URL.revokeObjectURL);root.remove();refresh();break;
        case 'swap': {const a=c.blobs.obverse,b=c.blobs.reverse;assignPhoto(c,'obverse',b);assignPhoto(c,'reverse',a);break;}
        case 'search': await search(c,false);break;
        case 'save': await saveBatch([c]);break;
      }
    }));
    root.querySelectorAll('[data-replace]').forEach(input=>input.addEventListener('change',async()=>{
      if(!input.files[0]||c.saved||c.busy||saving)return;
      try{const img=await loadImage(input.files[0]);assignPhoto(c,input.dataset.replace,await photoBlob(img,0,0,1,1));}catch(e){message(c,'Could not read replacement photo.','danger');}input.value='';
    }));
    list.append(root);cards.push(c);refresh();return c;
  }
  function assignPhoto(c,side,blob){
    if(c.urls[side]) URL.revokeObjectURL(c.urls[side]);
    c.blobs[side]=blob;
    if(blob){c.urls[side]=URL.createObjectURL(blob);$(c.root,'[data-side="'+side+'"]').src=c.urls[side];}
    field(c,'photosConfirmed').checked=false;field(c,'approved').checked=false;refresh();
  }
  function loadImage(file){return new Promise((resolve,reject)=>{const i=new Image(),url=URL.createObjectURL(file);i.onload=()=>{URL.revokeObjectURL(url);resolve(i);};i.onerror=()=>{URL.revokeObjectURL(url);reject(Error('Unsupported image'));};i.src=url;});}
  function crop(img,x,y,w,h){const canvas=document.createElement('canvas');const sw=Math.round(img.width*w),sh=Math.round(img.height*h);canvas.width=sw;canvas.height=sh;canvas.getContext('2d').drawImage(img,Math.round(img.width*x),Math.round(img.height*y),sw,sh,0,0,sw,sh);return canvas;}
  function photoBlob(img,x,y,w,h){const src=crop(img,x,y,w,h);const out=document.createElement('canvas');out.width=out.height=400;const ctx=out.getContext('2d');ctx.fillStyle='#080808';ctx.fillRect(0,0,400,400);const ratio=Math.min(350/src.width,350/src.height);const dw=src.width*ratio,dh=src.height*ratio;ctx.drawImage(src,(400-dw)/2,(400-dh)/2,dw,dh);return new Promise((resolve,reject)=>out.toBlob(b=>b?resolve(b):reject(Error('Photo encoding failed')),'image/jpeg',.86));}
  function textCrop(img){const src=crop(img,.025,.445,.95,.16);const out=document.createElement('canvas');out.width=Math.max(1000,src.width);out.height=Math.round(src.height*out.width/src.width);const ctx=out.getContext('2d');ctx.drawImage(src,0,0,out.width,out.height);const im=ctx.getImageData(0,0,out.width,out.height);for(let i=0;i<im.data.length;i+=4){const p=im.data[i]*.299+im.data[i+1]*.587+im.data[i+2]*.114;const v=p>145?0:255;im.data[i]=im.data[i+1]=im.data[i+2]=v;}ctx.putImageData(im,0,0);return out;}
  async function getWorker(){
    if(ocrFailed)throw Error('OCR unavailable');
    if(worker)return worker;
    try{
      if(!window.Tesseract)await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('OCR download timed out')),20000);const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';s.onload=()=>{clearTimeout(timer);resolve();};s.onerror=()=>{clearTimeout(timer);reject(Error('OCR download failed'));};document.head.append(s);});
      worker=await window.Tesseract.createWorker('eng');await worker.setParameters({tessedit_pageseg_mode:'6'});return worker;
    }catch(e){ocrFailed=true;throw e;}
  }
  async function json(url){const res=await fetch(url,{credentials:'same-origin'});if(res.redirected)throw Error('Owner login expired. Reopen the importer.');const data=await res.json();if(!res.ok){if(res.status===429)automaticSearchStopped=true;throw Error(data.error||'Request failed');}return data;}
  function queryUrl(path,params){return path+'?'+new URLSearchParams(params);}
  async function lookupLocal(c,match){
    return (await json(queryUrl('/api/screenshot-import/local',{country:match?.country||val(c,'country'),denomination:match?.denomination||val(c,'denomination'),year:val(c,'year'),type_id:match?.numista_type_id||typeId(val(c,'typeId'))}))).matches||[];
  }
  function showDuplicates(c,dupes){
    c.duplicates=dupes;c.allowDuplicate=false;
    const box=$(c.root,'.import-duplicates');box.replaceChildren();
    if(!dupes.length)return;
    const warning=el('div',null,'alert alert-warning py-2 mb-2');warning.append(el('strong','Possible duplicate — already in your collection'));
    for(const d of dupes){const row=el('div');const a=el('a',d.name+' · '+(d.mint||'Unknown mint')+' · Qty '+d.quantity);a.href=d.url;a.target='_blank';a.rel='noopener';row.append(a);warning.append(row);}
    const label=el('label',null,'d-block mt-2');const chk=document.createElement('input');chk.type='checkbox';chk.className='form-check-input me-2';chk.addEventListener('change',()=>{c.allowDuplicate=chk.checked;field(c,'approved').checked=false;refresh();});label.append(chk,document.createTextNode('Add a separate coin anyway (keep its own photos and price)'));warning.append(label);box.append(warning);
  }
  function chooseLocal(c,record){c.match={...record};c.issueRequired=false;set(c,'country',record.country);set(c,'denomination',record.denomination);set(c,'typeId',record.numista_type_id?'N#'+record.numista_type_id:'');renderMatch(c);}
  function renderMatch(c){
    const box=$(c.root,'.import-details');box.replaceChildren();
    const m=c.match;
    if(!m)return;
    const detail=el('div',null,'border rounded p-2');
    detail.append(el('strong',m.name),el('div',[m.country,m.material,m.numista_type_id?'N#'+m.numista_type_id:'',m.variant,m.mintage?'Mintage '+Number(m.mintage).toLocaleString():'',m.mint].filter(Boolean).join(' · '),'small text-muted'));
    box.append(detail);$(c.root,'.import-name').textContent=m.name+' · '+val(c,'year');field(c,'approved').checked=false;refresh();
  }
  function showResults(c,results,local){
    const box=$(c.root,'.import-results');box.replaceChildren();
    if(!results.length){box.append(el('p','No matching results. Correct the fields or enter a Numista number, then search again.','small text-muted'));return;}
    box.append(el('div',local?'Matches from your collection (no API call)':'Select the matching catalogue type','small fw-semibold mb-1'));
    for(const r of results){const btn=el('button',(r.name||r.title)+' · '+(r.country||r.issuer||'')+' · N#'+(r.numista_type_id||r.id||'—'),'btn btn-outline-secondary btn-sm text-start w-100 mb-1');btn.type='button';btn.addEventListener('click',async()=>{if(c.busy||saving||c.saved)return;field(c,'approved').checked=false; if(local){chooseLocal(c,r);message(c,'Local match selected. Review duplicate and prices.','success');}else await loadType(c,r);});box.append(btn);}
    if(local){const btn=el('button','Search Numista instead','btn btn-link btn-sm');btn.type='button';btn.addEventListener('click',()=>search(c,false,true));box.append(btn);}
  }
  async function search(c,automatic=false,forceRemote=false){
    if(c.removed||c.saved||!yearValid(val(c,'year'))||(!typeId(val(c,'typeId'))&&(!val(c,'country')||!val(c,'denomination')))) {message(c,'Enter the country, denomination and year (or Numista number and year).','warning');return;}
    if(c.busy&&!automatic)return;
    const version=c.version||0;c.busy=true;invalidate(c);message(c,'Checking your collection…');refresh();
    try{
      const local=await lookupLocal(c);if(version!==(c.version||0))return;
      showDuplicates(c,local);
      const requestedId=typeId(val(c,'typeId'));
      const matches=local.filter(r=>!requestedId||String(r.numista_type_id)===requestedId);
      if(matches.length&&!forceRemote){showResults(c,matches,true);message(c,'Existing record found — select it or search Numista.','warning');return;}
      if(automatic&&(automaticSearchStopped||automaticSearches>=10)){message(c,'Automatic catalogue searches paused to protect your quota. Use Find catalogue match when ready.','warning');return;}
      if(automatic)automaticSearches++;
      message(c,'Searching Numista (limited query)…');
      const data=await json(queryUrl('/api/numista/search',{q:requestedId?'N#'+requestedId:val(c,'denomination'),year:val(c,'year'),country:val(c,'country'),quick:'1'}));
      if(version!==(c.version||0))return;
      showResults(c,data.results||[],false);message(c,data.results?.length?'Choose a catalogue match.':'No quick matches. Try a Numista number or refine the text.','muted');
    }catch(e){message(c,e.message,'danger');}finally{c.busy=false;refresh();}
  }
  async function loadType(c,r){
    c.busy=true;c.match=null;const version=c.version||0;message(c,'Loading catalogue details and issues…');refresh();
    try{
      const data=await json('/api/numista/type/'+r.id);
      const issues=await json('/api/numista/type/'+r.id+'/issues');
      if(version!==(c.version||0))return;
      const m={name:data.title,country:data.issuer,denomination:data.denomination||val(c,'denomination'),material:data.composition||'',numista_type_id:data.id,numista_url:data.numista_url||'https://en.numista.com/'+data.id};
      for(const key of ['obverse_image','reverse_image','obverse_copyright','obverse_license','reverse_copyright','reverse_license'])m[key]=data[key]||'';
      const years=(Array.isArray(issues)?issues:[]).filter(i=>Number(i.gregorian_year)===Number(val(c,'year')));
      if(!years.length){message(c,'Catalogue has no issue for the entered year. Verify year/type before saving.','warning');return;}
      c.match=m;set(c,'country',m.country);set(c,'denomination',m.denomination);set(c,'typeId','N#'+m.numista_type_id);renderMatch(c);
      const detail=$(c.root,'.import-details');
      const issue=el('select',null,'form-select form-select-sm mt-2');issue.setAttribute('aria-label','Numista issue');
      issue.append(new Option('Choose issue / variant',''));
      for(const [i,item] of years.entries())issue.append(new Option([item.comment||'Regular issue',item.mint_letter?'Mark '+item.mint_letter:'No mark',item.mintage?Number(item.mintage).toLocaleString():''].filter(Boolean).join(' · '),String(i)));
      const mint=el('select',null,'form-select form-select-sm mt-2');mint.setAttribute('aria-label','Mint');mint.append(new Option('Mint unknown / not listed',''));
      for(const item of data.mints||[])if(item.local_mint_id)mint.append(new Option(item.local_mint_name||item.name,String(item.local_mint_id)));
      detail.append(issue,mint);
      c.issueRequired=true;
      function applyIssue(){const item=years[Number(issue.value)];if(issue.value===''){c.match.numista_issue_id='';c.issueRequired=true;}else{Object.assign(c.match,{numista_issue_id:item.id,variant:item.comment||'Regular issue',mintage:item.mintage??'',mint_mark:item.mint_letter||''});c.issueRequired=false;}field(c,'approved').checked=false;refresh();}
      issue.addEventListener('change',applyIssue);
      mint.addEventListener('change',()=>{c.match.mint_id=mint.value;c.match.mint=mint.value?mint.options[mint.selectedIndex].text:'';field(c,'approved').checked=false;refresh();});
      if(years.length===1){issue.value='0';applyIssue();}
      if(mint.options.length===2){mint.value=mint.options[1].value;mint.dispatchEvent(new Event('change'));}
      const dupes=await lookupLocal(c,m);if(version!==(c.version||0))return;showDuplicates(c,dupes);
      message(c,'Match selected. Review issue, mint, photos and prices.','success');
    }catch(e){c.match=null;message(c,e.message,'danger');}finally{c.busy=false;refresh();}
  }
  async function processQueue(){
    if(processing)return;processing=true;
    while(queue.length){const c=queue.shift();if(c.removed)continue;
      progress.textContent='Reading '+c.file.name+'…';message(c,'Extracting photos and text…');c.busy=true;
      try{
        const img=await loadImage(c.file);
        const ratio=img.width/img.height;
        if(ratio>=.42&&ratio<=.53){
          assignPhoto(c,'obverse',await photoBlob(img,.53,.135,.415,.19));
          assignPhoto(c,'reverse',await photoBlob(img,.06,.135,.415,.19));
        }else{message(c,'Different screenshot layout. Add both photos manually using the replacement fields.','warning');}
        try{
          const w=await getWorker();const result=await w.recognize(textCrop(img));const parsed=parseText(result.data.text);
          for(const [key,value] of Object.entries(parsed))if(!val(c,key))set(c,key,value);
          if(parsed.country&&parsed.denomination&&parsed.year){$(c.root,'.import-name').textContent=parsed.country+' '+parsed.denomination+' · '+parsed.year;await search(c,true);}else{message(c,'Text was unclear. Enter country, denomination and year manually.','warning');}
        }catch(e){message(c,'OCR unavailable. Enter the coin details manually; extracted photos remain attached.','warning');}
      }catch(e){message(c,e.message,'danger');}finally{c.busy=false;refresh();}
    }
    processing=false;progress.textContent='Review extracted coins below.';
    if(worker){const old=worker;worker=null;try{await old.terminate();}catch{}}
  }
  function buildForm(c){
    const fd=new FormData(),m=c.match;
    const values={screenshot_import:'1',name:m.name,country:m.country,denomination:m.denomination,material:m.material||'',year:val(c,'year'),condition:val(c,'condition'),estimated_value:val(c,'estimated'),purchase_price:val(c,'paid'),quantity:'1',date_acquired:val(c,'acquired'),notes:'',mint_id:m.mint_id||'',mint_mark:m.mint_mark||'',numista_type_id:m.numista_type_id||'',numista_issue_id:m.numista_issue_id||'',variant:m.variant||'',mintage:m.mintage??'',numista_url:m.numista_url||'',guided_obverse:'1',guided_reverse:'1'};
    for(const key of ['obverse_image','reverse_image','obverse_copyright','obverse_license','reverse_copyright','reverse_license'])values[key]=m[key]||'';
    for(const [k,v]of Object.entries(values))fd.set(k,String(v));fd.set('personal_obverse_image',c.blobs.obverse,'obverse.jpg');fd.set('personal_reverse_image',c.blobs.reverse,'reverse.jpg');return fd;
  }
  async function saveBatch(items){
    if(saving)return;saving=true;refresh();
    try{
      for(const c of items){
        if(!ready(c)||c.issueRequired)continue;
        c.busy=true;const controls=Array.from(c.root.querySelectorAll('input,button,select'));controls.forEach(n=>n.disabled=true);message(c,'Checking duplicates before saving…');refresh();
        let posted=false;
        try{
          const dupes=await lookupLocal(c,c.match);
          const seen=new Set(c.duplicates.map(d=>d.id));
          if(dupes.length&&(!c.allowDuplicate||dupes.some(d=>!seen.has(d.id)))){showDuplicates(c,dupes);field(c,'approved').checked=false;message(c,'New duplicate warning — review before saving.','warning');continue;}
          message(c,'Saving…');posted=true;
          const res=await fetch('/add',{method:'POST',body:buildForm(c),credentials:'same-origin',redirect:'follow'});
          const path=new URL(res.url).pathname;
          if(!res.ok||!res.redirected||!/^\/coin\/\d+\/?$/.test(path))throw Error('Could not verify saved coin. Check collection before retrying.');
          c.saved=true;c.root.dataset.saved='true';const box=$(c.root,'.import-status');box.replaceChildren(el('span','Saved successfully. ','text-success'));const link=el('a','View coin');link.href=path;box.append(link);c.root.querySelectorAll('input,button,select').forEach(n=>n.disabled=true);
        }catch(e){if(posted)c.uncertain=true;message(c,posted?'Save status uncertain. Check your collection before trying again.':e.message,'danger');}finally{c.busy=false;if(!c.saved)controls.forEach(n=>n.disabled=false);refresh();}
      }
    }finally{saving=false;refresh();}
  }
  if(!hasDOM){if(typeof module!=='undefined')module.exports={parseText,moneyValid,yearValid,typeId};return;}
  document.getElementById('screenshots').addEventListener('change',e=>{
    for(const file of e.target.files){if(!file.type.startsWith('image/'))continue;queue.push(makeCard(file));}e.target.value='';processQueue();
  });
  document.getElementById('import-apply-date').addEventListener('click',()=>{
    if(saving)return;
    const date=document.getElementById('import-batch-date').value;
    for(const c of cards){
      if(c.saved||c.removed||c.uncertain)continue;
      if(val(c,'acquired')!==date){set(c,'acquired',date);field(c,'approved').checked=false;}
    }
    refresh();
  });
  saveReady.addEventListener('click',()=>saveBatch(cards.filter(ready)));
  window.addEventListener('beforeunload',e=>{if(cards.some(c=>!c.saved&&!c.removed)){e.preventDefault();e.returnValue='';}});
  // Pure helpers can also be validated without the browser.
  if(typeof module!=='undefined')module.exports={parseText,moneyValid,yearValid,typeId};
})();
