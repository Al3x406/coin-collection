/* Screenshot importer. No screenshot bytes or OCR text are sent to an AI service. */
(() => {
  'use strict';
  const $ = (root, sel) => root.querySelector(sel);
  const cards = [];
  const queue = [];
  let processing = false, saving = false, worker = null, ocrFailed = false;
  let automaticSearchStopped = false, automaticSearches = 0;
  let draftDBPromise, draftTimer, draftsAvailable=true, restored=false;
  const fieldNames=['country','denomination','year','condition','typeId','estimated','paid','acquired'];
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
  const words=s=>norm(s).split(' ').filter(Boolean).map(w=>w.replace(/s$/,''));
  function confidentMatch(results,country,denomination,requestedId,year){
    const want=words(denomination);
    const exact=results.filter(r=>{
      if(requestedId)return String(r.numista_type_id||r.id)===String(requestedId);
      if(!country||!want.length||norm(r.country||r.issuer)!==norm(country))return false;
      const name=words(r.denomination||r.name||r.title);
      if(name.length<want.length||!want.every((w,i)=>name[i]===w))return false;
      if(r.min_year!=null&&Number(year)<Number(r.min_year))return false;
      if(r.max_year!=null&&Number(year)>Number(r.max_year))return false;
      return true;
    });
    return exact.length===1?exact[0]:null;
  }
  function setExpanded(c,on,closeOthers=false){
    if(on&&closeOthers)for(const other of cards)if(other!==c)setExpanded(other,false);
    c.root.dataset.expanded=String(on);
    $(c.root,'.import-header').setAttribute('aria-expanded',String(on));
  }
  function nextReview(){
    const next=cards.find(x=>!x.removed&&!x.saved&&!x.uncertain&&!x.busy&&!ready(x))||cards.find(x=>!x.removed&&!x.saved&&!x.uncertain);
    if(next)setExpanded(next,true,true);
  }
  function updateHeader(c){
    const m=c.match;
    const title=[m?.country||val(c,'country'),m?.denomination||val(c,'denomination'),val(c,'year')].filter(Boolean).join(' · ');
    $(c.root,'.import-name').textContent=title||'Reading coin…';
    const details=[m?.material,val(c,'condition'),moneyValid(val(c,'estimated'))?'$'+Number(val(c,'estimated')).toFixed(2):''].filter(Boolean);
    $(c.root,'.import-meta').textContent=details.join(' · ')||c.file.name;
    const status=$(c.root,'.import-state');
    let label='Review',colour='secondary';
    if(c.saved){label='Saved';colour='success';}
    else if(c.uncertain){label='Check save';colour='danger';}
    else if(c.busy){label=c.inflight?'Saving':'Reading';colour='secondary';}
    else if(c.duplicates.length&&!c.allowDuplicate){label='Duplicate';colour='warning';}
    else if(!m||c.issueRequired){label='Needs match';colour='warning';}
    else if(ready(c)){label='Ready';colour='success';}
    else if(!moneyValid(val(c,'estimated'))||!moneyValid(val(c,'paid'))){label='Add prices';colour='secondary';}
    else{label='Confirm';colour='primary';}
    status.textContent=label;status.className='badge import-state text-bg-'+colour;
    $(c.root,'.import-summary-match').textContent=m?[m.numista_type_id?'N#'+m.numista_type_id:'Local record',m.variant,m.mint||'Mint not selected',m.mintage?Number(m.mintage).toLocaleString()+' minted':''].filter(Boolean).join(' · '):'';
  }
  function ready(c){
    return !c.removed && !c.saved && !c.busy && !c.uncertain && !c.issueRequired && c.match &&
      c.blobs.obverse && c.blobs.reverse &&
      field(c,'approved').checked && yearValid(val(c,'year')) && moneyValid(val(c,'estimated')) && moneyValid(val(c,'paid')) &&
      (!c.duplicates.length || c.allowDuplicate);
  }
  function refresh(){
    const active=cards.filter(c=>!c.removed);
    const n=active.filter(ready).length, done=active.filter(c=>c.saved).length;
    count.textContent=active.length?done+' saved · '+n+' ready · '+(active.length-done-n)+' to review':'No screenshots selected';
    saveReady.disabled=saving||!n;
    saveReady.textContent=n?'Save '+n+' ready '+(n===1?'coin':'coins'):'Save ready coins';
    for(const c of active){$(c.root,'[data-action="save"]').disabled=saving||!ready(c);updateHeader(c);}
    scheduleDraft();
  }
  function invalidate(c){
    c.match=null;c.issueRequired=false;c.catalogYears=[];c.catalogMints=[];c.results=[];c.duplicates=[];c.allowDuplicate=false;field(c,'approved').checked=false;
    $(c.root,'.import-results').replaceChildren();$(c.root,'.import-details').replaceChildren();$(c.root,'.import-reference').replaceChildren();$(c.root,'.import-duplicates').replaceChildren();
    message(c,'Review the details and find a catalogue match.');refresh();
  }
  function makeCard(file,expand=true){
    const root=document.getElementById('import-card').content.firstElementChild.cloneNode(true);
    const c={root,file,blobs:{},urls:{},duplicates:[],match:null,busy:true,allowDuplicate:false};
    const uid='import-'+cards.length+'-';
    root.querySelectorAll('[data-field]').forEach(input=>{input.id=uid+input.dataset.field;const label=input.parentElement.querySelector('label');if(label)label.htmlFor=input.id;});
    $(root,'.import-file').textContent=file.name;
    set(c,'acquired',document.getElementById('import-batch-date').value);
    const batchPrice=document.getElementById('import-batch-price').value;
    if(moneyValid(batchPrice))set(c,'paid',batchPrice);
    $(root,'.import-header').addEventListener('click',()=>setExpanded(c,root.dataset.expanded!=='true',true));
    $(root,'.import-edit').addEventListener('toggle',()=>{if($(root,'.import-edit').open)renderReferences(c);});
    setExpanded(c,expand);
    for(const name of ['country','denomination','year','typeId']){
      field(c,name).addEventListener('input',()=>{c.version=(c.version||0)+1;invalidate(c);});
    }
    for(const name of ['condition','estimated','paid','acquired','approved'])field(c,name).addEventListener('input',()=>{if(name!=='approved')field(c,'approved').checked=false;refresh();});
    root.querySelectorAll('[data-action]').forEach(btn=>btn.addEventListener('click',async()=>{
      if(c.saved||c.busy||saving)return;
      switch(btn.dataset.action){
        case 'remove': c.removed=true;Object.values(c.urls).forEach(URL.revokeObjectURL);root.remove();refresh();nextReview();break;
        case 'swap': {const a=c.blobs.obverse,b=c.blobs.reverse;assignPhoto(c,'obverse',b);assignPhoto(c,'reverse',a);break;}
        case 'search': await search(c,false);break;
        case 'search-remote': await search(c,false,true);break;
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
    else{$(c.root,'[data-side="'+side+'"]').removeAttribute('src');delete c.urls[side];}
    const thumb=$(c.root,'[data-thumb]');if(c.urls.obverse||c.urls.reverse)thumb.src=c.urls.obverse||c.urls.reverse;else thumb.removeAttribute('src');
    field(c,'approved').checked=false;refresh();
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
  function chooseLocal(c,record){c.match={...record};c.issueRequired=false;c.catalogYears=[];c.catalogMints=[];set(c,'country',record.country);set(c,'denomination',record.denomination);set(c,'typeId',record.numista_type_id?'N#'+record.numista_type_id:'');renderMatch(c);}
  function renderMatch(c){
    const box=$(c.root,'.import-details');box.replaceChildren();
    const m=c.match;
    if(!m)return;
    const detail=el('div',null,'border rounded p-2');
    detail.append(el('strong',m.name),el('div',[m.country,m.material,m.numista_type_id?'N#'+m.numista_type_id:'',m.variant,m.mintage?'Mintage '+Number(m.mintage).toLocaleString():'',m.mint].filter(Boolean).join(' · '),'small text-muted'));
    box.append(detail);$(c.root,'.import-results').replaceChildren();field(c,'approved').checked=false;
    if($(c.root,'.import-edit').open)renderReferences(c);refresh();
  }
  function renderReferences(c){
    const box=$(c.root,'.import-reference');box.replaceChildren();
    const m=c.match;if(!m)return;
    for(const [side,key] of [['Obverse','obverse_image'],['Reverse','reverse_image']]){
      if(!/^https:\/\//i.test(m[key]||''))continue;
      const item=el('div',null,'small text-muted');item.append(el('div',side+' reference'));const img=el('img');img.src=m[key];img.alt=side+' reference image';img.loading='lazy';item.append(img);
      const credit=m[side.toLowerCase()+'_copyright'];if(credit)item.append(el('div',credit,'small'));box.append(item);
    }
    if(/^https:\/\//i.test(m.numista_url||'')){const a=el('a','View on Numista','small d-block');a.href=m.numista_url;a.target='_blank';a.rel='noopener';box.append(a);}
  }
  function showResults(c,results,local){
    c.results=results;c.resultsLocal=local;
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
      if(matches.length&&!forceRemote){
        showResults(c,matches,true);const unique=confidentMatch(matches,val(c,'country'),val(c,'denomination'),requestedId,val(c,'year'));
        if(unique&&unique.numista_type_id){chooseLocal(c,unique);message(c,'Matched from your collection. Review the duplicate warning.','warning');}
        else{$(c.root,'.import-edit').open=true;message(c,'Choose the existing record or search Numista.','warning');}
        return;
      }
      if(automatic&&(automaticSearchStopped||automaticSearches>=10)){$(c.root,'.import-edit').open=true;message(c,'Automatic searches paused to protect your quota. Find a match in Edit coin details.','warning');return;}
      if(automatic)automaticSearches++;
      message(c,'Searching Numista (limited query)…');
      const data=await json(queryUrl('/api/numista/search',{q:requestedId?'N#'+requestedId:val(c,'denomination'),year:val(c,'year'),country:val(c,'country'),quick:'1'}));
      if(version!==(c.version||0))return;
      const results=data.results||[];
      showResults(c,results,false);
      const unique=confidentMatch(results,val(c,'country'),val(c,'denomination'),requestedId,val(c,'year'));
      if(unique){await loadType(c,unique);}
      else{$(c.root,'.import-edit').open=true;message(c,results.length?'Choose a catalogue match.':'No quick matches. Try a Numista number or refine the text.','muted');}
    }catch(e){$(c.root,'.import-edit').open=true;message(c,e.message,'danger');}finally{c.busy=false;refresh();}
  }
  function renderCatalogueControls(c,auto=false){
    const years=c.catalogYears||[],mints=c.catalogMints||[];
    if(!years.length||!c.match)return;
    const detail=$(c.root,'.import-details'),issue=el('select',null,'form-select form-select-sm mt-2');
    issue.setAttribute('aria-label','Numista issue');issue.append(new Option('Choose issue / variant',''));
    for(const item of years)issue.append(new Option([item.comment||'Regular issue',item.mint_letter?'Mark '+item.mint_letter:'No mark',item.mintage?Number(item.mintage).toLocaleString():''].filter(Boolean).join(' · '),String(item.id)));
    const mint=el('select',null,'form-select form-select-sm mt-2');mint.setAttribute('aria-label','Mint');mint.append(new Option('Mint unknown / not listed',''));
    for(const item of mints)if(item.local_mint_id)mint.append(new Option(item.local_mint_name||item.name,String(item.local_mint_id)));
    detail.append(issue,mint);
    function applyIssue(){
      const item=years.find(i=>String(i.id)===issue.value);
      if(!item){c.match.numista_issue_id='';c.issueRequired=true;}
      else{Object.assign(c.match,{numista_issue_id:item.id,variant:item.comment||'Regular issue',mintage:item.mintage??'',mint_mark:item.mint_letter||''});c.issueRequired=false;}
      field(c,'approved').checked=false;refresh();
    }
    function applyMint(){c.match.mint_id=mint.value;c.match.mint=mint.value?mint.options[mint.selectedIndex].text:'';field(c,'approved').checked=false;refresh();}
    issue.addEventListener('change',applyIssue);mint.addEventListener('change',applyMint);
    issue.value=String(c.match.numista_issue_id||'');mint.value=String(c.match.mint_id||'');
    if(auto&&years.length===1){issue.value=String(years[0].id);applyIssue();}
    if(auto&&mint.options.length===2){mint.value=mint.options[1].value;applyMint();}
    c.issueRequired=!issue.value;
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
      if(!years.length){$(c.root,'.import-edit').open=true;message(c,'Catalogue has no issue for the entered year. Verify year/type before saving.','warning');return;}
      c.match=m;set(c,'country',m.country);set(c,'denomination',m.denomination);set(c,'typeId','N#'+m.numista_type_id);renderMatch(c);
      c.catalogYears=years;c.catalogMints=data.mints||[];c.issueRequired=true;
      renderCatalogueControls(c,true);
      if(c.issueRequired||c.catalogMints.filter(x=>x.local_mint_id).length>1)$(c.root,'.import-edit').open=true;
      else $(c.root,'.import-edit').open=false;
      const dupes=await lookupLocal(c,m);if(version!==(c.version||0))return;showDuplicates(c,dupes);
      message(c,c.issueRequired?'Choose an issue before saving.':'Catalogue matched.','success');
    }catch(e){c.match=null;$(c.root,'.import-edit').open=true;message(c,e.message,'danger');}finally{c.busy=false;refresh();}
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
          if(parsed.country&&parsed.denomination&&parsed.year){$(c.root,'.import-name').textContent=parsed.country+' '+parsed.denomination+' · '+parsed.year;await search(c,true);}else{$(c.root,'.import-edit').open=true;message(c,'Text was unclear. Enter country, denomination and year manually.','warning');}
        }catch(e){$(c.root,'.import-edit').open=true;message(c,'OCR unavailable. Enter the coin details manually; extracted photos remain attached.','warning');}
      }catch(e){$(c.root,'.import-edit').open=true;message(c,e.message,'danger');}finally{c.busy=false;c.finished=true;refresh();}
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
          message(c,'Saving…');c.inflight=true;await persistDraft();posted=true;
          const res=await fetch('/add',{method:'POST',body:buildForm(c),credentials:'same-origin',redirect:'follow'});
          const path=new URL(res.url).pathname;
          if(!res.ok||!res.redirected||!/^\/coin\/\d+\/?$/.test(path))throw Error('Could not verify saved coin. Check collection before retrying.');
          c.saved=true;c.inflight=false;c.root.dataset.saved='true';const box=$(c.root,'.import-status');box.replaceChildren(el('span','Saved successfully. ','text-success'));const link=el('a','View coin');link.href=path;box.append(link);c.root.querySelectorAll('input,button:not(.import-header),select').forEach(n=>n.disabled=true);$(c.root,'.import-header').disabled=false;setExpanded(c,false);await persistDraft();
        }catch(e){if(posted)c.uncertain=true;c.inflight=false;message(c,posted?'Save status uncertain. Check your collection before trying again.':e.message,'danger');}finally{c.busy=false;if(!c.saved)controls.forEach(n=>n.disabled=false);refresh();}
      }
    }finally{saving=false;refresh();nextReview();}
  }
  function dbDraft(){
    if(!draftDBPromise)draftDBPromise=new Promise((resolve,reject)=>{
      if(!window.indexedDB){reject(Error('Local draft storage unavailable'));return;}
      const timeout=setTimeout(()=>reject(Error('Draft storage timed out')),4000);
      const request=indexedDB.open('coin-screenshot-import',1);
      request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains('drafts'))request.result.createObjectStore('drafts');};
      request.onsuccess=()=>{clearTimeout(timeout);resolve(request.result);};request.onerror=()=>{clearTimeout(timeout);reject(request.error);};request.onblocked=()=>{clearTimeout(timeout);reject(Error('Draft storage blocked'));};
    });
    return draftDBPromise;
  }
  function draftStatus(text){const el=document.getElementById('import-draft');if(el)el.textContent=text;}
  function snapshot(){
    return {
      date:document.getElementById('import-batch-date').value,
      price:document.getElementById('import-batch-price').value,
      records:cards.filter(c=>!c.removed&&!c.saved).map(c=>({
        name:c.file.name, file:!c.finished&&c.file.size?c.file:null, blobs:c.blobs, fields:Object.fromEntries(fieldNames.map(n=>[n,val(c,n)])),
        match:c.match, issueRequired:c.issueRequired, years:c.catalogYears||[],mints:c.catalogMints||[],
        results:c.results||[],resultsLocal:c.resultsLocal||false,duplicates:c.duplicates||[],uncertain:!!(c.uncertain||c.inflight),finished:!!c.finished
      }))
    };
  }
  async function persistDraft(){
    if(!hasDOM||!restored||!draftsAvailable)return;
    clearTimeout(draftTimer);
    try{
      const db=await dbDraft();const data=snapshot();
      await new Promise((resolve,reject)=>{const tx=db.transaction('drafts','readwrite');const store=tx.objectStore('drafts');
        if(data.records.length)store.put(data,'current');else store.delete('current');
        tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
      });
      draftStatus(data.records.length?'Unsaved drafts stored on this device.':'');
    }catch(e){draftsAvailable=false;draftStatus('Draft storage unavailable. Keep this page open until you save.');}
  }
  function scheduleDraft(){
    if(!hasDOM||!restored||!draftsAvailable)return;
    clearTimeout(draftTimer);draftTimer=setTimeout(persistDraft,250);
  }
  async function restoreDrafts(){
    try{
      const db=await dbDraft();
      const data=await new Promise((resolve,reject)=>{const req=db.transaction('drafts','readonly').objectStore('drafts').get('current');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
      if(data?.records?.length){
        document.getElementById('import-batch-date').value=data.date||'';
        document.getElementById('import-batch-price').value=data.price||'';
        for(const [i,r] of data.records.entries()){
          const file=r.file||{name:r.name,size:0};const c=makeCard(file,i===0);
          for(const n of fieldNames)set(c,n,r.fields?.[n]||'');
          for(const side of ['obverse','reverse'])if(r.blobs?.[side])assignPhoto(c,side,r.blobs[side]);
          c.match=r.match||null;c.issueRequired=!!r.issueRequired;c.catalogYears=r.years||[];c.catalogMints=r.mints||[];
          c.uncertain=!!r.uncertain;c.finished=!!r.finished;c.busy=false;
          if(c.match){renderMatch(c);renderCatalogueControls(c,false);}
          else if(r.results?.length)showResults(c,r.results,r.resultsLocal);
          showDuplicates(c,r.duplicates||[]);
          if(c.uncertain)message(c,'Previous save may have completed. Check the collection before importing again.','danger');
          else if(!c.match||c.issueRequired){$(c.root,'.import-edit').open=true;message(c,'Draft restored. Review catalogue details before saving.','muted');}
          else message(c,'Draft restored. Confirm before saving.','muted');
          if(!c.uncertain&&!c.finished&&r.file&&(!c.blobs.obverse||!val(c,'year'))){c.busy=true;queue.push(c);}
        }
        draftStatus('Recovered '+data.records.length+' unsaved '+(data.records.length===1?'coin':'coins')+' from this device.');
      }
    }catch(e){draftsAvailable=false;draftStatus('Draft storage unavailable. Keep this page open until you save.');}
    finally{restored=true;document.getElementById('screenshots').disabled=false;refresh();if(queue.length)processQueue();}
  }
  if(!hasDOM){if(typeof module!=='undefined')module.exports={parseText,moneyValid,yearValid,typeId,confidentMatch};return;}
  document.getElementById('screenshots').addEventListener('change',e=>{
    for(const file of e.target.files){if(!file.type.startsWith('image/'))continue;queue.push(makeCard(file,!cards.some(c=>!c.removed&&!c.saved)));}e.target.value='';processQueue();
  });
  document.getElementById('import-apply-date').addEventListener('click',()=>{
    if(saving)return;
    const date=document.getElementById('import-batch-date').value;
    const price=document.getElementById('import-batch-price').value;
    for(const c of cards){
      if(c.saved||c.removed||c.uncertain)continue;
      if(date&&val(c,'acquired')!==date){set(c,'acquired',date);field(c,'approved').checked=false;}
      if(moneyValid(price)&&val(c,'paid')!==price){set(c,'paid',price);field(c,'approved').checked=false;}
    }
    refresh();
  });
  saveReady.addEventListener('click',()=>saveBatch(cards.filter(ready)));
  for(const id of ['import-batch-date','import-batch-price'])document.getElementById(id).addEventListener('input',scheduleDraft);
  window.addEventListener('pagehide',()=>{persistDraft();});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')persistDraft();});
  window.addEventListener('beforeunload',e=>{if(saving||(!draftsAvailable&&cards.some(c=>!c.saved&&!c.removed))){e.preventDefault();e.returnValue='';}});
  restoreDrafts();
  // Pure helpers can also be validated without the browser.
  if(typeof module!=='undefined')module.exports={parseText,moneyValid,yearValid,typeId,confidentMatch};
})();
