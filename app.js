const $=s=>document.querySelector(s);
const BAITS=['イワシ','アジ','サバ','コノシロ','ボラ・イナッコ','サヨリ','ハク','稚アユ','バチ（ゴカイ類）','アミ','エビ','カニ','ハゼ','イカナゴ','トビウオ','不明・なし'];
const FISH=['シーバス','ブリ・ワラサ・イナダ','ヒラマサ','カンパチ','サワラ','アジ','メバル','アオリイカ','コウイカ','ヤリイカ','その他'];
const DIR=['北','北北東','北東','東北東','東','東南東','南東','南南東','南','南南西','南西','西南西','西','西北西','北西','北北西'];

// ---- 保存 (IndexedDB) ----
const dbp=new Promise((ok,ng)=>{const q=indexedDB.open('choka',1);
  q.onupgradeneeded=()=>q.result.createObjectStore('trips',{keyPath:'id'});
  q.onsuccess=()=>ok(q.result);q.onerror=()=>ng(q.error);});
async function tx(mode,fn){const db=await dbp;return new Promise((ok,ng)=>{const t=db.transaction('trips',mode);const r=fn(t.objectStore('trips'));t.oncomplete=()=>ok(r.result);t.onerror=t.onabort=()=>ng(t.error);});}
const all=()=>tx('readonly',s=>s.getAll());
const get=id=>tx('readonly',s=>s.get(id));
const put=t=>tx('readwrite',s=>s.put(t));
const del=id=>tx('readwrite',s=>s.delete(id));
// 同じ記録への更新は順番に実行して上書き消失を防ぐ
let chain=Promise.resolve();
function update(id,fn){const p=chain.then(async()=>{const t=await get(id);if(!t)return;fn(t);await put(t);});chain=p.catch(e=>toast('保存に失敗しました: '+e.message));return p;}

const pad=n=>String(n).padStart(2,'0');
const ymd=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const jstDay=ms=>new Date(ms+9*3600000).toISOString().slice(0,10);
const hm=ms=>ms?`${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`:'--:--';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
function toast(m){const e=$('#toast');e.textContent=m;e.hidden=false;clearTimeout(toast.t);toast.t=setTimeout(()=>e.hidden=true,3500);}

// ---- GPS ----
function gps(){return new Promise(ok=>{
  if(!navigator.geolocation) return ok(null);
  navigator.geolocation.getCurrentPosition(
    p=>ok({lat:p.coords.latitude,lon:p.coords.longitude,acc:Math.round(p.coords.accuracy)}),
    ()=>ok(null),{enableHighAccuracy:true,timeout:15000,maximumAge:30000});});}

// ---- 風・潮位 (Open-Meteo) ----
async function getJSON(u){const r=await fetch(u,{signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error(r.status);return r.json();}
async function conditions(loc,ms){
  const day=jstDay(ms), prev=jstDay(ms-86400000), next=jstDay(ms+86400000);
  const q=`latitude=${loc.lat}&longitude=${loc.lon}&timezone=Asia%2FTokyo`;
  const hourKey=new Date(ms+9*3600000+1800000).toISOString().slice(0,13)+':00';
  const old=Date.now()-ms>80*86400000;
  const host=old?'https://historical-forecast-api.open-meteo.com/v1/forecast':'https://api.open-meteo.com/v1/forecast';
  const [w,s]=await Promise.allSettled([
    getJSON(`${host}?${q}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms&start_date=${day}&end_date=${next}`),
    getJSON(`https://marine-api.open-meteo.com/v1/marine?${q}&hourly=sea_level_height_msl&start_date=${prev}&end_date=${next}`)]);
  const out={};
  if(w.status==='fulfilled'){const h=w.value.hourly,i=h.time.indexOf(hourKey);
    if(i>=0&&h.wind_speed_10m[i]!=null) out.wind={speed:h.wind_speed_10m[i],dir:h.wind_direction_10m[i],gust:h.wind_gusts_10m[i]};}
  if(s.status==='fulfilled'){const h=s.value.hourly,v=h.sea_level_height_msl,i=h.time.indexOf(hourKey);
    if(i>=0&&v[i]!=null){
      out.sea={cm:Math.round(v[i]*100),trend:v[i+1]==null?'':v[i+1]>v[i]?'上げ':'下げ',
        ext:extremes(h.time,v).filter(e=>jstDay(e.t)===day)};}}
  return out;
}
const windText=w=>w?`${DIR[Math.round(w.dir/22.5)%16]}の風 ${w.speed.toFixed(1)}m/s（最大瞬間 ${w.gust?.toFixed(1)??'-'}）`:'未取得';
const seaText=s=>s?`${s.trend} ${s.cm>0?'+':''}${s.cm}cm`:'未取得';
const extText=s=>s?.ext?.length?s.ext.map(e=>`${e.type} ${hm(e.t)}`).join(' / '):'';
const mapUrl=l=>`https://www.google.com/maps/search/?api=1&query=${l.lat},${l.lon}`;
const place=l=>l?`<a href="${mapUrl(l)}" target="_blank" rel="noopener">Googleマップで開く</a> <small>誤差 約${l.acc??'?'}m</small>`:'未取得';

// 場所と気象を後から埋める（取れなくても時刻の記録は先に保存済み）
async function fill(id,catchId){
  const pick=t=>catchId?t.catches.find(c=>c.id===catchId):t;
  let t=await get(id), o=t&&pick(t); if(!o) return;
  if(!o.loc && !o.noAutoLoc){const l=await gps(); if(l){await update(id,t=>{const o=pick(t);if(o)o.loc=l;});render();}
    else toast('位置情報を取得できませんでした。位置情報の許可を確認してください');}
  t=await get(id); o=t&&pick(t); if(!o?.loc||!o.time&&!o.start) return;
  if(o.wind&&o.sea) return;
  const c=await conditions(o.loc,o.time||o.start);
  await update(id,t=>{const o=pick(t);if(o)Object.assign(o,c);});
  if(!c.wind||!c.sea) toast('風・潮位の一部を取得できませんでした。後で「再取得」できます');
  render();
}

// ---- 操作 ----
let busy=false;
async function start(){
  if(busy)return; busy=true;
  const now=Date.now(), t={id:String(now),date:ymd(new Date(now)),tide:tideName(ymd(new Date(now))),start:now,end:null,baits:[],memo:'',catches:[]};
  await put(t); await render(); busy=false;
  navigator.storage?.persist?.();
  fill(t.id);
}
async function finish(id){
  if(!confirm('釣りを終了しますか？'))return;
  await update(id,t=>t.end=Date.now()); render();
}
async function shrink(file){
  const bmp=await createImageBitmap(file,{imageOrientation:'from-image'});
  const k=Math.min(1,1600/Math.max(bmp.width,bmp.height));
  const c=document.createElement('canvas');c.width=bmp.width*k;c.height=bmp.height*k;
  c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);
  return new Promise((ok,ng)=>c.toBlob(b=>b?ok(b):ng(new Error('変換失敗')),'image/jpeg',0.85));
}
async function addPhotos(id,files){
  for(const f of files){
    try{
      const shot=exifDate(await f.slice(0,262144).arrayBuffer());
      const time=shot?shot.getTime():Date.now();
      // 撮影直後なら現在地を採用。過去の写真は現在地が違うので手動
      const fresh=Math.abs(Date.now()-time)<15*60000;
      const c={id:Date.now()+'-'+Math.random().toString(36).slice(2,6),time,fromExif:!!shot,noAutoLoc:!fresh,loc:null,fish:'',size:'',photo:await shrink(f)};
      await update(id,t=>{
        // 後から追加した写真でも、釣行中の撮影なら釣行の地点を仮の場所にする
        if(!fresh&&t.loc&&time>=t.start-60000&&time<=(t.end||Date.now())){c.loc={...t.loc};c.fromTrip=true;}
        t.catches.push(c);}); await render();
      if(!shot) toast('撮影日時が写真に無いため、現在時刻を入れました。修正できます');
      fill(id,c.id);
    }catch(e){toast('写真を追加できませんでした（JPEGで撮影してください）');}
  }
}
async function setHere(id,cid){
  const l=await gps(); if(!l)return toast('位置情報を取得できませんでした');
  await update(id,t=>{const o=cid?t.catches.find(c=>c.id===cid):t;o.loc=l;delete o.fromTrip;delete o.wind;delete o.sea;});
  await render(); fill(id,cid);
}
// 地図の「共有」や長押しで得た座標を貼り付けて指定
async function setManual(id,cid){
  const s=prompt('緯度,経度を入力（Googleマップで地点を長押しすると表示される数字）'); if(!s)return;
  const m=s.match(/(-?\d+(?:\.\d+)?)\s*[,、]\s*(-?\d+(?:\.\d+)?)/);
  if(!m||Math.abs(+m[1])>90||Math.abs(+m[2])>180) return toast('例の形式で入力してください: 35.6000,139.8000');
  await update(id,t=>{const o=cid?t.catches.find(c=>c.id===cid):t;o.loc={lat:+m[1],lon:+m[2]};delete o.fromTrip;delete o.wind;delete o.sea;});
  await render(); fill(id,cid);
}

// ---- 画面 ----
let view={name:'home'}, urls=[];
const opts=(list,v)=>'<option value="">魚種を選択</option>'+list.map(x=>`<option ${x===v?'selected':''}>${x}</option>`).join('');
const localInput=ms=>ms?`${ymd(new Date(ms))}T${hm(ms)}`:'';
function detail(t,live){
  const catches=t.catches.map(c=>{const u=URL.createObjectURL(c.photo);urls.push(u);return `
  <article class="catch" data-c="${c.id}">
    <img src="${u}" alt="釣果写真">
    <label>釣れた時間 <small>${c.fromExif?'写真から':'手入力・現在時刻'}</small><input type="datetime-local" data-f="time" value="${localInput(c.time)}"></label>
    <div class="row"><label>魚種<select data-f="fish">${opts(FISH,c.fish)}</select></label>
    <label>サイズ(cm)<input type="number" inputmode="decimal" data-f="size" value="${esc(c.size)}"></label></div>
    <dl><dt>場所</dt><dd>${place(c.loc)}${c.fromTrip?' <small>（釣り開始地点）</small>':''}</dd><dt>風</dt><dd>${windText(c.wind)}</dd><dt>潮位</dt><dd>${seaText(c.sea)}</dd></dl>
    <div class="btns"><button data-a="here">現在地にする</button><button data-a="manual">座標を指定</button><button data-a="delCatch" class="danger">削除</button></div>
  </article>`}).join('');
  return `<section data-t="${t.id}">
    <div class="tide"><span>${t.date}</span><strong>${t.tide}</strong><span>${hm(t.start)} 〜 ${t.end?hm(t.end):'釣り中'}</span></div>
    <dl><dt>場所</dt><dd>${place(t.loc)}</dd><dt>風（開始時）</dt><dd>${windText(t.wind)}</dd>
    <dt>潮位（開始時）</dt><dd>${seaText(t.sea)}</dd><dt>満干潮の目安</dt><dd>${extText(t.sea)||'未取得'}</dd></dl>
    <div class="btns"><button data-a="refetch">再取得</button><button data-a="manual">座標を指定</button></div>
    ${live?'<button class="big stop" data-a="finish">釣り終了</button>':''}
    <h2>釣果 ${t.catches.length}件</h2>
    <div class="row"><label class="file">写真を撮る<input type="file" accept="image/jpeg" capture="environment" data-f="photo"></label>
    <label class="file sub">アルバムから<input type="file" accept="image/*" multiple data-f="photo"></label></div>
    ${catches}
    <h2>ベイト</h2><div class="chips">${BAITS.map(b=>`<button data-a="bait" data-v="${b}" aria-pressed="${t.baits.includes(b)}">${b}</button>`).join('')}</div>
    <label>メモ<textarea data-f="memo" rows="3">${esc(t.memo)}</textarea></label>
    ${live?'':'<button class="danger" data-a="delTrip">この釣行を削除</button>'}
  </section>`;
}
let seq=0;
async function render(){
  const my=++seq, trips=(await all()).sort((a,b)=>b.start-a.start);
  if(my!==seq)return;
  // 入力中は描き直さない（フォーカスが外れた時に反映）
  if(document.activeElement?.matches('textarea,input:not([type=file]),select')){render.pending=true;return;}
  urls.forEach(URL.revokeObjectURL);urls=[];
  const active=trips.find(t=>!t.end), app=$('#app');
  $('#back').hidden=view.name==='home';
  if(view.name==='trip'){const t=trips.find(x=>x.id===view.id);if(t){app.innerHTML=detail(t,!t.end);return;}view={name:'home'};$('#back').hidden=true;}
  const today=ymd(new Date());
  const past=trips.filter(t=>t.end);
  app.innerHTML=(active?detail(active,true):`<div class="tide"><span>${today}</span><strong>${tideName(today)}</strong><span>今日の潮</span></div><button class="big" data-a="start">釣り開始</button>`)
   +`<h2>過去の釣行</h2>`+(past.length?past.map(t=>`<button class="item" data-a="open" data-v="${t.id}"><b>${t.date}</b> ${t.tide}　${hm(t.start)}〜${hm(t.end)}<small>釣果 ${t.catches.length}件 ${esc([...new Set(t.catches.map(c=>c.fish).filter(Boolean))].join('・'))}</small></button>`).join(''):'<p>まだ記録はありません。</p>')
   +`<h2>バックアップ</h2><div class="btns"><button data-a="export">書き出す</button><label class="file sub">読み込む<input type="file" accept=".json" data-f="import"></label></div><p><small>記録はこの端末内にだけ保存されます。ときどき書き出してください。<br>気象データ: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a></small></p>`;
}

const toData=b=>new Promise(ok=>{const r=new FileReader();r.onload=()=>ok(r.result);r.readAsDataURL(b);});
async function exportAll(){
  const trips=await all();
  for(const t of trips)for(const c of t.catches)c.photo=await toData(c.photo);
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({app:'choka',trips})],{type:'application/json'}));
  a.download=`choka-${ymd(new Date())}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
async function importAll(file){
  try{
    const d=JSON.parse(await file.text()); if(d.app!=='choka')throw 0;
    for(const t of d.trips){
      if(!/^\d+$/.test(t.id)||!/^\d{4}-\d\d-\d\d$/.test(t.date))throw 0;
      for(const c of t.catches){if(!/^[\w-]+$/.test(c.id)||!c.photo.startsWith('data:image/'))throw 0;c.photo=await(await fetch(c.photo)).blob();}
      await put(t);
    }
    toast(`${d.trips.length}件を読み込みました`);render();
  }catch(e){toast('このアプリの書き出しファイルではありません');}
}

document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-a]'); if(!b)return;
  const id=b.closest('[data-t]')?.dataset.t, cid=b.closest('[data-c]')?.dataset.c, a=b.dataset.a;
  if(a==='start')start();
  else if(a==='finish')finish(id);
  else if(a==='open'){view={name:'trip',id:b.dataset.v};await render();scrollTo(0,0);}
  else if(a==='here')setHere(id,cid);
  else if(a==='manual')setManual(id,cid);
  else if(a==='refetch'){const t=await get(id);if(!t.loc)await setHere(id);else{await update(id,t=>{delete t.wind;delete t.sea;});await render();fill(id);}}
  else if(a==='bait'){const v=b.dataset.v;await update(id,t=>t.baits=t.baits.includes(v)?t.baits.filter(x=>x!==v):[...t.baits,v]);render();}
  else if(a==='delCatch'){if(confirm('この釣果を削除しますか？')){await update(id,t=>t.catches=t.catches.filter(c=>c.id!==cid));render();}}
  else if(a==='delTrip'){if(confirm('この釣行を削除しますか？元に戻せません')){await del(id);view={name:'home'};render();}}
  else if(a==='export')exportAll();
});
document.addEventListener('change',async e=>{
  const el=e.target, f=el.dataset.f; if(!f)return;
  const id=el.closest('[data-t]')?.dataset.t, cid=el.closest('[data-c]')?.dataset.c;
  if(f==='photo'){const files=[...el.files];el.value='';el.blur();addPhotos(id,files);}
  else if(f==='import'){el.blur();if(el.files[0])importAll(el.files[0]);}
  else if(f==='memo')await update(id,t=>t.memo=el.value);
  else if(f==='time'){const ms=new Date(el.value).getTime();if(!ms)return;
    await update(id,t=>{const c=t.catches.find(c=>c.id===cid);c.time=ms;c.fromExif=false;delete c.wind;delete c.sea;});fill(id,cid);}
  else await update(id,t=>t.catches.find(c=>c.id===cid)[f]=el.value);
});
document.addEventListener('focusout',()=>setTimeout(()=>{if(render.pending){render.pending=false;render();}},100));
$('#back').onclick=()=>{view={name:'home'};render();};
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
render();
