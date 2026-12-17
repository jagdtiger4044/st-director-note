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
 :host{display:block;width:100%;box-sizing:border-box;flex:0 0 auto;color:var(--SmartThemeBodyColor,#eee);font-family:inherit}\
 .bar{display:flex;flex-wrap:wrap;gap:5px 8px;align-items:center;padding:3px 6px;font-size:.85em;min-width:0}\
 .bar button{font:inherit;cursor:pointer;color:inherit;border:1px solid var(--SmartThemeBorderColor,#666);border-radius:999px;background:var(--SmartThemeBlurTintColor,#282828);padding:.27em .68em;max-width:100%;white-space:normal}\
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
 footer{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:7px;padding:10px 20px 12px;border-top:1px solid #ffffff15;background:#211e1c}\
 dialog button{padding:6px 11px;max-width:100%;border:1px solid var(--rule);border-radius:8px;background:#2a2521;color:var(--ink);font:inherit;font-size:.91em;white-space:normal;overflow-wrap:anywhere;cursor:pointer}\
 dialog button:hover:not(:disabled){background:#392f27}\
 dialog button:disabled{opacity:.48;cursor:default}\
 button:focus-visible,textarea:focus-visible,input:focus-visible{outline:2px solid #e5b78b;outline-offset:2px}\
 #clear{margin-inline-end:auto;padding-inline:5px;border-color:transparent;background:transparent;color:var(--muted)}\
 dialog .primary{background:var(--accent);border-color:var(--accent);color:#281d13;font-weight:650}\
 dialog .primary:hover:not(:disabled){background:#f8d8ae}\
 @media(max-width:360px){header,.content,footer{padding-inline:12px}footer{gap:5px}dialog button{padding-inline:7px}}\
 </style><div class="bar"><button type="button" id="open" aria-haspopup="dialog">📝 场外小纸条</button><span id="status" class="status" role="status"></span></div>\
 <dialog aria-labelledby="title" aria-describedby="hint"><header><h2 id="title">场外小纸条</h2>\
 <p id="hint">写给正文 AI 的导演要求，保存后随聊天一起发送。</p></header>\
 <div class="content"><textarea id="note" maxlength="2000" aria-label="纸条内容" placeholder="例如：让店员先认出主角，用一句话带出他们以前见过。"></textarea>\
 <label class="repeat"><input id="repeat" type="checkbox"> <span>每轮附带，直到清除</span></label>\
 <p id="warning" class="status" role="status"></p></div>\
 <footer><button type="button" id="clear">清除纸条</button><button type="button" id="cancel">取消</button><button type="button" id="save" class="primary">保存纸条</button></footer></dialog>';
 const $=id=>root.getElementById(id);
 const dialog=root.querySelector('dialog');
 const cap=()=>{const c=ctx();return hooked&&chatScope(c)&&c?.mainApi==='openai';};
 let scope=chatScope(ctx()), editing='';
 function refresh(changed=false){
   const next=chatScope(ctx());
   if(changed&&next!==scope&&dialog.open)dialog.close();
   scope=next;
   const s=scope?counters.get(scope):null;
   $('status').textContent=s?.pending?(s.pending.repeat?'每轮附带':'待下一轮发送'):s?.last||'';
   if(dialog.open){
     $('warning').textContent=cap()?'':'请打开单人角色聊天并使用 Legacy 聊天补全。';
     $('save').disabled=!cap();$('clear').disabled=!s?.pending;
   }
 }
 function mount(){
   const input=document.getElementById('send_textarea');
   const form=input?.closest('form#send_form')||document.getElementById('send_form');
   if(!form?.parentNode) return;
   if(host.parentNode!==form.parentNode || host.nextElementSibling!==form)
     form.before(host);
 }
 $('open').onclick=()=>{
   if(dialog.open)return;
   refresh();editing=scope;
   const p=counters.get(scope)?.pending;
   $('note').value=p?.body||'';
   $('repeat').checked=!!p?.repeat;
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
