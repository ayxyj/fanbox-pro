'use strict';
const { Terminal } = require('@xterm/headless');
const { createHash } = require('crypto');
const { parseMenu: parseTerminalMenu, customOption, inlineEditor } = require('../public/terminal-question');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const { isTerminalReply: reply } = require('./terminal-protocol');
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
const QUESTION_HANDOFF_TIMEOUT = 3500;
// Relative ages repaint continuously; title and non-clock metadata identify a
// visible resume entry. Ambiguous entries are rejected before sending keys.
const sessionKey = option => hash({label:option.label,description:(option.description||'').replace(/\b(?:\d+\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago|just now|yesterday|today)\b/ig,'').replace(/\s+/g,' ').trim()});
const compatibleResume = (oldMenu,newMenu) => {
 if(oldMenu.kind!=='resume'||newMenu.kind!=='resume'||!oldMenu.options.length)return false;
 const oldKeys=oldMenu.options.map(sessionKey),newKeys=newMenu.options.map(sessionKey);
 return new Set(oldKeys).size===oldKeys.length&&oldKeys.some(k=>newKeys.filter(next=>next===k).length===1);
};
const menuKey = menu => menu && hash({kind:menu.kind,question:menu.question,options:menu.options.map(o=>menu.kind==='resume'?sessionKey(o):o.label.replace(/^(?:\[[ x]\]|[☐☑☒✓✔])\s*/i,''))});
function parseMenu(lines){return parseTerminalMenu(lines,hash);}
class NativeInteraction {
 constructor({target,ask,name='claude',notify=()=>{},onMenu=()=>{},onDismiss=()=>{},onIdle=()=>{},acceptMenu=()=>true,settle=400,keyDelay=100,ackTimeout=3000,confirmDelay=200}){
  Object.assign(this,{target,ask,name,notify,onMenu,onDismiss,onIdle,acceptMenu,settle,keyDelay,ackTimeout,confirmDelay});this.revision=0;this.closed=false;this.lastFingerprint=null;this.followUpUntil=0;
  // The renderer is the authoritative question reader. Do not maintain a second
  // headless buffer: xterm 5.5 reflow can corrupt it on resolution changes.
  if(!target.readQuestion){const size=target.size?.()||{};this.screen=new Terminal({cols:size.cols||80,rows:size.rows||24,scrollback:0,allowProposedApi:true});}
 }
 lines(){if(!this.screen)return [];const b=this.screen.buffer.active;return Array.from({length:this.screen.rows},(_,i)=>b.getLine(b.baseY+i)?.translateToString(true)||'');}
 output(text){if(this.closed)return;if(!this.maxTimer)this.maxTimer=setTimeout(()=>{this.maxTimer=null;this.refresh();},1000);clearTimeout(this.timer);const settled=()=>{if(this.closed)return;clearTimeout(this.timer);this.timer=setTimeout(()=>this.refresh(),this.settle);};if(this.screen)this.screen.write(text,settled);else settled();}
 resize(cols,rows){if(this.closed)return;if(this.current?.menu.kind!=='resume'||this.current.processing)this.invalidate();this.lastFingerprint=null;this.revision++;this.screen?.resize(cols,rows);clearTimeout(this.timer);this.timer=setTimeout(()=>this.refresh(),this.settle);}
 input(text){if(reply(text||''))return;const menu=this.menu();if(text==='\r'&&menu&&customOption(menu.options[menu.selected]?.label||''))this.customContext=menu.question;this.revision++;this.invalidate();this.submittedKey=null;this.lastFingerprint=null;this.followUpUntil=0;clearTimeout(this.timer);}
 invalidate(){if(this.current){const entry=this.current;this.current=null;this.lastFingerprint=null;entry.controller.abort();}}
 retry(){if(this.closed||this.current?.processing)return false;this.invalidate();this.submittedKey=null;this.lastFingerprint=null;if(this.target.readQuestion)return (async()=>{if(this.refreshing)await this.refreshing;await this.refresh();return !this.readError&&!!this.current;})();this.refresh();return !!this.current;}
 menu(){if(this.target.readQuestion)return this.observedMenu||null;const lines=this.lines();let menu=parseMenu(lines);
  if(!menu&&this.customContext&&lines.some(l=>/enter.*submit/i.test(l))){menu={kind:'input',question:this.customContext,options:[],selected:0,multi:false,footer:lines.at(-1)};menu.fingerprint=hash(menu);}return menu;
 }
 async readQuestion(){
  const data=await this.target.readQuestion(this.customContext);
  if(this.closed)return;
  if(!data||typeof data.idle!=='boolean'||!Object.hasOwn(data,'menu'))throw Error('Question reader unavailable');
  const menu=require('./terminal-question').cleanQuestion(data?.menu);
  this.observedMenu=menu&&this.acceptMenu(menu)?{...menu,fingerprint:hash(menu)}:null;this.observedIdle=data?.idle===true;this.readError=false;
 }
 scheduleQuestionRefresh(){
  const followUp = !this.current && Date.now() < this.followUpUntil;
  if (this.closed || (!this.refreshAgain && !followUp)) return;
  this.refreshAgain = false;
  clearTimeout(this.timer);
  this.timer = setTimeout(() => this.refresh(), this.settle);
 }
 refresh(){
  if(this.closed||this.current?.processing)return;
  if(!this.target.readQuestion){this.refreshCurrent();this.scheduleQuestionRefresh();return;}
  if(this.refreshing){this.refreshAgain=true;return this.refreshing;}
  const revision=this.revision;
  this.refreshing=this.readQuestion().then(()=>{if(this.closed)return;if(revision===this.revision)this.refreshCurrent();else this.refreshAgain=true;}).catch(()=>{if(!this.closed){this.readError=true;this.invalidate();this.lastFingerprint=null;}}).finally(()=>{this.refreshing=null;this.scheduleQuestionRefresh();});
  return this.refreshing;
 }
 refreshCurrent(){
  clearTimeout(this.maxTimer);this.maxTimer=null;
  if(this.closed||this.current?.processing)return;const lines=this.lines(),menu=this.menu();
  // TUIs often clear first and repaint the same menu in the next output chunk.
  // Dismiss only after a sustained disappearance; apply() still checks the live
  // screen before sending keys while this grace period is active.
  if(!menu&&this.current){this.missingSince ||= Date.now();const grace=this.current.menu.kind==='resume'?1500:100,remaining=Math.max(grace,this.settle)-(Date.now()-this.missingSince);if(remaining>0){clearTimeout(this.timer);this.timer=setTimeout(()=>this.refresh(),remaining);return;}}
  this.missingSince=null;
  if(!menu){
   const idle=this.target.readQuestion?this.observedIdle:require('../public/terminal-question').terminalIdle(lines,this.screen.buffer.active.cursorY);
   // A single blank or idle-looking frame can precede a repaint of the old
   // menu. The submission check releases its key on confirmed idle.
   if(Date.now()>=this.followUpUntil)this.submittedKey=null;
   if(idle)this.customContext=null;
   this.onDismiss();this.invalidate();this.lastFingerprint=null;if(idle)this.onIdle();return;
  }
  this.onMenu(menu);
  if(menu.draft){this.invalidate();return;}
  // Repainting or moving the visible rows does not introduce the next question.
  // Keep one live card; apply() still validates the latest screen before typing.
  if(this.current){if(compatibleResume(this.current.menu,menu))return;if(menuKey(this.current.menu)===menuKey(menu)){this.current.menu=menu;return;}this.invalidate();}
  if(menuKey(menu)===this.submittedKey)return;
  this.submittedKey=null;
  if(this.current||menu.fingerprint===this.lastFingerprint)return;
  this.followUpUntil=0;
  this.lastFingerprint=menu.fingerprint;const controller=new AbortController(),entry={controller,menu};this.current=entry;
  const options=(menu.kind==='input'?[]:menu.options).map(o=>({label:o.label,description:o.description}));
  if(menu.kind==='resume')options.push({label:'〔终端下一屏〕'},{label:'〔终端上一屏〕'});
  const q={title:this.name+(menu.kind==='resume'?' 历史会话选择':' 等待处理'),question:menu.question,options,multiSelect:menu.multi,nativeMenu:true,fixedOptions:true,searchable:menu.kind==='resume',nativeText:menu.kind==='input',selectedIndices:menu.options.flatMap((o,i)=>o.checked?[i]:[])};
  Promise.resolve().then(()=>this.ask(q,controller.signal)).then(answer=>{
   if(!answer){if(this.current===entry){this.current=null;this.notify('终端仍在等待处理。问题已过期或发送未完成，可发送 /retry 重新获取当前问题，也可在本机处理。');}return;}
   return this.apply(entry,answer);
  }).catch(()=>{if(this.current===entry){this.current=null;this.notify('交互转发未完成，可发送 /retry 重试当前问题。');}});
 }
 async apply(entry,answer){
  if(!answer||this.closed||entry.controller.signal.aborted||this.current!==entry)return;
  if(entry.menu.kind==='resume')return this.applyResume(entry,answer);
  entry.processing=true;
  const revision=this.revision,menu=entry.menu,key=menuKey(menu),steps=[];
  let submitted=false,confirmedIdle=false,openedEditor=false;
  const live=()=>!this.closed&&!entry.controller.signal.aborted&&this.current===entry&&revision===this.revision&&this.target.validateIdentity?.()!==false;
  const flush=()=>this.target.readQuestion?this.readQuestion():new Promise(resolve=>this.screen.write('',resolve));
  const waitFor=async test=>{const end=Date.now()+this.ackTimeout;do{if(!live())return false;await flush();if(test(this.menu()))return true;await delay(this.keyDelay);}while(Date.now()<end);return false;};
  const editorAt=(next,index)=>next?.kind==='input'&&inlineEditor(next.footer)&&next.selected===index&&
   customOption(menu.options[index]?.label||'')&&menuKey({...next,kind:menu.kind})===key;
  const focusedAt=(next,index)=>next?.selected===index&&(menuKey(next)===key||editorAt(next,index));
  const inlineText=menu.kind==='input'&&inlineEditor(menu.footer);
  const hasDraft=actual=>menuKey(actual)===key&&actual.selected===menu.selected&&actual.draft===true;
  let navigation=false;
  if(answer.cancel){steps.push({key:'\x1b'});this.customContext=null;}
  else if(menu.kind==='input'&&typeof answer.text==='string'){const text=answer.text.replace(/\r\n?/g,'\n');if(!text.trim()||text.length>4000||/[\x00-\x08\x0b-\x1f\x7f]/.test(text))throw Error('Invalid answer');steps.push({key:'\x1b[200~'+text+'\x1b[201~'},{key:'\r'});}
  else if(answer.search!==undefined && menu.kind==='resume'){
   const value=String(answer.search);if(!value||value.length>200||/[\x00-\x1f\x7f]/.test(value))throw Error('Invalid search');
   steps.push({key:'\x15'},{key:value});navigation=true;
  }else{
   const ids=answer.indices;if(!Array.isArray(ids)||!ids.length||ids.some(i=>!Number.isInteger(i)||i<0||i>=menu.options.length+(menu.kind==='resume'?2:0)))throw Error('Invalid selection');
   let selected=menu.selected;
   const move=i=>{while(selected!==i){const delta=i>selected?1:-1;selected+=delta;steps.push({key:delta>0?'\x1b[B':'\x1b[A',selected});}};
   if(menu.kind==='resume'&&ids.length===1&&ids[0]>=menu.options.length){for(let i=0;i<Math.max(1,menu.options.length);i++)steps.push({key:ids[0]===menu.options.length?'\x1b[B':'\x1b[A'});navigation=true;}
   else if(menu.multi){const desired=new Set(ids);
    for(let i=0;i<menu.options.length;i++){if(!!menu.options[i].checked===desired.has(i))continue;move(i);steps.push({key:' ',checked:i,value:desired.has(i)});}steps.push({key:'\r',selected,desired});
   }else{
    if(ids.length!==1)throw Error('Invalid selection');if(customOption(menu.options[ids[0]].label))this.customContext=menu.question;move(ids[0]);steps.push({key:'\r',selected});
   }
  }
  try {
   await flush();if(!live())return;if(this.target.validate&&!await this.target.validate())throw Error('Terminal changed');
   await flush();if(!live()||this.menu()?.fingerprint!==menu.fingerprint)throw Error('Menu changed');
   for(const step of steps){
    if(!live())return;
    if(step.key==='\r' && step.selected!==undefined && !await waitFor(m=>focusedAt(m,step.selected)))throw Error('Focus not acknowledged');
    const submittingInlineText=step.key==='\r'&&inlineText;
    if(submittingInlineText&&!await waitFor(hasDraft))throw Error('Text draft not acknowledged');
    if(step.key==='\r' && this.target.validate && !await this.target.validate())throw Error('Terminal changed');
    if(step.key==='\r' && step.selected!==undefined){
     await flush(); if(!live())return;
     const actual=this.menu();
     if(!focusedAt(actual,step.selected))throw Error('Menu changed before confirmation');
     // Claude's built-in editor opens as soon as it receives focus. Enter
     // here would submit an empty answer and can dismiss the entire question.
     if(editorAt(actual,step.selected)){openedEditor=true;break;}
     if(step.desired&&actual.options.some((o,i)=>!!o.checked!==step.desired.has(i)))throw Error('Selection changed before confirmation');
    }
    if(submittingInlineText){
     await flush();
     if(!hasDraft(this.menu()))throw Error('Text editor changed before confirmation');
    }
    if(step.checked!==undefined && this.menu()?.kind==='input')throw Error('Text editor requires a text answer');
    if(!live())return;
    this.target.input(step.key);
    if(step.key==='\r'||step.key==='\x1b')submitted=true;
    await delay(this.keyDelay);
    if(step.selected!==undefined && step.key!=='\r' && !await waitFor(m=>focusedAt(m,step.selected)))throw Error('Navigation not acknowledged');
    if(step.checked!==undefined && !await waitFor(m=>menuKey(m)===key&&!!m.options[step.checked].checked===step.value))throw Error('Toggle not acknowledged');
   }
   if(openedEditor)return;
   // A clear-screen repaint is not an acknowledgement: the original menu may
   // return on the following chunk. Require a sustained transition first.
   let differentSince=0,idleSince=0;
   const changed=await waitFor(next=>{
    const now=Date.now();
    const idle=!next&&(this.target.readQuestion?this.observedIdle:require('../public/terminal-question').terminalIdle(this.lines(),this.screen.buffer.active.cursorY));
    idleSince=idle?(idleSince||now):0;
    confirmedIdle=!!idleSince&&now-idleSince>=this.confirmDelay;
    if(menuKey(next)===key){differentSince=0;return false;}
    differentSince ||= now;
    return now-differentSince>=this.confirmDelay;
   });
   if(!live())return;
   this.notify(changed?(navigation?'终端列表已更新，请查看新选项。':answer.cancel?'终端已离开原问题，取消已生效。':menu.kind==='input'?'文字回答已提交，终端已离开原问题。':'已确认终端离开原问题，选择已生效。'):'已发送按键，但终端仍停留在原问题，尚未确认生效。请发送 /retry 重试，或在本机处理。');
  }catch{if(live())this.notify('终端尚未确认选择生效，已停止继续输入。请发送 /retry 重试，或在本机处理。');}
  finally{
   if(this.current===entry){
    if(menu.kind==='input'&&submitted)this.customContext=null;
    this.submittedKey=confirmedIdle?null:key;
    this.invalidate();this.lastFingerprint=confirmedIdle?null:menu.fingerprint;
    // The next screen may be stable already. Keep looking briefly even if
    // the first renderer read fails, is blank, or still shows the old menu.
    if(submitted||openedEditor)this.followUpUntil=Date.now()+QUESTION_HANDOFF_TIMEOUT;
    this.refresh();
   }
  }
 }
 async applyResume(entry,answer){
  entry.processing=true;
  const revision=this.revision,original=entry.menu,key=menuKey(original);
  const live=()=>!this.closed&&!entry.controller.signal.aborted&&this.current===entry&&this.revision===revision;
  const flush=()=>this.target.readQuestion?this.readQuestion():new Promise(resolve=>this.screen.write('',resolve));
  const waitFor=async test=>{const until=Date.now()+this.ackTimeout;do{if(!live())return false;await flush();if(test(this.menu()))return true;await delay(this.keyDelay);}while(Date.now()<until);return false;};
  const validate=async(full=false)=>{if(!live())throw Error('会话已失效');if(this.target.validateIdentity&&!this.target.validateIdentity())throw Error('终端已变化');if(this.target.validate&&(full||!this.target.validateIdentity)&&!await this.target.validate())throw Error('终端已变化');if(!live())throw Error('会话已失效');};
  const keys=m=>m?.kind==='resume'?m.options.map(sessionKey):[];
  let navigation=false,changed=false;
  try{
   if(Array.isArray(answer.indices)&&answer.indices.length===1&&Number.isInteger(answer.indices[0])&&original.options[answer.indices[0]])this.notify('已收到会话选择，正在核对终端焦点；恢复结果会另行通知。');
   await validate(true);await flush();if(!live())return;
   if(this.menu()?.kind!=='resume')throw Error('当前会话列表已关闭');
   if(answer.cancel){this.target.input('\x1b');}
   else if(answer.search!==undefined){
    const value=String(answer.search);if(!value||value.length>200||/[\x00-\x1f\x7f]/.test(value))throw Error('搜索内容无效');
    this.target.input('\x15');await delay(this.keyDelay);await validate();await flush();if(this.menu()?.kind!=='resume')throw Error('会话列表已变化');this.target.input(value);navigation=true;
   }else{
    const ids=answer.indices;if(!Array.isArray(ids)||ids.length!==1||!Number.isInteger(ids[0])||ids[0]<0||ids[0]>=original.options.length+2)throw Error('会话选项无效');
    if(ids[0]>=original.options.length){
     navigation=true;const direction=ids[0]===original.options.length?'\x1b[B':'\x1b[A';
     for(let i=0;i<Math.max(1,original.options.length);i++){await validate();await flush();if(this.menu()?.kind!=='resume')throw Error('会话列表已关闭');this.target.input(direction);await delay(this.keyDelay);}
    }else{
     const target=sessionKey(original.options[ids[0]]);
     if(keys(original).filter(k=>k===target).length!==1)throw Error('重名会话信息相同，无法确定目标；请搜索缩小范围或在本机选择');
     let confirmed=false;
     for(let step=0;step<200;step++){
      await validate();await flush();if(!live())return;
      const current=this.menu(),list=keys(current),matches=list.flatMap((k,i)=>k===target?[i]:[]);
      if(current?.kind!=='resume'||matches.length!==1)throw Error('当前列表无法定位所选会话，请查看新卡片或 /retry');
      const index=matches[0],focus=current.selected;if(focus<0||!current.options[focus])throw Error('会话焦点无效');
      if(index===focus){
       // Process validation may take time. Re-read the actual focused session
       // immediately before the one Enter; never trust an old row number.
       await validate(true);await flush();if(!live())return;
       const check=this.menu(),checkKeys=keys(check);
       if(check?.kind!=='resume'||checkKeys.filter(k=>k===target).length!==1)throw Error('会话列表已变化');
       if(checkKeys[check.selected]!==target)continue;
       this.target.input('\r');confirmed=true;break;
      }
      const before=list[focus],direction=index>focus?'\x1b[B':'\x1b[A';this.target.input(direction);await delay(this.keyDelay);
      if(!await waitFor(m=>m?.kind==='resume'&&keys(m).filter(k=>k===target).length===1&&sessionKey(m.options[m.selected]||{label:''})!==before))throw Error('终端未确认焦点移动');
     }
     if(!confirmed)throw Error('会话焦点定位次数过多');
    }
   }
   let since=0;
   changed=await waitFor(m=>{const different=navigation?menuKey(m)!==key||m?.selected!==original.selected:m?.kind!=='resume';if(!different){since=0;return false;}since ||= Date.now();return Date.now()-since>=this.confirmDelay;});
   if(live())this.notify(navigation?'已向终端发送列表导航，请查看当前选项。':changed?(answer.cancel?'终端已离开会话列表，取消已生效。':'终端已离开会话列表，正在等待 CLI 的恢复确认。'):'已发送确认，但终端仍停留在会话列表，请 /retry 重新读取；未重复发送回车。');
  }catch(error){if(live())this.notify('会话选择未完成，已停止继续输入：'+error.message+'。');}
  finally{if(this.current===entry){this.submittedKey=navigation?null:key;this.invalidate();this.lastFingerprint=navigation?null:original.fingerprint;this.refresh();}else if(!this.closed&&this.revision!==revision)this.notify('本机已操作或终端尺寸已变化，已停止继续输入；请核对终端会话或 /retry 重新读取。');}
 }
 close(){this.closed=true;clearTimeout(this.maxTimer);clearTimeout(this.timer);this.invalidate();this.screen?.dispose();}
}
module.exports={NativeInteraction,parseMenu,isTerminalReply:reply};
