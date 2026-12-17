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
 </style><div class="bar"><button type="button" id="open" title="场外小纸条" aria-label="场外小纸条" aria-haspopup="dialog"><svg viewBox="0 0 88 76" width="88" height="76" aria-hidden="true" xmlns="http://www.w3.org/2000/svg"><defs><path id="tt-note-title-arc" d="M6 48Q44 -13 82 48"/></defs><g fill="none" transform="translate(14.4 18) scale(1.85)"><g stroke="#211B31" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"><path d="M8.6 13.2C4.9 10.8 4.4 6.7 6.8 4.5c.4 3.2 2.5 4.1 5 5.1m11.6 3.6c3.7-2.4 4.2-6.5 1.8-8.7-.4 3.2-2.5 4.1-5 5.1" fill="#FFF0D4"/><path d="M7.6 16 4.3 14.7l1 4.1 3.4 1.7m15.7-4.5 3.3-1.3-1 4.1-3.4 1.7" fill="#E7C6F3"/><path d="M7.1 15a8.9 8.9 0 0 1 17.8 0v6.4l2 3.3-4.6-1.2-1.6 1.9H11.3l-1.6-1.9-4.6 1.2 2-3.3Z" fill="#F5F2FF"/><path d="M9.2 15.3c2.2-.3 4.2-1.9 5.2-4.2.4 1.8 2.1 3.3 4.2 3.8l-.1-2c1 1.3 2.6 2.1 4.3 2.4v4.1c0 3.2-3.2 5.2-6.8 5.2s-6.8-2-6.8-5.2Z" fill="#FFF0E9"/></g><g fill="#7954B1"><ellipse cx="12.6" cy="18" rx="1.32" ry="1.75"/><ellipse cx="19.4" cy="18" rx="1.32" ry="1.75"/></g><g fill="#fff"><circle cx="12.25" cy="17.35" r=".45"/><circle cx="19.05" cy="17.35" r=".45"/></g><path d="M8 28a8 8 0 0 1 16 0" fill="#B897EB" stroke="#211B31" stroke-width="1.3"/><path d="m11 22 9-1 3 2.7.6 4.7-11.8 1.1Z" fill="#FFE6B1" stroke="#211B31" stroke-width="1.3" stroke-linejoin="round"/><path d="m20 21 .3 3 2.7-.3M14 25l4-.5m-3.8 2.6 5.9-.7" stroke="#A56951" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/><g fill="#FFF0E9" stroke="#211B31" stroke-width=".8"><circle cx="11.9" cy="26" r="1.4"/><circle cx="22.6" cy="26" r="1.4"/></g></g><text fill="#f5e8ff" stroke="#21192d" stroke-width="2.1" paint-order="stroke" stroke-linejoin="round" font-family="Microsoft YaHei UI,PingFang SC,Noto Sans CJK SC,system-ui,sans-serif" font-size="13.3" font-weight="800" text-anchor="middle"><textPath href="#tt-note-title-arc" startOffset="50%" textLength="67" lengthAdjust="spacing">场外小纸条</textPath></text></svg></button><span id="status" class="status" role="status"></span></div>\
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
