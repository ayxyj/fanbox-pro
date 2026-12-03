'use strict';
const { randomBytes } = require('crypto');
module.exports = {
  async askCLIQuestions(route, questions, signal) {
    if (!Array.isArray(questions) || !questions.length || questions.length > 4) return null;
    const answers = {};
    for (const q of questions) {
      if (!this.valid(route) || signal.aborted) return null;
      if (typeof q.question !== 'string' || !Array.isArray(q.options) || q.options.length > 4 || q.options.some(o => typeof o.label !== 'string')) return null;
      const answer = await this.askCLIQuestion(route, q, signal, Date.now()+240000);
      if (answer === null) return null;
      answers[q.question] = answer;
    }
    return answers;
  },
  askCLIQuestion(route, q, signal, deadline) {
    this.questions ||= new Map();
    const token = randomBytes(6).toString('hex');
    return new Promise(resolve => {
      const entry = { token, route, userid: route.userid, q, selected: new Set(q.nativeMenu ? q.selectedIndices || [] : []), busy: false, page: 0, delivered: false };
      let settled = false;
      const abort = () => finish(null);
      const finish = answer => { if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort); this.questions.delete(token); if(q.nativeMenu && signal.aborted && entry.delivered && this.valid(route))this.say(route,'终端问题已变化或已在本机处理，原卡片失效。').catch(()=>{}); resolve(this.valid(route) && !signal.aborted ? answer : null); };
      const timer = setTimeout(abort, Math.max(1, deadline - Date.now()));
      entry.finish = finish; this.questions.set(token, entry); signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) return abort();
      // Serialize outbound details/card pairs per terminal. An obsolete queued
      // question must never be sent after a newer screen has replaced it.
      this.questionDeliveries ||= new WeakMap();
      const previous=this.questionDeliveries.get(route)||Promise.resolve();
      const delivery=previous.catch(()=>{}).then(async () => {
        if(settled || signal.aborted || !this.valid(route))return abort();
        const details = q.options.map((o,i) => `${i+1}. ${o.label}\n${o.description || ''}`).join('\n\n');
        const mode = q.nativeText || !q.options.length ? '文字输入' : q.multiSelect ? '多选' : '单选';
        const guide = mode === '文字输入'
          ? '请直接回复文字内容（支持换行，最多 4000 字符）。'
          : q.multiSelect
            ? '点击选项可勾选/取消，最后点击“提交选择”；也可直接回复完整的选择编号，如：1 3 或 1,3（会立即提交，以本次编号替换卡片勾选）。至少选择一项。'
            : q.fixedOptions ? '点击选项或回复编号。需要填文字时，请选择终端自带的输入项（如 Type something.），等收到文字输入提示再回复。' : '点击选项、回复编号，或直接回复自定义内容。';
        await this.say(route, `${q.title || 'Claude 提问'} · ${mode}\n会话 #${route.number} · ${route.project}\n\n${q.question}\n\n${details}\n\n${guide}\n${q.nativeMenu ? '回复“取消”可退出当前问题。终端与企业微信同步，本机操作后旧问题可能失效。' : ''}${q.searchable ? '\n回复“搜索 关键词”筛选历史会话。' : ''}\n多个问题并存时请指定回答：/回答 ${token} 您的答案\n4 分钟内有效。`);
        entry.delivered = true;
        if (settled || signal.aborted || !this.valid(route)) return abort();
        try { await this.client.sendMessage(route.userid, { msgtype: 'template_card', template_card: this.questionCard(entry) }); }
        catch { if(!settled)await this.say(route,`选项卡片发送失败，请直接按上方提示回复，或发送 /回答 ${token} 您的答案。`); }
      }).catch(() => finish(null));
      this.questionDeliveries.set(route,delivery);
    });
  },
  questionCard(entry, ended = false) {
    const { token, q, selected } = entry;
    if (q.nativeMenu) return this.nativeQuestionCard(entry, ended);
    const key = action => `question:${token}:${action}`;
    return { card_type: 'button_interaction', task_id: 'question_' + token,
      main_title: { title: ended ? '回答已提交或问题已取消' : (q.title || 'Claude 提问'), desc: q.question.slice(0,120) },
      sub_title_text: '会话 #' + entry.route.number + ' · ' + entry.route.project,
      button_list: ended ? [{text:'已处理',key:key('done'),style:4}] : [
        ...q.options.map((o,i) => ({text: `${selected.has(i) ? '✓ ' : ''}${i+1}. ${o.label}`.slice(0,20),key:key(String(i)),style:selected.has(i)?1:2})),
        ...(q.fixedOptions && !q.multiSelect ? [] : [{text:q.multiSelect?'提交选择':'自定义回答',key:key(q.multiSelect?'done':'custom'),style:1}]),
        {text:'取消问题',key:key('cancel'),style:2}
      ] };
  },
  nativeQuestionCard(entry, ended=false) {
    const {token,q,page,selected}=entry,key=a=>'question:'+token+':'+a;
    const count=Math.max(1,Math.ceil(q.options.length/2)),buttons=q.options.slice(page*2,page*2+2).map((o,j)=>{const i=page*2+j;return {text:((selected.has(i)?'✓ ':'')+(i+1)+'. '+o.label).slice(0,20),key:key(i),style:selected.has(i)?1:2};});
    if(page>0)buttons.push({text:'上一组选项',key:key('prev'),style:2});
    if(page+1<count)buttons.push({text:'下一组选项',key:key('next'),style:2});
    if(q.nativeText)buttons.push({text:'填写回答',key:key('custom'),style:1});
    if(q.multiSelect)buttons.push({text:'提交选择',key:key('done'),style:1});
    buttons.push({text:'取消',key:key('cancel'),style:2});
    return {card_type:'button_interaction',task_id:'question_'+token,main_title:{title:ended?'已提交或已失效':q.title,desc:q.question.slice(0,120)},sub_title_text:'会话 #'+entry.route.number+' · '+entry.route.project+' · '+(page+1)+'/'+count,button_list:ended?[{text:'已处理',key:key('done'),style:4}]:buttons};
  },
  async questionEvent(frame, event, userid) {
    const match = /^question:([a-f0-9]{12}):(\d+|done|custom|cancel|prev|next)$/.exec(event.event_key || '');
    if (!match || event.task_id !== 'question_' + match[1]) return;
    const entry = this.questions?.get(match[1]);
    if (!entry || entry.userid !== userid || !this.valid(entry.route)) { await this.send(userid,'该问题已处理、已过期或不属于当前账号。'); return; }
    if (entry.route.shareOnly && frame.body?.chattype && frame.body.chattype !== 'single') return;
    const callbackId = frame.body?.msgid || frame.headers?.req_id;
    if (callbackId) { const actionId=JSON.stringify([callbackId,event.task_id,event.event_key]);entry.callbacks ||= new Set(); if(entry.callbacks.has(actionId))return; entry.callbacks.add(actionId); }
    while (entry.busy) await new Promise(resolve => (entry.waiters ||= []).push(resolve));
    if (this.questions.get(entry.token) !== entry || !this.valid(entry.route)) { await this.send(userid,'该问题已处理或已过期。'); return; }
    entry.busy = true;let update;
    try {
      const action = match[2];
      if(entry.q.nativeMenu && (action==='prev'||action==='next')) { entry.page=Math.max(0,Math.min(Math.ceil(entry.q.options.length/2)-1,entry.page+(action==='next'?1:-1))); }
      else if (/^\d+$/.test(action)) {
        const i = Number(action); if (!entry.q.options[i]) return;
        if (entry.q.multiSelect) { if(entry.selected.has(i))entry.selected.delete(i);else entry.selected.add(i); }
        else entry.finish(entry.q.nativeMenu ? {indices:[i]} : entry.q.options[i].label);
      } else if (action === 'cancel') entry.finish(entry.q.nativeMenu ? {cancel:true} : null);
      else if (action === 'done' && entry.q.multiSelect) {
        if (!entry.selected.size) { await this.send(userid,'请先选择至少一项。'); return; }
        entry.finish(entry.q.nativeMenu ? {indices:[...entry.selected].sort((a,b)=>a-b)} : [...entry.selected].sort().map(i=>entry.q.options[i].label).join(', '));
      } else if (action === 'custom' && (!entry.q.fixedOptions || entry.q.nativeText)) { await this.say(entry.route,`请直接回复文字内容；当前会话有多个待回答问题或需要指定本题时，请发送：/回答 ${entry.token} 自定义内容`); return; }
      // Serialize cosmetic updates, but never hold the answer lock while the
      // network is waiting. A page repaint must not block the next selection.
      update=(entry.cardUpdates||Promise.resolve()).catch(()=>{}).then(async()=>{
        try { await this.client.updateTemplateCard(frame,this.questionCard(entry,!this.questions.has(entry.token)),[userid]); }
        catch { await this.send(userid,this.questions.has(entry.token)?'选择已记录，卡片显示暂未更新。':'回答已记录，卡片显示暂未更新。'); }
      });entry.cardUpdates=update;
    } finally { entry.busy = false; for (const resolve of entry.waiters?.splice(0) || []) resolve(); }
    if(update)await update;
  },
  async answerQuestionText(userid, route, text, privateChat = true) {
    const explicit = /^\s*\/回答\s+([a-f0-9]{12})[ \t]+([\s\S]+)$/.exec(text);
    if (/^\s*\/回答(?:\s|$)/.test(text) && !explicit) { await this.send(userid,'用法：/回答 问题编号 回答内容。请复制问题详情中的编号；当前聚焦会话只有一个问题时，也可直接回复编号或文字。'); return true; }
    let entries = [...(this.questions?.values() || [])].filter(e => e.userid === userid && this.valid(e.route) && (explicit ? e.token === explicit[1] : e.route === route));
    if (!entries.length) { if(explicit){await this.send(userid,'该问题已处理或已过期。');return true;} return false; }
    if (entries.length > 1) { await this.send(userid,'当前有多个待回答问题，请按问题提示使用 /回答 编号 内容。');return true; }
    if (!privateChat && entries.some(e => e.route?.shareOnly)) return true;
    const entry = entries[0], raw = (explicit ? explicit[2] : text).replace(/\r\n?/g, '\n');
    while(entry.busy)await new Promise(resolve=>(entry.waiters ||= []).push(resolve));
    if(entry.token && this.questions.get(entry.token)!==entry)return true;
    if(entry.q.nativeMenu){
      if(entry.q.nativeText && raw.trim()!=='取消'){
        if(!raw.trim() || raw.length>4000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(raw)){await this.say(entry.route,'回答为空、过长或包含终端控制字符，请重新输入（最多 4000 字符）。');return true;}
        entry.finish({text:raw});return true;
      }
      if(entry.q.searchable && /^搜索\s+/.test(raw)){
        const search=raw.replace(/^搜索\s+/,'');
        if(!search.trim() || search.length>200 || /[\x00-\x1f\x7f]/.test(search)){await this.say(entry.route,'搜索内容为空、过长或包含控制字符，请重新输入（最多 200 字符）。');return true;}
        entry.finish({search});return true;
      }
      if(raw.trim()==='取消'){entry.finish({cancel:true});return true;}
      if(!/^\s*\d+(?:[\s,，、]+\d+)*\s*$/.test(raw)){await this.say(entry.route,'请回复选项编号'+(entry.q.searchable?'、搜索 关键词':'')+'，或回复取消。');return true;}
      const indices=[...new Set(raw.trim().split(/[\s,，、]+/).map(n=>Number(n.trim())-1))];
      if(indices.some(i=>!entry.q.options[i])||(!entry.q.multiSelect&&indices.length!==1)){await this.say(entry.route,'选项编号无效，请查看当前问题。');return true;}
      entry.finish({indices});return true;
    }
    if (!raw.trim() || raw.length > 4000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(raw)) { await this.say(entry.route,'回答为空、过长或包含终端控制字符，请重新输入（最多 4000 字符）。'); return true; }
    let answer = raw;
    if (entry.q.options.length && /^\s*\d+(?:[\s,，、]+\d+)*\s*$/.test(raw)) {
      const ids = [...new Set(raw.trim().split(/[\s,，、]+/).map(n=>Number(n.trim())-1))];
      if(ids.some(i=>!entry.q.options[i])||(!entry.q.multiSelect&&ids.length!==1)){await this.send(userid,'选项编号无效，请重新选择。');return true;}
      answer=ids.map(i=>entry.q.options[i].label).join(', ');
    }
    if(entry.q.fixedOptions && !entry.q.multiSelect && !entry.q.options.some(o=>o.label===answer)){await this.say(entry.route,'请点击选项或回复有效编号。');return true;}
    entry.finish(answer);await this.say(entry.route,entry.q.title ? '选择已提交。' : '回答已提交给 Claude。');return true;
  }
};
