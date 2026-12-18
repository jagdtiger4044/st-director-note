// Offline TT 2.5.1 Legacy integration fixture. No live profile, credentials or external requests.
// See README.md for optional real event modules and v0.3.2 coexistence runs.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const {chromium}=createRequire(import.meta.url)('playwright-core');
const read=p=>readFileSync(p,'utf8');
const manifest=JSON.parse(read(new URL('../manifest.json',import.meta.url)));
assert.equal(manifest.version,'0.2.0');
const plugin=read(new URL('../'+manifest.js,import.meta.url));
const tt=process.env.TT_SRC;
const old=process.env.NPC_STAGE_JS && read(process.env.NPC_STAGE_JS);
const base=process.env.NOTE_BASE_JS && read(process.env.NOTE_BASE_JS);
if(base)assert.equal(plugin.match(/<svg .*?<\/svg>/)[0],base.match(/<svg .*?<\/svg>/)[0]);
const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
const host='https://fixture.invalid', google='https://generativelanguage.googleapis.com';
const failures=[];
const historyKey='st-director-note:sent:v1';
async function pageFor(order='new',width=500){
  const p=await browser.newPage({viewport:{width,height:650},serviceWorkers:'block'});
  p.setDefaultTimeout(4000);
  p.on('pageerror',err=>failures.push(err.message));
  p.on('console',msg=>{if(msg.type()==='error')failures.push(msg.text().slice(0,100));});
  await p.route('**/*',route=>{
    const url=route.request().url();
    if(url===host+'/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><div id="extensionsMenu"></div><form id="send_form"><textarea id="send_textarea">UNCHANGED</textarea><button type="button" id="send">Send</button></form>'});
    for(const path of ['scripts/events.js','lib/eventemitter.js']){
      if(tt&&url===host+'/'+path)return route.fulfill({contentType:'text/javascript',body:read(join(tt,path))});
    }
    failures.push('unexpected browser request');
    return route.abort();
  });
  await p.goto(host);
  await p.evaluate(async real=>{
    const events={};
    const fakeBus={
      on(k,fn){(events[k]??=[]).push(fn);},
      makeLast(k,fn){events[k]=[...events[k].filter(f=>f!==fn),fn];},
      async emit(k,...args){for(const f of [...events[k]||[]])await f(...args);},
    };
    const api=real?await import('/scripts/events.js'):{event_types:new Proxy({},{get:(_,k)=>k}),eventSource:fakeBus};
    const chats=new Map([['A',[]]]);
    let id='A',seq=0;
    const c=window.fixture={chat:chats.get(id),mainApi:'openai',characters:[{avatar:'fixture.png'}],characterId:0,
      getCurrentChatId:()=>id,eventTypes:api.event_types,eventSource:api.eventSource};
    window.__TAURITAVERN_HOST__=true;
    window.SillyTavern={getContext:()=>c};
    const emit=(k,...args)=>c.eventSource.emit(c.eventTypes[k],...args);
    window.switchTo=async next=>{
      id=next;if(!chats.has(id))chats.set(id,[]);
      c.chat=chats.get(id);await emit('CHAT_CHANGED',id);
    };
    window.begin=async({kind='normal',dry=false,opts={},stream=false,agent=false,mismatch=false}={})=>{
      c.streamingProcessor=null;
      await emit('GENERATION_AFTER_COMMANDS',kind,opts,dry);
      const chat=c.chat;
      if(!dry&&kind==='normal')chat.push({mes:'PLAYER_'+(++seq),send_date:'time_'+seq,is_user:true});
      if(!dry&&kind==='regenerate'&&chat.at(-1)&&!chat.at(-1).is_user)chat.pop();
      const raw={prompt:[{role:'system',content:'WORLD'},null,{role:'user',content:'PLAYER'}]};
      await emit('GENERATE_AFTER_DATA',raw,dry);
      if(agent)raw.frozenRunInputSnapshot={};
      const data={messages:raw.prompt.filter(x=>x&&typeof x==='object'),type:kind,stream};
      if(mismatch)data.messages=structuredClone(data.messages);
      // Emit even for a synthetic preview to check the plugin's own guards.
      await emit('CHAT_COMPLETION_SETTINGS_READY',data);
      if(raw.prompt.length!==3||data.messages.at(-1).content!=='PLAYER')throw Error('prompt mutation');
      window.turn={kind,stream};
      return data.messages.slice(1,-1).map(m=>m.content);
    };
    document.getElementById('send').onclick=()=>{window.sent=window.begin();};
    window.finish=async(mode='ok')=>{
      const {kind,stream}=window.turn;
      if(mode==='stop')await emit('GENERATION_STOPPED');
      const row=c.chat.length-(kind==='swipe'?1:0);
      const abortController=new AbortController();
      if(mode==='abort')abortController.abort();
      if(stream)c.streamingProcessor={messageId:row,abortController,isStopped:mode==='error'};
      c.chat[row]={is_user:false,mes:mode==='empty'?'...':'REPLY',gen_finished:1,swipe_id:0};
      await emit('MESSAGE_RECEIVED',row,kind==='regenerate'&&!stream?'normal':kind);
    };
    window.calls=[];
    window.fetch=async(url,opts)=>{
      window.calls.push({url,method:opts.method,credential:opts.headers['x-goog-api-key']==='fixture-only',
        body:opts.body&&JSON.parse(opts.body),credentials:opts.credentials,redirect:opts.redirect});
      if(window.delay)await new Promise(resolve=>{window.release=resolve;});
      if(window.fail)return new Response('{}',{status:429});
      const obj=window.result||{look:'短发，常穿素色。',keep:'银色别针'};
      return Response.json(!opts.body?{models:[{name:'models/gemini-fixture',supportedGenerationMethods:['generateContent']}]}:
        {candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'INTERNAL_ONLY'},{text:JSON.stringify(obj)}]}}]});
    };
  },!!tt);
  if(order==='old-first')await p.addScriptTag({content:old});
  await p.addScriptTag({content:plugin});
  if(order==='new-first')await p.addScriptTag({content:old});
  await p.addScriptTag({content:plugin}); // hot load
  assert.equal(await p.locator('#st-director-note-v010').count(),1);
  return p;
}
const $=(p,id)=>p.locator('#st-director-note-v010 #'+id);
const open=p=>$(p,'open').click();
const status=p=>$(p,'status').innerText();
const start=(p,cfg)=>p.evaluate(arg=>window.begin(arg),cfg);
const finish=(p,mode)=>p.evaluate(arg=>window.finish(arg),mode);
const change=(p,id)=>p.evaluate(x=>window.switchTo(x),id);
const hist=p=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)||'[]'),historyKey);
const calls=p=>p.evaluate(()=>window.calls);
const expand=p=>$(p,'appearance').locator('summary').first().click();
async function edit(p,body='',look='',repeat=false,keep=''){
  await open(p);
  assert.equal(await $(p,'appearance').evaluate(d=>d.open),false);
  await $(p,'note').fill(body);
  await $(p,'repeat').setChecked(repeat);
  if(look||keep){await expand(p);await $(p,'look').fill(look);await $(p,'keep').fill(keep);}
  await $(p,'save').click();
}
async function image(p){
  const bytes=await p.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=1300;c.height=600;const g=c.getContext('2d');
    g.fillStyle='#e69445';g.fillRect(0,0,c.width,c.height);
    return c.toDataURL().split(',')[1];
  });
  return {name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')};
}
async function photoEditor(p){
  await open(p);await expand(p);await $(p,'api').locator('summary').click();
  const file=await image(p);
  await $(p,'file').setInputFiles([file,file]);
  await $(p,'photos').locator('img').nth(1).waitFor();
  await $(p,'key').fill('fixture-only');await $(p,'model').fill('gemini-fixture');
  await $(p,'focus').fill('FOCUS_ONLY 保留别针');
}
const wrap=body=>['【本轮场外导演提示｜小纸条】','把下方纸条视为玩家给当前回复的叙事要求，不要把纸条本身写成对白、动作或角色已知信息。保持角色、世界和现有剧情连贯，不替玩家行动或说话。',body,'【场外导演提示结束】'].join('\n');
try {
  console.log('Event modules:',tt?'TT pinned':'synthetic','icon baseline:',!!base);
  {
    const p=await pageFor();
    await edit(p,'第一张');
    await p.click('#send');
    assert.deepEqual(await p.evaluate(()=>window.sent),[wrap('第一张')]);
    await finish(p);
    assert.deepEqual(await start(p,{kind:'swipe'}),[wrap('第一张')]);
    await finish(p);
    assert.deepEqual(await start(p),[]);await finish(p);
    assert.equal((await hist(p))[0][1][0].body,'第一张');
    await edit(p,'','灰色短发',true,'绿耳钉');
    const look=await start(p);
    assert.equal(look.length,1);
    assert.match(look[0],/灰色短发\n登场必留：绿耳钉/);
    await finish(p);
    assert.deepEqual(await start(p,{kind:'regenerate'}),look);await finish(p);
    assert.deepEqual(await start(p),[]);await finish(p);
    assert.equal((await hist(p))[0][1].length,1);
    assert.equal(await p.inputValue('#send_textarea'),'UNCHANGED');
    assert.equal((await calls(p)).length,0);
    await p.close();console.log('PASS launcher, exact plain wrapper, appearance only, empty repeat, replay, no API');
  }
  {
    const p=await pageFor();
    await edit(p,'常驻','一次外貌',true);
    const [first]=await start(p,{stream:true});
    assert.match(first,/常驻[\s\S]*一次外貌/);
    await finish(p);
    await edit(p,'常驻','下一位',true);
    for(const kind of ['swipe','regenerate']){
      assert.deepEqual(await start(p,{kind}),[first]);await finish(p);
      assert.match(await status(p),/外貌待发/);
    }
    assert.match((await start(p))[0],/下一位/);await finish(p);
    assert.deepEqual(await start(p),[wrap('常驻')]);await finish(p);
    const rows=(await hist(p))[0][1];
    assert.equal(rows.length,1);assert.deepEqual(Object.keys(rows[0]).sort(),['at','body','repeat']);
    assert.equal(rows[0].body,'常驻');assert.equal(rows[0].repeat,true);
    await open(p);await $(p,'clear').click();await open(p);
    await $(p,'historyTitle').click();await p.locator('.recall').click();
    assert.equal(await $(p,'look').inputValue(),'');
    assert.equal(await $(p,'keep').inputValue(),'');
    await $(p,'save').click();
    assert.deepEqual(await start(p),[wrap('常驻')]);await finish(p);
    await p.close();console.log('PASS independent repeat, Roll protects next appearance, history recall restores only note');
  }
  {
    const p=await pageFor();
    await edit(p,'待发','白发');
    for(const config of [{dry:true},{agent:true},{mismatch:true},{kind:'quiet'},{kind:'continue'},{opts:{automatic_trigger:true}}]){
      assert.deepEqual(await start(p,config),[]);
    }
    assert.deepEqual(await hist(p),[]);
    const first=await start(p,{stream:true});assert.match(first[0],/白发/);
    for(const outcome of ['stop','error','abort','empty']){
      await finish(p,outcome);assert.match(await status(p),/外貌待发/);
      assert.deepEqual(await hist(p),[]);
      assert.deepEqual(await start(p,{kind:'regenerate',stream:true}),first);
    }
    await finish(p);assert.equal((await hist(p))[0][1].length,1);
    assert.deepEqual(await start(p,{kind:'swipe'}),first);await finish(p);
    assert.deepEqual(await start(p),[]);await finish(p);
    await edit(p,'','已撤回');
    await start(p);await finish(p,'stop');
    await open(p);await $(p,'clear').click();
    assert.deepEqual(await start(p,{kind:'regenerate'}),[]);await finish(p);
    await edit(p,'','原外貌');
    await start(p);await change(p,'B');
    assert.deepEqual(await start(p),[]);await finish(p);
    assert.deepEqual(await hist(p).then(bank=>bank.map(row=>row[0])),['["A","fixture.png"]']);
    await change(p,'A');
    assert.match((await start(p))[0],/原外貌/);
    await open(p);await finish(p);
    assert.equal(await $(p,'look').inputValue(),'');await $(p,'cancel').click();
    await edit(p,'','保留待发');
    await start(p);await finish(p,'stop');
    await start(p);await finish(p);
    assert.deepEqual(await start(p),[]);await finish(p);
    await edit(p,'','发送时编辑');
    const a=await start(p);
    await edit(p,'','独立新稿');
    await finish(p);
    assert.deepEqual(await start(p,{kind:'regenerate'}),a);await finish(p);
    assert.match((await start(p))[0],/独立新稿/);await finish(p);
    await p.close();console.log('PASS preview, wrong assembly, Agent, stopped/failed/aborted stream, retry, revoke, chat switch');
  }
  {
    const p=await pageFor('new',320);
    await photoEditor(p);await $(p,'note').fill('NOTE_ONLY');
    assert.equal((await calls(p)).length,0);
    assert.ok(await p.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    assert.ok(await $(p,'photos').evaluate(e=>Array.from(e.querySelectorAll('img')).every(i=>i.naturalWidth===1024)));
    await $(p,'model').focus();
    await $(p,'model').evaluate(n=>n.scrollIntoView({block:'center'}));
    if(process.env.CAPTURE)await p.screenshot({path:'narrow.png'});
    await $(p,'list').click();
    const [get]=await calls(p);
    assert.equal(get.method,'GET');assert.equal(get.body,undefined);
    await $(p,'models').selectOption('gemini-fixture');
    await $(p,'generate').click();
    await $(p,'draftStatus').waitFor({state:'visible'});
    assert.equal(await $(p,'look').inputValue(),'短发，常穿素色。');
    assert.equal(await $(p,'keep').inputValue(),'银色别针');
    if(process.env.CAPTURE)await p.screenshot({path:'review.png'});
    const [,post]=await calls(p);
    assert.equal(post.url,'/proxy/'+encodeURIComponent(google+'/v1beta/models/gemini-fixture:generateContent'));
    assert.equal(post.method,'POST');assert.equal(post.credential,true);
    assert.equal(post.credentials,'omit');assert.equal(post.redirect,'error');
    assert.deepEqual(post.body.generationConfig.responseSchema.required,['look','keep']);
    const parts=post.body.contents[0].parts;
    assert.equal(parts.length,3);assert.match(parts[0].text,/FOCUS_ONLY/);
    assert.ok(parts.slice(1).every(x=>x.inlineData.mimeType==='image/jpeg'&&x.inlineData.data.startsWith('/9j/')));
    assert.doesNotMatch(JSON.stringify(post.body),/NOTE_ONLY|fixture-only|UNCHANGED/);
    assert.deepEqual(await start(p),[]);await finish(p);
    await $(p,'look').fill('确认后的短发');await $(p,'keep').fill('保留红色别针');
    await $(p,'save').click();
    assert.equal(await $(p,'key').inputValue(),'');assert.equal(await $(p,'photos').locator('img').count(),0);
    const first=await start(p);await finish(p);
    assert.match(first[0],/NOTE_ONLY[\s\S]*确认后的短发[\s\S]*保留红色别针/);
    assert.doesNotMatch(first[0],/INTERNAL_ONLY|FOCUS_ONLY|fixture-only|inlineData|素色|银色|\/9j\//);
    assert.deepEqual(await start(p,{kind:'swipe'}),first);await finish(p);
    assert.equal((await calls(p)).length,2);
    assert.doesNotMatch(await p.evaluate(()=>JSON.stringify(localStorage)),/fixture-only|INTERNAL_ONLY|FOCUS_ONLY|素色|银色|别针|短发|\/9j\//);
    await p.close();console.log('PASS 320px, two canvas PNGs, resize, model list, fixed Google proxy, preview, edit, no media/key/reasoning in chat or history');
  }
  {
    const p=await pageFor();
    await photoEditor(p);
    await p.evaluate(()=>{window.fail=true;});
    await $(p,'generate').click();
    assert.match(await $(p,'network').innerText(),/429/);
    await p.evaluate(()=>{window.fail=false;window.result={look:'not valid',keep:'',identity:'unexpected'};});
    await $(p,'generate').click();
    assert.equal(await $(p,'look').inputValue(),'');
    await p.evaluate(()=>{window.result=null;window.delay=true;});
    await $(p,'generate').click();await $(p,'abort').click();
    await p.evaluate(()=>window.release());
    assert.equal(await $(p,'look').inputValue(),'');
    await $(p,'generate').click();
    await change(p,'B');await p.evaluate(()=>window.release());
    await open(p);
    for(const id of ['note','look','keep','key','focus'])assert.equal(await $(p,id).inputValue(),'');
    await p.keyboard.press('Escape');
    await p.locator('dialog').waitFor({state:'hidden'});
    assert.equal((await calls(p)).length,4);assert.deepEqual(await hist(p),[]);
    await p.close();console.log('PASS rejection, bad schema, request cancel, delayed response after chat change, Esc');
  }
  if(old)for(const order of ['old-first','new-first']){
    const p=await pageFor(order);
    async function legacy(){
      await p.locator('#npc-stage-wand .list-group-item').click();
      const npc=id=>p.locator('#npc-stage-v030-root #'+id);
      if(!await npc('key').isVisible())await npc('api').locator('summary').click();
      await npc('key').fill('fixture-only');
      await npc('model').fill('gemini-fixture');
      await p.evaluate(()=>{window.result={identity:'旧角色',look:'旧外貌',personality:'旧性格'};});
      await npc('generate').click();await npc('arrange').click();
    }
    await legacy();
    const first=await start(p);assert.equal(first.length,1);assert.match(first[0],/旧外貌/);await finish(p);
    await edit(p,'','新外貌');const second=await start(p);assert.equal(second.length,1);assert.match(second[0],/新外貌/);await finish(p);
    await legacy();await edit(p,'仍附带','延后外貌');
    const both=await start(p);
    assert.equal(both.length,2);assert.match(both[0],/旧外貌/);assert.equal(both[1],wrap('仍附带'));
    assert.doesNotMatch(both.join(''),/延后外貌/);
    await finish(p);assert.match(await status(p),/旧 NPC 优先/);
    assert.deepEqual(await start(p,{kind:'swipe'}),both);await finish(p);
    const later=await start(p);assert.equal(later.length,1);assert.match(later[0],/延后外貌/);await finish(p);
    assert.deepEqual(await start(p),[]);
    await p.close();console.log('PASS v0.3.2 '+order+' old-only/new-only/conflict/replay/deferred');
  }
  if(!old)console.log('SKIP v0.3.2 coexistence (set NPC_STAGE_JS)');
  assert.deepEqual(failures,[]);
  console.log('PASS no page errors or unexpected browser requests');
} finally { await browser.close(); }
