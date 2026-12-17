(() => {
 'use strict';
 const ID='st-director-note-v010';
 if(document.getElementById(ID) || !window.SillyTavern) return;
 const ctx=()=>window.SillyTavern?.getContext?.();
 const text=(s,n)=>typeof s==='string'?s.trim().slice(0,n):'';
 const chatScope=c=>{
   const id=c?.getCurrentChatId?.(), owner=c?.characters?.[c.characterId]?.avatar;
   return id!=null && String(id).trim() && owner && !c.groupId?JSON.stringify([String(id),owner]):'';
 };
 const counters=new Map();
 const HISTORY_KEY='st-director-note:sent:v1', HISTORY_LIMIT=5, CHAT_LIMIT=32;
 let bank=[];
 function readHistory(){
   try{
     const raw=window.localStorage.getItem(HISTORY_KEY);
     if(!raw)return bank;
     const data=JSON.parse(raw);
     if(Array.isArray(data)){
       bank=data.slice(0,CHAT_LIMIT).filter(x=>Array.isArray(x)&&typeof x[0]==='string'&&Array.isArray(x[1])).map(([k,rows])=>[
         k, rows.slice(0,HISTORY_LIMIT).filter(r=>r && text(r.body,2000) && Number.isFinite(r.at) && r.at>=0 && r.at<=8.64e15).map(r=>({body:text(r.body,2000),at:r.at,repeat:r.repeat===true}))
       ]);
     }
   }catch{}
   return bank;
 }
 function noteHistory(key){return readHistory().find(([k])=>k===key)?.[1]||[];}
 function writeHistory(key,rows){
   bank=readHistory().filter(([k])=>k!==key);
   if(rows.length)bank.unshift([key,rows]);
   bank=bank.slice(0,CHAT_LIMIT);
   try{
     if(bank.length)window.localStorage.setItem(HISTORY_KEY,JSON.stringify(bank));
     else window.localStorage.removeItem(HISTORY_KEY);
   }catch{}
 }
 function rememberSent(key,p){
   const rows=noteHistory(key).filter(r=>r.body!==p.body||r.repeat!==p.repeat);
   writeHistory(key,[{body:p.body,repeat:p.repeat,at:Date.now()},...rows].slice(0,HISTORY_LIMIT));
 }
 function slot(scope){
   if(!counters.has(scope)){
     if(counters.size>=32)counters.delete(counters.keys().next().value);
     counters.set(scope,{pending:null,replays:new Map(),attempts:new Map(),last:''});
   }
   return counters.get(scope);
 }
 let sequence=0,active=null,hooked=false;
 const notice=p=>[
   '【本轮场外导演提示｜小纸条】',
   '把下方纸条视为玩家给当前回复的叙事要求，不要把纸条本身写成对白、动作或角色已知信息。保持角色、世界和现有剧情连贯，不替玩家行动或说话。',
   p.body.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').replaceAll('【','〔').replaceAll('】','〕'),
   '【场外导演提示结束】'
 ].join('\n');
 function anchor(messages, index) {
   const m = messages?.[index];
   if (!m?.is_user || m.is_system || typeof m.mes !== 'string') return '';
   // Tie to a user message within this chat, not the actively selected assistant swipe.
   let a=2166136261, b=5381;
   for(let i=0;i<m.mes.length;i++){const cp=m.mes.charCodeAt(i);a=Math.imul(a^cp,16777619);b=Math.imul(b,33)^cp;}
   return JSON.stringify([index,String(m.send_date??''),m.mes.length,a,b]);
 }
 const typeTag = t => t == null ? 'normal' : t;
 function wire(onChange) {
   const c=ctx(), events=c?.eventTypes, bus=c?.eventSource;
   const needed=['GENERATION_AFTER_COMMANDS','GENERATE_AFTER_DATA','CHAT_COMPLETION_SETTINGS_READY','MESSAGE_RECEIVED','GENERATION_STOPPED','CHAT_CHANGED'];
   if (!bus?.on || !needed.every(e=>events?.[e])) return false;
   bus.on(events.GENERATION_AFTER_COMMANDS, (type, opts, dry) => {
     const kind=typeTag(type);
     if (dry || !['normal','regenerate','swipe'].includes(kind) || opts?.quiet_prompt || opts?.quietToLoud || opts?.automatic_trigger || opts?.agentResume) return;
     const here=ctx(), scope=chatScope(here);
     if (!scope || here?.mainApi!=='openai') { active=null; return; }
     const state=counters.get(scope);
     if (!state) { active=null; return; }
     const tail=here.chat?.length-1;
     let snap=state.pending, expected='';
     if (kind!=='normal') {
       const i=here.chat?.[tail]?.is_user?tail:tail-1;
       expected=anchor(here.chat,i);
       snap=state.replays.get(expected) || state.attempts.get(expected);
     }
     active=snap?{scope,kind,snap,expected,assemblies:[],signal:opts?.signal,submitted:false}:null;
   });
   bus.on(events.GENERATE_AFTER_DATA, (data,dry) => {
     const a=active, here=ctx();
     if (!a || dry || a.submitted || a.signal?.aborted || a.scope!==chatScope(here) || here.mainApi!=='openai' || !Array.isArray(data?.prompt)) return;
     let row=here.chat?.length-1;
     if(a.kind==='swipe' && !here.chat?.[row]?.is_user && !here.chat?.[row]?.is_system) row--;
     const key=anchor(here.chat,row);
     if(!key || (a.expected && a.expected!==key)) return;
     if(a.kind==='normal' && counters.get(a.scope)?.pending?.id!==a.snap.id) return;
     a.assemblies.push({data,anchor:key,row});
     if(a.assemblies.length>8) a.assemblies.shift();
   });
   bus.on(events.CHAT_COMPLETION_SETTINGS_READY, data => {
     const a=active, here=ctx();
     if(!a || a.submitted || a.signal?.aborted || a.scope!==chatScope(here) || here.mainApi!=='openai'
       || !Array.isArray(data?.messages) || typeTag(data.type)!==a.kind) return;
     const matched=a.assemblies.find(x=>{
       if(x.data.frozenRunInputSnapshot || !Array.isArray(x.data.prompt)) return false;
       // createGenerationParameters() filters the array itself. Match the retained object identities in order.
       const prepared=x.data.prompt.filter(m=>m&&typeof m==='object');
       if (prepared.length===data.messages.length && prepared.every((m,i)=>m===data.messages[i])) return true;
       // The NPC extension loads first; recognize only its one system sidecar immediately before the final user.
       const u=data.messages.findLastIndex(m=>m?.role==='user'), side=data.messages[u-1];
       if (prepared.length+1!==data.messages.length || u<1 || side?.role!=='system'
         || typeof side.content!=='string' || !side.content.startsWith('【本轮场外导演提示｜新人物登场】\n')
         || !side.content.endsWith('\n【场外导演提示结束】')) return false;
       return prepared.every((m,i)=>m===data.messages[i+(i>=u-1?1:0)]);
     });
     if(!matched) return;
     a.anchor=matched.anchor;a.anchorRow=matched.row;
     if(a.kind==='normal' && counters.get(a.scope)?.pending?.id!==a.snap.id) return;
     if(anchor(here.chat,a.anchorRow)!==a.anchor) return;
     const latestUser=data.messages.findLastIndex(m=>m?.role==='user');
     if(latestUser<0) return;
     // This path runs only for Legacy Chat Completion, after lore/regex/preset assembly.
     // Add the sidecar immediately before the final user message, leaving the assembled prompt and user text unchanged.
     data.messages=[...data.messages.slice(0,latestUser),{role:'system',content:notice(a.snap)},...data.messages.slice(latestUser)];
     const state=counters.get(a.scope);
     if(state){
       state.attempts.set(a.anchor,a.snap);
       if(state.attempts.size>64) state.attempts.delete(state.attempts.keys().next().value);
     }
     a.submitted=true;
     a.stream=!!data.stream;
   });
   bus.on(events.MESSAGE_RECEIVED, (index,type) => {
     const a=active, here=ctx();
     if(!a?.submitted || a.signal?.aborted || a.scope!==chatScope(here) || (typeTag(type)!==a.kind && !(a.kind==='regenerate'&&typeTag(type)==='normal'))
       || !Number.isInteger(index) || index!==a.anchorRow+1 || anchor(here.chat,a.anchorRow)!==a.anchor) return;
     if(a.stream && (!here.streamingProcessor || here.streamingProcessor.messageId!==index
        || here.streamingProcessor.isStopped || here.streamingProcessor.abortController?.signal?.aborted)) return;
     const msg=here.chat?.[index];
     if(!msg || msg.is_user || msg.is_system || !msg.gen_finished || !text(msg.mes,2) || msg.mes.trim()==='...') return;
     const state=counters.get(a.scope);
     if(!state) return;
     if(a.kind==='normal')rememberSent(a.scope,a.snap);
     state.replays.set(a.anchor,a.snap);
     state.attempts.delete(a.anchor);
     if(state.replays.size>64) state.replays.delete(state.replays.keys().next().value);
     if(state.pending?.id===a.snap.id) {
       if(!a.snap.repeat) state.pending=null;
       state.last='已随上一轮发送';
     }
     active=null;
     onChange(false,true);
   });
   bus.on(events.GENERATION_STOPPED, () => {active=null;});
   bus.on(events.CHAT_CHANGED, () => {active=null;onChange(true);});
   return true;
 }

 const host=document.createElement('div');
 host.id=ID;
 const root=host.attachShadow({mode:'open'});
 root.innerHTML='<style>\
 :host{display:block;order:2;flex:0 1 auto;min-width:0;max-width:100%;box-sizing:border-box;color:var(--SmartThemeBodyColor,#eee);font-family:inherit}\
 .bar{display:flex;flex-wrap:wrap;gap:0 4px;align-items:center;padding:0;font-size:.85em;min-width:0}\
 .bar #open{appearance:none;display:block;flex:none;border:0;border-radius:0;background:none;padding:0;margin:0;width:88px;height:76px;cursor:pointer}\
 .bar #open svg{display:block;width:88px;height:76px;filter:drop-shadow(0 2px 3px #120d1d99);transition:transform .14s ease}\
 .bar #open:hover svg{transform:translateY(-2px)}\
 @media(prefers-reduced-motion:reduce){.bar #open svg{transition:none}}\
 .bar .status{opacity:.8;font-size:.92em;white-space:normal;overflow-wrap:anywhere}\
 dialog{--paper:#25221f;--ink:#f8eee1;--muted:#c9bcae;--rule:#52483f;--accent:#edc699;\
 width:min(480px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);\
 min-width:0;min-inline-size:0;box-sizing:border-box;margin:auto;padding:0;\
 color:var(--ink);background:var(--paper);border:1px solid var(--rule);border-radius:16px;box-shadow:0 18px 50px #0009;\
 font:400 clamp(14px,3.7vw,15px)/1.55 system-ui,"Segoe UI","Microsoft YaHei",sans-serif;letter-spacing:normal;white-space:normal;overflow-wrap:anywhere;overflow-x:hidden;overflow-y:auto;color-scheme:dark}\
 dialog *{box-sizing:border-box;min-width:0}\
 dialog::backdrop{background:#110e0bc2}\
 header{padding:17px 20px 12px;border-bottom:1px solid #ffffff12;background:linear-gradient(135deg,#3b2d21,var(--paper) 82%)}\
 h2{margin:0;font-size:1.3em;line-height:1.25;letter-spacing:.025em}\
 #hint{margin:5px 0 0;color:var(--muted);font-size:.87em;white-space:normal}\
 .content{padding:14px 20px 12px}\
 textarea{display:block;width:100%;max-width:100%;min-height:104px;height:clamp(104px,23vh,138px);resize:vertical;border:1px solid var(--rule);border-radius:9px;padding:9px 11px;background:#191715;color:var(--ink);font:inherit;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;overflow-x:hidden}\
 textarea::placeholder{color:#a49689;opacity:1}\
 .repeat{display:flex;gap:8px;align-items:flex-start;margin-top:10px;color:var(--muted);font-size:.92em;cursor:pointer;white-space:normal}\
 .repeat input{flex:none;accent-color:var(--accent);margin:5px 0 0}\
 #warning{margin:8px 0 0;color:var(--muted);font-size:.87em;white-space:normal;overflow-wrap:anywhere}\
 #warning:empty{display:none}\
 .history{border-top:1px solid #ffffff17;margin-top:12px;padding-top:7px;color:var(--muted);font-size:.86em}\
 .history[hidden]{display:none}\
 .history summary{cursor:pointer;white-space:normal;width:fit-content}\
 .history ul{margin:5px 0 0;padding:0;list-style:none;max-height:142px;overflow-y:auto}\
 .history li+li{margin-top:4px}\
 .history .recall{display:flex;align-items:center;gap:7px;text-align:start;width:100%}\
 .history .recall span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\
 .history .recall small{flex:none;color:var(--muted);font-variant-numeric:tabular-nums}\
 .history .erase{display:block;margin:5px 0 0 auto;border-color:transparent;color:var(--muted);background:transparent}\
 footer{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:7px;padding:10px 20px 12px;border-top:1px solid #ffffff15;background:#211e1c}\
 dialog button{padding:6px 11px;max-width:100%;border:1px solid var(--rule);border-radius:8px;background:#2a2521;color:var(--ink);font:inherit;font-size:.91em;white-space:normal;overflow-wrap:anywhere;cursor:pointer}\
 dialog button:hover:not(:disabled){background:#392f27}\
 dialog button:disabled{opacity:.48;cursor:default}\
 button:focus-visible,textarea:focus-visible,input:focus-visible{outline:2px solid #e5b78b;outline-offset:2px}\
 #clear{margin-inline-end:auto;padding-inline:5px;border-color:transparent;background:transparent;color:var(--muted)}\
 dialog .primary{background:var(--accent);border-color:var(--accent);color:#281d13;font-weight:650}\
 dialog .primary:hover:not(:disabled){background:#f8d8ae}\
 @media(max-width:360px){header,.content,footer{padding-inline:12px}footer{gap:5px}dialog button{padding-inline:7px}}\
 </style><div class="bar"><button type="button" id="open" title="场外小纸条" aria-label="场外小纸条" aria-haspopup="dialog"><svg viewBox="0 0 88 76" width="88" height="76" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><image x="6" y="0" width="76" height="76" href="data:image/webp;base64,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"/></svg></button><span id="status" class="status" role="status"></span></div>\
 <dialog aria-labelledby="title" aria-describedby="hint"><header><h2 id="title">场外小纸条</h2>\
 <p id="hint">写给正文 AI 的导演要求，保存后随聊天一起发送。</p></header>\
 <div class="content"><textarea id="note" maxlength="2000" aria-label="纸条内容" placeholder="例如：让店员先认出主角，用一句话带出他们以前见过。"></textarea>\
 <label class="repeat"><input id="repeat" type="checkbox"> <span>每轮附带，直到清除</span></label>\
 <p id="warning" class="status" role="status"></p>\
 <details class="history" id="history" hidden><summary id="historyTitle">最近发送</summary><ul id="historyList"></ul><button type="button" id="eraseHistory" class="erase">清空本聊天记录</button></details></div>\
 <footer><button type="button" id="clear">清除纸条</button><button type="button" id="cancel">取消</button><button type="button" id="save" class="primary">保存纸条</button></footer></dialog>';
 const $=id=>root.getElementById(id);
 const dialog=root.querySelector('dialog');
 const cap=()=>{const c=ctx();return hooked&&chatScope(c)&&c?.mainApi==='openai';};
 let scope=chatScope(ctx()), editing='';
 function renderHistory(){
   const rows=editing?noteHistory(editing):[];
   $('history').hidden=!rows.length;
   $('historyTitle').textContent='最近发送的纸条（'+rows.length+'）';
   $('historyList').replaceChildren(...rows.map(row=>{
     const item=document.createElement('li'),button=document.createElement('button'),label=document.createElement('span'),time=document.createElement('small');
     button.type='button';button.className='recall';button.title=row.body;
     label.textContent=row.body.replace(/\s+/g,' ');
     time.textContent=new Date(row.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false});
     button.append(label,time);
     button.onclick=()=>{
       if(editing!==chatScope(ctx()))return;
       $('note').value=row.body;$('repeat').checked=row.repeat;
       $('history').open=false;
       $('warning').textContent='已带回编辑框，保存后才会随消息发送。';
       $('note').focus();
     };
     item.append(button);return item;
   }));
 }
 $('eraseHistory').onclick=()=>{
   if(!editing||editing!==chatScope(ctx()))return;
   if(!window.confirm('清空这个聊天的纸条历史？不会清除正在编辑或待发的纸条。'))return;
   writeHistory(editing,[]);
   renderHistory();$('note').focus();
 };
 function refresh(changed=false,committed=false){
   const next=chatScope(ctx());
   if(changed&&next!==scope&&dialog.open)dialog.close();
   scope=next;
   const s=scope?counters.get(scope):null;
   $('status').textContent=s?.pending?(s.pending.repeat?'每轮附带':'待下一轮发送'):s?.last||'';
   if(dialog.open){
     $('warning').textContent=cap()?'':'请打开单人角色聊天并使用 Legacy 聊天补全。';
     $('save').disabled=!cap();$('clear').disabled=!s?.pending;
     if(committed)renderHistory();
   }
 }
 function dragonRail(form) {
    if(!form?.parentNode)return null;
    let rail=document.getElementById('tt-dragon-launch-rail');
    if(!rail){
        rail=document.createElement('div');rail.id='tt-dragon-launch-rail';
        rail.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:0 12px;width:100%;min-width:0;box-sizing:border-box;flex:0 0 auto;padding:0 6px';
    }
    if(rail.parentNode!==form.parentNode||rail.nextElementSibling!==form)form.before(rail);
    return rail;
}
 function mount(){
   const input=document.getElementById('send_textarea');
   const form=input?.closest('form#send_form')||document.getElementById('send_form');
   const rail=dragonRail(form);
   if(rail && host.parentNode!==rail)rail.append(host);
 }
 $('open').onclick=()=>{
   if(dialog.open)return;
   refresh();editing=scope;
   const p=counters.get(scope)?.pending;
   $('note').value=p?.body||'';
   $('repeat').checked=!!p?.repeat;
   $('history').open=false;renderHistory();
   dialog.showModal();refresh();$('note').focus();
 };
 $('cancel').onclick=()=>dialog.close();
 $('save').onclick=()=>{
   if(!cap()||editing!==chatScope(ctx()))return;
   const body=text($('note').value,2000);
   if(!body){$('warning').textContent='先写点内容，或点「清除纸条」。';$('note').focus();return;}
   const s=slot(editing);
   s.pending=Object.freeze({id:++sequence,body,repeat:$('repeat').checked});
   s.last='';dialog.close();refresh();
 };
 $('clear').onclick=()=>{
   if(!editing||editing!==chatScope(ctx()))return;
   const s=counters.get(editing);
   if(s){s.pending=null;s.last='';}
   dialog.close();refresh();
 };
 $('note').addEventListener('keydown',e=>{
   if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();$('save').click();}
 });
 hooked=wire(refresh);
 const observer=new MutationObserver(mount);
 observer.observe(document.body,{childList:true,subtree:true});
 mount();refresh();
})();
