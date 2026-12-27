import { auth, db } from './firebase.js';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, runTransaction, writeBatch
} from 'firebase/firestore';

const $=id=>document.getElementById(id);
const entriesRef=collection(db,'entries');
let entries=[];
let lastSync='';
let report={items:[],mo:[]};
let currentUser=null;
let stopEntriesWatch=null;
let editingId='';

const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*6e4).toISOString().slice(0,10)};
$('date').value=today();
$('month').value=today().slice(0,7);

const money=n=>'₹'+Math.round(n).toLocaleString('en-IN');
const num=n=>(Math.round(n*1000)/1000+0).toLocaleString('en-IN');
const key=e=>e.mat.toLowerCase()+'|'+e.unit;
const names={in:'Purchase',out:'Used',open:'Old Stock'};
const genId=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const all=()=>[...entries].sort((a,b)=>a.date.localeCompare(b.date)||a.type.localeCompare(b.type)||(a.at||0)-(b.at||0));

function replaceEntries(list){
  entries=(list||[]).filter(e=>e&&e.date&&e.mat).map(e=>({
    id:String(e.id||genId()),
    date:String(e.date).slice(0,10),
    type:e.type==='in'||e.type==='open'?e.type:'out',
    mat:String(e.mat),
    unit:String(e.unit||''),
    qty:Number(e.qty)||0,
    rate:e.type==='out'?0:(Number(e.rate)||0),
    who:String(e.who||''),
    at:Number(e.at)||0
  }));
  render();
}

function legacyEntries(){
  const serialized=localStorage.getItem('factory-stock');
  if(!serialized)return [];
  let raw;
  try{raw=JSON.parse(serialized)}catch(e){throw new Error('Old browser entries could not be read; keep this browser data and check it before clearing storage.')}
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Old browser entries have an unexpected format.');
  return Object.entries(raw).flatMap(([path,value])=>{
    const match=path.match(/^months\/\d{4}-\d{2}\/entries\/(.+)$/);
    if(!match||!value||typeof value!=='object'||!value.date||!value.mat)return [];
    return [{...value,id:match[1]}];
  });
}

function parseEntriesCsv(text){
  const rows=[];let row=[],field='',quoted=false;
  const source=String(text||'').replace(/^\uFEFF/,'');
  for(let i=0;i<source.length;i++){
    const ch=source[i];
    if(quoted){
      if(ch==='"'&&source[i+1]==='"'){field+='"';i++;}
      else if(ch==='"')quoted=false;
      else field+=ch;
    }else if(ch==='"')quoted=true;
    else if(ch===','){row.push(field);field='';}
    else if(ch==='\n'||ch==='\r'){
      if(ch==='\r'&&source[i+1]==='\n')i++;
      row.push(field);rows.push(row);row=[];field='';
    }else field+=ch;
  }
  row.push(field);if(row.length>1||row[0]!=='')rows.push(row);
  const headers=['id','date','type','mat','unit','qty','rate','total','who','at'];
  if(!rows.length||headers.some((name,index)=>String(rows[0][index]||'').trim().toLowerCase()!==name)){
    throw new Error('CSV headers must match the existing Entries sheet columns: id, date, type, mat, unit, qty, rate, total, who, at.');
  }
  const dateValue=value=>{
    const raw=String(value||'').trim();
    if(/^\d{4}-\d{2}-\d{2}$/.test(raw))return raw;
    const local=/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(raw);
    if(local){
      const day=Number(local[1]),month=Number(local[2]),year=Number(local[3]);
      const parsed=new Date(Date.UTC(year,month-1,day));
      if(parsed.getUTCFullYear()===year&&parsed.getUTCMonth()===month-1&&parsed.getUTCDate()===day)return parsed.toISOString().slice(0,10);
    }
    const parsed=new Date(raw);
    return Number.isNaN(parsed.getTime())?'':parsed.toISOString().slice(0,10);
  };
  return rows.slice(1).filter(line=>line.some(value=>String(value||'').trim())).map(line=>({
    id:String(line[0]||''),date:dateValue(line[1]),type:String(line[2]||''),
    mat:String(line[3]||''),unit:String(line[4]||''),qty:Number(line[5]),rate:Number(line[6]),
    who:String(line[8]||''),at:Number(line[9])||Date.now()
  }));
}

function say(t,isErr){
  $('msg').textContent=t||'';
  $('msg').className=isErr?'err':'';
}
function setBadge(mode,text){
  const b=$('sheetBadge');
  b.className='badge'+(mode?' '+mode:'');
  b.textContent=text;
}
function updateSheetUI(){
  $('sheetBadge').hidden=!currentUser;
  $('syncTop').hidden=!currentUser;
  try{$('importLegacy').hidden=!legacyEntries().length}
  catch(error){$('importLegacy').hidden=true;say(error.message,true)}
  $('sheetMeta').textContent=lastSync?'Last refreshed: '+lastSync+' ('+all().length+' entries loaded).':all().length+' shared entries loaded.';
}

function appUser(user){
  const email=user.email||'';
  return {username:email,name:user.displayName||email.split('@')[0]||'Admin',role:'admin'};
}

async function requireAdmin(user){
  const access=await getDoc(doc(db,'admins',user.uid));
  if(!access.exists()||access.data().active!==true){
    throw new Error('This account is not authorized. Add its Firebase user ID to the admins collection.');
  }
}

function checkedEntry(value,idOverride){
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Entry must be an object.');
  const id=String(idOverride||value.id||'');
  const date=String(value.date||'');
  const type=String(value.type||'');
  const mat=String(value.mat||'').trim();
  const unit=String(value.unit||'').trim();
  const who=String(value.who||'').trim();
  const qty=Number(value.qty);
  const rate=type==='out'?0:Number(value.rate);
  const parsed=new Date(`${date}T00:00:00Z`);
  if(!id||id.length>100||/[\u0000-\u001f]/.test(id))throw new Error('Entry ID is invalid.');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(parsed.getTime())||parsed.toISOString().slice(0,10)!==date)throw new Error('Date must be a valid YYYY-MM-DD date.');
  if(!['in','out','open'].includes(type))throw new Error('Entry type is invalid.');
  if(!mat||mat.length>60||/[\u0000-\u001f]/.test(mat))throw new Error('Item name is invalid.');
  if(!unit||unit.length>15||/[\u0000-\u001f]/.test(unit))throw new Error('Unit is invalid.');
  if(!Number.isFinite(qty)||qty<=0||qty>1_000_000_000)throw new Error('Quantity must be positive.');
  if(!Number.isFinite(rate)||rate<0||rate>1_000_000_000||(type!=='out'&&rate<=0))throw new Error('Price per unit must be positive for Purchase and Old Stock.');
  if(who.length>40||/[\u0000-\u001f]/.test(who))throw new Error('Name is invalid.');
  const at=Number(value.at)||Date.now();
  if(!Number.isSafeInteger(at)||at<0)throw new Error('Entry timestamp is invalid.');
  return {id,date,type,mat,unit,qty,rate,who,at};
}

function checkedStockChange(existing,proposed,excludedId=''){
  if(proposed.type!=='out')return;
  const same=existing.filter(entry=>entry.id!==excludedId&&entry.mat.toLowerCase()===proposed.mat.toLowerCase()&&entry.unit===proposed.unit);
  const balance=list=>list.reduce((sum,entry)=>sum+(entry.type==='out'?-entry.qty:entry.qty),0);
  const available=Math.min(balance(same),balance(same.filter(entry=>entry.date<=proposed.date)));
  if(proposed.qty>available+1e-9)throw new Error(`Not enough stock. Available on this date: ${Math.max(available,0)} ${proposed.unit}.`);
}

async function listEntries(){
  const snapshot=await getDocs(entriesRef);
  return snapshot.docs.map(item=>({...item.data(),id:item.id}));
}

async function saveEntry(entry,excludedId=''){
  // The web SDK transaction API reads document references, not collection
  // references. Load the collection query separately, then transactionally
  // verify the target entry document before writing it.
  const existing=await listEntries();
  if(!excludedId&&existing.some(item=>item.id===entry.id))throw new Error('Entry ID already exists.');
  checkedStockChange(existing,entry,excludedId);
  const entryRef=doc(db,'entries',entry.id);
  await runTransaction(db,async transaction=>{
    const snapshot=await transaction.get(entryRef);
    if(!excludedId&&snapshot.exists())throw new Error('Entry ID already exists.');
    transaction.set(entryRef,entry);
  });
  return listEntries();
}

async function importEntries(values){
  const incoming=values.map(value=>checkedEntry(value));
  const current=await listEntries();
  const known=new Set(current.map(item=>item.id));
  const accepted=[];
  let skipped=0;
  for(const entry of incoming){
    if(known.has(entry.id)){skipped++;continue;}
    checkedStockChange(current,entry);
    accepted.push(entry);
    current.push(entry);
    known.add(entry.id);
  }
  for(let offset=0;offset<accepted.length;offset+=400){
    const batch=writeBatch(db);
    for(const entry of accepted.slice(offset,offset+400))batch.set(doc(db,'entries',entry.id),entry);
    await batch.commit();
  }
  const added=accepted.length;
  return {added,skipped,entries:await listEntries()};
}

async function apiRequest(path,options={}){
  const method=String(options.method||'GET').toUpperCase();
  if(path==='/api/entries'&&method==='GET')return {ok:true,entries:await listEntries()};
  if(path==='/api/entries'&&method==='POST'){
    const entry=checkedEntry(JSON.parse(options.body||'{}'));
    return {ok:true,entries:await saveEntry(entry)};
  }
  if(path==='/api/entries/import'&&method==='POST'){
    const body=JSON.parse(options.body||'{}');
    if(!Array.isArray(body.entries)||body.entries.length>1000)throw new Error('Import must contain no more than 1000 entries.');
    const result=await importEntries(body.entries);
    return {ok:true,...result};
  }
  const match=/^\/api\/entries\/([^/]+)$/.exec(path);
  if(match){
    const id=decodeURIComponent(match[1]);
    if(method==='PUT'){
      const entry=checkedEntry(JSON.parse(options.body||'{}'),id);
      return {ok:true,entries:await saveEntry(entry,id)};
    }
    if(method==='DELETE'){
      await deleteDoc(doc(db,'entries',id));
      return {ok:true,entries:await listEntries()};
    }
  }
  throw new Error('Unsupported Firebase operation.');
}

async function syncFromSheet(silent){
  setBadge('syncing','Syncing…');
  if(!silent)say('Refreshing shared data…');
  try{
    const res=await apiRequest('/api/entries');
    replaceEntries(res.entries||[]);
    lastSync=new Date().toLocaleTimeString('en-IN');
    updateSheetUI();
    setBadge('ok','Live Data');
    if(!silent)say('Loaded '+all().length+' shared entries.');
    else say('');
  }catch(err){
    setBadge('err','Sync Error');
    say('Could not load shared data: '+err.message,true);
  }
}

function watchEntries(){
  if(stopEntriesWatch)stopEntriesWatch();
  setBadge('syncing','Connecting…');
  stopEntriesWatch=onSnapshot(entriesRef,snapshot=>{
    replaceEntries(snapshot.docs.map(item=>({...item.data(),id:item.id})));
    lastSync=new Date().toLocaleTimeString('en-IN');
    updateSheetUI();
    setBadge('ok','Live Data');
  },error=>{
    setBadge('err','Sync Error');
    say('Could not load live data: '+error.message,true);
  });
}

function row(body,cells){
  const tr=$(body).insertRow();
  cells.forEach(c=>{const td=tr.insertCell();c instanceof Node?td.append(c):td.textContent=c});
  return tr;
}
function delBtn(e){
  const b=document.createElement('button');
  b.textContent='Delete';
  b.onclick=async()=>{
    if(b.textContent==='Delete'){b.textContent='Confirm?';return}
    b.disabled=true;
    try{
      const res=await apiRequest('/api/entries/'+encodeURIComponent(e.id),{method:'DELETE'});
      replaceEntries(res.entries||[]);
      lastSync=new Date().toLocaleTimeString('en-IN');
      updateSheetUI();
      say('Deleted: '+e.mat);
    }catch(err){
      b.disabled=false;
      b.textContent='Delete';
      say('Delete failed: '+err.message,true);
    }
  };
  return b;
}

function editBtn(e){
  const b=document.createElement('button');
  b.className='sec';
  b.textContent='Edit';
  b.onclick=()=>{
    editingId=e.id;
    $('date').value=e.date;
    $('type').value=e.type;
    $('mat').value=e.mat;
    $('unit').value=[...$('unit').options].some(o=>o.value===e.unit)?e.unit:'';
    $('other').value=$('unit').value?'':e.unit;
    $('qty').value=e.qty;
    $('rate').value=e.rate||'';
    $('who').value=e.who;
    $('save').textContent='Update Entry';
    $('cancelEdit').hidden=false;
    fields();
    location.hash='#add';
    say('Editing '+e.mat+'.');
  };
  return b;
}

function actionCell(e){
  const wrap=document.createElement('div');
  wrap.className='btn-row';
  wrap.append(editBtn(e),delBtn(e));
  return wrap;
}

function render(){
  const m=$('month').value,t=today(),list=all(),s={},mo={};
  for(const e of list){
    const k=key(e),x=s[k]||(s[k]={mat:e.mat,unit:e.unit,q:0,v:0,in:0,before:0,now:0,nc:0});
    let c=0;
    if(e.type==='out'){c=x.q>0?e.qty*x.v/x.q:0;x.q-=e.qty;x.v-=c;if(e.date===t){x.now+=e.qty;x.nc+=c}else x.before+=e.qty}
    else{c=e.qty*e.rate;x.q+=e.qty;x.v+=c;x.in+=e.qty;x.last=e.rate;if(e.type==='in'){x.pq=(x.pq||0)+e.qty;x.pa=(x.pa||0)+c}}
    e.cost=c;
    if(e.date.slice(0,7)<=m){
      const y=mo[k]||(mo[k]={mat:e.mat,unit:e.unit,open:0,in:0,out:0,end:0,pc:0,uc:0}),sign=e.type==='out'?-1:1;
      y.end+=sign*e.qty;
      if(!e.date.startsWith(m)||e.type==='open')y.open+=sign*e.qty;
      else if(e.type==='in'){y.in+=e.qty;y.pc+=c}else{y.out+=e.qty;y.uc+=c}
    }
  }
  ['stock','tl','log','sum','pl'].forEach(i=>$(i).textContent='');
  const items=Object.values(s),f=$('find').value.trim().toLowerCase();
  report={items,mo:Object.values(mo)};
  $('ci').textContent=items.length;
  $('cv').textContent=money(items.reduce((a,x)=>a+x.v,0));
  $('ct').textContent=money(items.reduce((a,x)=>a+x.nc,0));
  for(const x of items.filter(x=>x.mat.toLowerCase().includes(f))){
    const tr=row('stock',[x.mat,num(x.in)+' '+x.unit,num(x.before),num(x.now),num(x.q)+' '+x.unit+(x.q<=0?' (out of stock)':''),money(x.v)]);
    if(x.q<=0)tr.cells[4].className='low';
  }
  for(const x of items)row('pl',[x.mat,x.last?money(x.last)+' / '+x.unit:'-',num(x.pq||0)+' '+x.unit,money(x.pa||0),num(x.before+x.now)+' '+x.unit,num(x.q)+' '+x.unit]);
  for(const e of list.filter(e=>e.type==='out'&&e.date===t))row('tl',[e.mat,num(e.qty)+' '+e.unit,money(e.cost),e.who,actionCell(e)]);
  for(const e of [...list].reverse())row('log',[e.date,e.mat,names[e.type],num(e.qty)+' '+e.unit,money(e.cost),e.who,actionCell(e)]);
  let p=0,u=0;
  for(const y of Object.values(mo)){p+=y.pc;u+=y.uc;row('sum',[y.mat+' ('+y.unit+')',num(y.open),num(y.in),num(y.out),num(y.end),money(y.pc),money(y.uc)])}
  $('tp').textContent=money(p);
  $('tu').textContent=money(u);
  $('mats').replaceChildren(...[...new Set(list.map(e=>e.mat))].map(n=>new Option(n)));
}

const AUTH_KEY='kke-auth-session';
const allowedPages=()=>['home','purchase','add','today','history','monthly','sheet'];

function route(){
  const pages=allowedPages();
  let v=location.hash.slice(1);
  if(!pages.includes(v))v=pages[0]||'home';
  document.querySelectorAll('section').forEach(x=>x.hidden=x.id!=='s-'+v);
  document.querySelectorAll('nav a').forEach(a=>{
    const p=a.hash.slice(1);
    a.hidden=!pages.includes(p);
    if(p===v){a.setAttribute('aria-current','page');if(a.scrollIntoView)a.scrollIntoView({block:'nearest',inline:'nearest',behavior:'smooth'})}
    else a.removeAttribute('aria-current');
  });
}
addEventListener('hashchange',route);

// 3-dot dropdown menu toggle
const setMenuOpen=open=>{
  if(!$('topMenu')||!$('menuBtn'))return;
  $('topMenu').hidden=!open;
  $('menuBtn').setAttribute('aria-expanded',open?'true':'false');
};
$('menuBtn').onclick=ev=>{ev.stopPropagation();setMenuOpen($('topMenu').hidden)};
$('topMenu').onclick=ev=>{
  if(ev.target.closest('a,button'))setMenuOpen(false);
};
document.addEventListener('click',ev=>{
  if(!$('menuWrap').contains(ev.target))setMenuOpen(false);
});
document.addEventListener('keydown',ev=>{
  if(ev.key==='Escape')setMenuOpen(false);
});

const fields=()=>{$('ow').hidden=!!$('unit').value;$('rw').hidden=$('type').value==='out'};
$('type').onchange=$('unit').onchange=fields;fields();

const place=()=>{
  const h=location.hash;
  if(h!=='#purchase'&&h!=='#add')return;
  const p=h==='#purchase';
  $(p?'s-purchase':'s-add').insertBefore($('form'),p?$('pw'):null);
  if(!editingId)$('type').value=p?'in':'out';
  fields();
};
addEventListener('hashchange',place);place();

$('month').onchange=$('find').oninput=render;
$('mat').onchange=()=>{
  const e=all().find(e=>e.mat.toLowerCase()===$('mat').value.trim().toLowerCase());
  if(!e)return;
  const u=$('unit');
  u.value=[...u.options].some(o=>o.value===e.unit)?e.unit:'';
  $('other').value=u.value?'':e.unit;
  fields();
};

$('save').onclick=async()=>{
  const type=$('type').value;
  const e={
    id:editingId||genId(),
    date:$('date').value,
    type,
    mat:$('mat').value.trim(),
    unit:$('unit').value||$('other').value.trim().toLowerCase(),
    qty:+$('qty').value,
    rate:type==='out'?0:+$('rate').value,
    who:$('who').value.trim(),
    at:Date.now()
  };
  if(!e.date||!e.mat||!e.unit||!(e.qty>0)||(type!=='out'&&!(e.rate>0)))return say('Fill date, item, unit and quantity. Price is needed for Purchase and Old Stock.',true);
  if(type==='out'){
    const same=all().filter(x=>key(x)===key(e)&&x.id!==editingId);
    const sum=a=>a.reduce((n,x)=>n+(x.type==='out'?-x.qty:x.qty),0);
    const have=Math.min(sum(same),sum(same.filter(x=>x.date<=e.date)));
    if(e.qty>have+1e-9)return say('Not enough stock. Available on this date: '+num(Math.max(have,0))+' '+e.unit,true);
  }
  $('save').disabled=true;
  try{
    setBadge('syncing',editingId?'Updating…':'Saving…');
    const path=editingId?'/api/entries/'+encodeURIComponent(editingId):'/api/entries';
    const res=await apiRequest(path,{method:editingId?'PUT':'POST',body:JSON.stringify(e)});
    replaceEntries(res.entries||[]);
    lastSync=new Date().toLocaleTimeString('en-IN');
    updateSheetUI();
    setBadge('ok','Live Data');
    say((editingId?'Updated: ':'Saved: ')+e.mat+', '+num(e.qty)+' '+e.unit);
    editingId='';
    $('save').textContent='Save Entry';
    $('cancelEdit').hidden=true;
    $('qty').value=$('rate').value='';
  }catch(err){
    setBadge('err','Sync Error');
    say('Could not save: '+err.message,true);
  }
  $('save').disabled=false;
};

$('syncSheet').onclick=$('syncTop').onclick=()=>syncFromSheet(false);

$('importLegacy').onclick=async()=>{
  let saved;
  try{saved=legacyEntries()}
  catch(error){return say(error.message,true)}
  if(!saved.length)return;
  if(!confirm('Import '+saved.length+' locally saved entries into Firebase? Entries with existing IDs will be skipped.'))return;
  $('importLegacy').disabled=true;
  try{
    const result=await apiRequest('/api/entries/import',{method:'POST',body:JSON.stringify({entries:saved})});
    replaceEntries(result.entries||[]);
    let cacheCleared=true;
    try{localStorage.removeItem('factory-stock')}catch(e){cacheCleared=false}
    updateSheetUI();
    say('Imported '+result.added+' old local entries; '+result.skipped+' duplicate entries were skipped.'
      +(cacheCleared?'':' The old browser cache could not be cleared.'));
  }catch(error){
    say('Local entry import failed: '+error.message,true);
  }finally{
    $('importLegacy').disabled=false;
  }
};

$('importCsv').onclick=()=>$('sheetCsv').click();
$('sheetCsv').onchange=async()=>{
  const file=$('sheetCsv').files?.[0];
  if(!file)return;
  try{
    const imported=parseEntriesCsv(await file.text());
    if(!imported.length)return say('The CSV file has no entries to import.',true);
    if(!confirm('Import '+imported.length+' entries from this Google Sheets CSV into Firebase? Existing IDs will be skipped.'))return;
    $('importCsv').disabled=true;
    const result=await apiRequest('/api/entries/import',{method:'POST',body:JSON.stringify({entries:imported})});
    say('Imported '+result.added+' entries; '+result.skipped+' duplicate IDs were skipped.');
  }catch(error){say('CSV import failed: '+error.message,true)}
  finally{$('sheetCsv').value='';$('importCsv').disabled=false;}
};

$('cancelEdit').onclick=()=>{
  editingId='';
  $('save').textContent='Save Entry';
  $('cancelEdit').hidden=true;
  $('date').value=today();
  $('type').value='out';
  $('mat').value='';
  $('unit').value='kg';
  $('other').value='';
  $('qty').value='';
  $('rate').value='';
  fields();
  say('Edit cancelled.');
};

{
  $('xl').hidden=false;
  $('xl').onclick=async()=>{
    $('xl').disabled=true;
    try{
      const {default:ExcelJS}=await import('exceljs');
      const wb=new ExcelJS.Workbook();
      const add=(name,rows)=>wb.addWorksheet(name).addRows(rows);
      const r2=n=>Math.round(n*100)/100;
      add('Stock',[['Item','Unit','Total Received','Used Before','Used Today','Remaining','Value Rs'],...report.items.map(x=>[x.mat,x.unit,x.in,x.before,x.now,r2(x.q),r2(x.v)])]);
      add('Entries',[['Date','Item','Type','Quantity','Unit','Amount Rs','By'],...all().map(e=>[e.date,e.mat,names[e.type],e.qty,e.unit,r2(e.cost||0),e.who])]);
      add('Monthly '+$('month').value,[['Item','Unit','Opening','Purchased','Used','Closing','Purchase Rs','Used Rs'],...report.mo.map(y=>[y.mat,y.unit,y.open,y.in,y.out,r2(y.end),r2(y.pc),r2(y.uc)])]);
      const data=await wb.xlsx.writeBuffer();
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([data],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
      a.download='factory-stock-'+today()+'.xlsx';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    }catch(error){say('Excel file was not downloaded: '+error.message,true)}
    $('xl').disabled=false;
  };
}

function showLogin(errMsg){
  currentUser=null;
  if(stopEntriesWatch){stopEntriesWatch();stopEntriesWatch=null;}
  entries=[];
  render();
  $('appShell').hidden=true;
  $('loginScreen').hidden=false;
  $('loginErr').hidden=!errMsg;
  $('loginErr').textContent=errMsg||'';
  $('loginPass').value='';
}
function applyRoleUI(){
  $('userPill').hidden=false;
  $('userName').textContent=currentUser.name;
  $('userRole').textContent='ADMIN';
  $('sheetBadge').hidden=false;
  $('syncTop').hidden=false;
  if($('xl'))$('xl').hidden=false;
  if(!$('who').value)$('who').value=currentUser.name;
  route();
  place();
  render();
}
function enterApp(user){
  currentUser=appUser(user);
  $('loginScreen').hidden=true;
  $('appShell').hidden=false;
  $('loginErr').hidden=true;
  $('save').disabled=false;
  updateSheetUI();
  applyRoleUI();
  watchEntries();
}

$('togglePw').onclick=()=>{
  const show=$('loginPass').type==='password';
  $('loginPass').type=show?'text':'password';
  $('togglePw').textContent=show?'Hide':'Show';
};
$('loginForm').onsubmit=async ev=>{
  ev.preventDefault();
  const email=$('loginUser').value.trim();
  const password=$('loginPass').value;
  $('loginBtn').disabled=true;
  $('loginBtn').textContent='Signing in…';
  $('loginErr').hidden=true;
  try{
    const credential=await signInWithEmailAndPassword(auth,email,password);
    await requireAdmin(credential.user);
    enterApp(credential.user);
  }catch(error){
    await signOut(auth).catch(()=>{});
    const message=error.code==='auth/invalid-credential'||error.code==='auth/user-not-found'||error.code==='auth/wrong-password'
      ?'Email or password is incorrect.'
      :error.code==='auth/too-many-requests'
        ?'Too many sign-in attempts. Wait a little and try again.'
        :error.code==='auth/network-request-failed'
          ?'Firebase could not be reached. Check your internet connection.'
          :error.message||'Sign-in failed.';
    $('loginErr').textContent=message;
    $('loginErr').hidden=false;
  }finally{
    $('loginBtn').disabled=false;
    $('loginBtn').textContent='Sign In';
  }
};
async function logout(){
  await signOut(auth);
  $('loginUser').value='';
  showLogin('');
}
$('logoutBtn').onclick=logout;

onAuthStateChanged(auth,async user=>{
  if(!user){showLogin('');return;}
  try{
    await requireAdmin(user);
    enterApp(user);
  }catch(error){
    showLogin('This Firebase account is not authorized for the stock app.');
    await signOut(auth).catch(()=>{});
  }
});
