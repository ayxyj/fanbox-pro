'use strict';
const { inspectProcess, inspectShareableClaude } = require('./terminal-process');
const fs = require('fs'), path = require('path');
const { createResultChannel } = require('./cli-result-channel');
const { CLIProgress } = require('./cli-progress');
const { watchPermissionStatus } = require('./cli-permission-status');
const { NativeInteraction } = require('./cli-native-interaction');
const { isTerminalReply } = require('./terminal-protocol');
const { uiCommand } = require('./cli-result-hook');
const { openSharedTranscript } = require('./claude-shared-transcript');
const { randomUUID } = require('crypto');
const NAMES = ['claude', 'codex', 'codebuddy'];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function commandFor(name) {
  if (!NAMES.includes(name)) throw Error('不支持的 CLI');
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32' ? ['.cmd', '.exe', '.bat'] : [''];
  for (const ext of extensions) for (const dir of dirs) {
    try { if (fs.statSync(path.join(dir, name + ext)).isFile()) return name + ext; } catch {}
  }
  throw Error(`未找到 ${name}，请先安装 CLI 并重启软件`);
}
class CLISessions {
  constructor({ target, askNative = null, notify = async () => {}, inspect = inspectProcess, inspectManual = inspectShareableClaude, sharedTranscript = openSharedTranscript, command = commandFor, wait = delay, resultChannel = createResultChannel, confirmTrust = async () => false, confirmPermission = async () => false, askQuestion = async () => null, sendFile = async () => { throw Error('附件通道不可用'); } }) {
    Object.assign(this, { target, askNative, notify, inspect, inspectManual, sharedTranscript, command, wait, resultChannel, confirmTrust, confirmPermission, askQuestion, sendFile }); this.sessions = new Map(); this.locks = new Set();
  }
  active(id) { return this.sessions.has(id); }
  async exclusive(id, fn) {
    if (this.locks.has(id)) throw Error('CLI 正在切换，请稍后重试');
    this.locks.add(id); try { return await fn(); } finally { this.locks.delete(id); }
  }
  async start(id, name) {
    return this.exclusive(id, async () => {
      if (this.sessions.get(id)?.shareOnly) throw Error('请先解除企业微信共享');
      const command = this.command(name), t = this.target(id), state = await this.inspect(t);
      if (this.target(id).identity !== t.identity) throw Error('终端已更换，请重新选择会话');
      if (t.pendingInput) throw Error('终端有未提交输入，请先清空');
      if (state.name === name && this.sessions.get(id)?.name === name) return;
      if (!state.idle) throw Error('终端正在运行程序，请先 /aiquit 退出后再切换 CLI');
      this.close(id);
      const s = { name, identity: t.identity, tail: '', sending: Promise.resolve(), seen: new Set(), pending: false, startup: true, startupOutput: '', permissions: new Map(), permissionSeen: new Set() };
      s.channel = this.resultChannel(name, event => this.result(id, s, event));
      this.sessions.set(id, s);
      if (this.askNative) s.native = new NativeInteraction({
        name,
        target: { ...t, validateIdentity: () => this.sessions.get(id) === s && this.target(id).identity === s.identity, validate: async () => this.sessions.get(id) === s && this.target(id).identity === s.identity && (await this.inspect(t)).name === s.name },
        ask: (question, signal) => this.askNative(id, question, signal),
        notify: text => this.deliver(id,s,text),
        onMenu: () => { s.awaitingInput=false;s.nativeMenu = true; if(s.progress)s.progress.paused=true; },
        onDismiss: () => { s.nativeMenu=false; if(s.progress)s.progress.paused=!!s.awaitingInput||s.permissions.size>0||s.errorNotified; },
        onIdle: () => { if(s.slashCommand&&s.commandSubmitted){const command=s.slashCommand;s.nativeMenu=false;s.awaitingInput=false;s.slashCommand=null;s.commandSubmitted=false;s.pending=false;this.finishProgress(s);this.deliver(id,s,command==='/resume'?s.name+' 会话选择已结束，终端已返回输入状态。':s.name+' 的 '+command+' 操作已结束，终端已返回输入状态。',{final:true});} }
      });
      // PTY bytes are only inspected for a bounded error notice, never forwarded.
      s.unsubscribe = t.subscribeOutput(text => {
        s.native?.output(text);
        if (!s.native && s.startup && ['claude', 'codebuddy'].includes(s.name) && !s.trustRequested) {
          s.startupOutput = (s.startupOutput + text).slice(-16000);
          const visible = s.startupOutput.replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(Number(n) || 1, 1000))).replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
          const clean = visible.replace(/[│┃]/g, '');
          const buddy = s.name === 'codebuddy';
          const buddyMatch = clean.match(/Do\s*you\s*trust\s*the\s*files\s*in\s*this\s*folder\?\s*([\s\S]+?)\s*CodeBuddy\s*Code\s*may/);
          const match = buddy ? buddyMatch : visible.match(/Accessing\s*workspace:\s*([\s\S]+?)\s*Quick\s*safety\s*check:/);
          if (match && (buddy ? /1\.\s*Trust\s*folder\s*only/.test(clean) && /2\.\s*Trust\s*parent\s*folder/.test(clean) && /3\.\s*Trust\s*folder\s*and\s*all\s*subdirectories/.test(clean) && /4\.\s*No,\s*exit/.test(clean) : /1\.\s*Yes,\s*I\s*trust\s*this\s*folder/.test(visible) && /2\.\s*No,\s*exit/.test(visible))) {
            const actual = t.environment?.cwd;
            const compact = value => String(value).replace(/\s/g, '').replaceAll('/', '\\').toLowerCase();
            if (actual && compact(match[1]) !== compact(actual)) return;
            s.trustRequested = true; s.trustPending = true;
            s.trustController = new AbortController();
            this.requestTrust(id, s, actual || match[1].trim()).catch(() => {
              if (this.sessions.get(id) === s) this.deliver(id, s, '目录信任确认未完成，请在本机检查 CLI 或重新进入 /' + s.name + '。');
            });
          }
        }
        if (!s.pending) return;
        s.tail = (s.tail + text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')).slice(-6000);
        if (!s.errorNotified && /(?:API error[\s\S]{0,1000}(?:429|usage.{0,40}(?:quota|limit)|quota|rate.limit)|exceeded the .{0,40}usage|hit your .{0,30}limit)/i.test(s.tail)) {
          s.errorNotified = true; if (s.progress) s.progress.paused = true;
          this.deliver(id, s, s.name + ' 服务额度不足或触发限流，暂未取得结果。CLI 可能仍在重试；可发送 /stop 中断，或 /aiquit 退出。');
        }
      });
      t.input(command + (name === 'claude' ? ' --permission-mode auto' : '') + s.channel.args + '\r');
      // Starting a real TUI may take several seconds; never send a user prompt to an unverified shell.
      for (let attempt = 0; attempt < 5; attempt++) {
        await this.wait(400);
        // The launch command has already been written. A slow OS query must
        // not report "not sent" or switch routing back to AI over a live CLI.
        let current;
        try { current = await this.inspect(this.target(id)); }
        catch { return; } // run() still verifies before forwarding any prompt.
        if (current.name === name) return;
      }
      // Keep ownership while startup is pending; run() verifies the process before every message.
      return;
    });
  }
  async manualTarget(id) {
    const t = this.target(id);
    if (t.profileId || t.environment?.os !== 'windows' || !t.readQuestion) throw Error('只支持 FanBox 内嵌的 Windows 本地终端');
    if (this.active(id)) throw Error('此终端已经接入企业微信');
    if (t.pendingInput) throw Error('终端有未提交的输入，请先处理');
    const process = await this.inspectManual(t);
    if (!process) throw Error('未能确认当前终端只有一个正在运行的 Claude CLI，请在此终端先运行 claude');
    const current = this.target(id);
    if (current.identity !== t.identity || current.pendingInput || this.active(id)) throw Error('终端状态已变化，请重新选择');
    return { ...process, identity: t.identity, cwd: t.environment.cwd };
  }
  async attachManual(id, expected, { authorized, ended }) {
    return this.exclusive(id, async () => {
      const actual = await this.manualTarget(id);
      if (!authorized() || actual.identity !== expected.identity || actual.pid !== expected.pid || actual.started !== expected.started) {
        throw Error('Claude 已更换或共享授权失效，请重新确认');
      }
      const t = this.target(id);
      const s = { name: 'claude', shareOnly: true, identity: actual.identity, sending: Promise.resolve(), permissions: new Map() };
      const live = () => {
        try { return this.sessions.get(id) === s && authorized() && this.target(id).identity === s.identity; }
        catch { return false; }
      };
      const validate = async () => {
        if (!live()) return false;
        const current = await this.inspectManual(t);
        if (!live()) return false;
        if (current?.pid !== actual.pid || current.started !== actual.started) { ended(); return false; }
        return true;
      };
      s.manual = { actual, live, validate };
      s.native = new NativeInteraction({
        name: s.name,
        target: { ...t, validateIdentity: live, validate },
        // Do not expose history selection or workspace trust via a shared tab.
        acceptMenu: menu => menu.kind !== 'resume' && !menu.options.some(option => /I trust this folder/i.test(option.label)),
        ask: async (question, signal) => {
          if (signal.aborted || !await validate() || signal.aborted) return null;
          return this.askNative(id, question, signal);
        },
        notify: text => { if (live()) this.deliver(id, s, text); },
      });
      this.sessions.set(id, s);
      try {
        s.unsubscribe = t.subscribeOutput(text => { if (live()) s.native.output(text); });
        // Detect CLI exit even when the PTY shell stays open. A failed query
        // doesn't revoke a live share, but never authorizes a question or input.
        let checking = false;
        s.shareTimer = setInterval(async () => {
          if (checking || !live()) return;
          checking = true;
          try { await validate(); } catch { /* Retry or fail closed on the next action. */ }
          finally { checking = false; }
        }, 12000);
        s.shareTimer.unref?.();
        return () => s.native.refresh();
      } catch (error) {
        this.close(id);
        throw error;
      }
    });
  }
  async runManual(id, s, prompt) {
    const { actual, live, validate } = s.manual;
    const revision = s.native.revision;
    const current = () => live() && s.native.revision === revision;
    const t = this.target(id);
    const questionNotice = screen => {
      if (s.native.current?.processing) return '终端正在处理刚才的问题操作。本条文字未提交，请等新的问题或文字输入提示。';
      if (screen?.menu?.draft) return '终端问题已有本机草稿。本条文字未提交，请先在本机处理草稿。';
      if (screen?.menu || s.native.current) {
        s.native.refresh();
        return '终端正在等待回答。本条文字未提交，请按当前问题提示回复；未收到提示可发送 /retry。';
      }
    };
    const busyNotice = 'Claude 正在处理上一轮。本条消息未提交，请等待回复或发送 /状态。';
    if (s.manualTurn || s.native.current) {
      const screen = s.native.current ? null : await t.readQuestion(s.native.customContext).catch(() => null);
      const notice = questionNotice(screen);
      if (notice) return { text: notice };
      if (s.manualTurn) return { text: screen?.claudeState === 'empty'
        ? '终端已回到输入框，正在核对上一轮的结果。本条消息未提交，请等结果提示后再发。'
        : busyNotice };
    }
    if (!await validate() || !current()) throw Error('Claude 会话已变化，消息未发送');
    const transcript = await this.sharedTranscript(actual, prompt);
    const screen = await t.readQuestion(s.native.customContext);
    if (!current()) throw Error('终端已在本机操作，消息未发送');
    const notice = questionNotice(screen);
    if (notice) return { text: notice };
    if (screen.claudeState === 'busy' || (transcript?.status && transcript.status !== 'idle')) return { text: busyNotice };
    if (screen.claudeState === 'draft' || this.target(id).pendingInput) return { text: '本机 Claude 输入框中已有草稿。本条消息未提交，请在终端处理后重发。' };
    if (screen.claudeState !== 'empty') return { text: '未确认 Claude 已回到可输入状态。本条消息未提交，请查看原终端；当前有待答问题时可发送 /retry。' };
    s.native.invalidate();
    t.input('\x1b[200~' + prompt + '\x1b[201~');
    try {
      // Re-read after the paste is painted and after checking the pinned PID.
      await this.wait(120);
      if (!current() || !await validate()) throw Error('Terminal changed');
      const pasted = await t.readQuestion();
      if (!current() || pasted.menu || pasted.claudeState !== 'draft') throw Error('Draft changed');
    } catch {
      throw Error('无法确认终端中的草稿，未发送回车。请在本机检查输入框');
    }
    const turn = { transcript, submittedAt: Date.now(), idleSince: 0 };
    t.input('\r');
    s.finalDelivery = null;
    s.manualTurn = turn;
    this.watchManualTurn(id, s, t, turn);
    return { text: '已发送给原终端的 Claude。需要您确认或补充信息时，会在这里通知。' };
  }
  watchManualTurn(id, s, t, turn) {
    const current = () => s.manual.live() && s.manualTurn === turn;
    const tick = async () => {
      try {
        const screen = await t.readQuestion(s.native.customContext);
        if (!current()) return;
        if (screen.menu || screen.claudeState !== 'empty') { turn.idleSince = 0; return; }
        const now = Date.now();
        turn.idleSince ||= now;
        if (now - turn.idleSince < 1000) return;
        const result = await turn.transcript?.poll(turn.submittedAt);
        if (!current()) return;
        if (result?.status && result.status !== 'idle') { turn.idleSince = 0; return; }
        const text = result?.matched && result.text.trim();
        // Give Claude time to flush its log even when the composer is already
        // visible. Without a match we cannot claim this turn produced a reply.
        if (!text && now - turn.idleSince < 8000) return;
        if (!await s.manual.validate() || !current()) return;
        const confirmed = await t.readQuestion(s.native.customContext);
        if (!current()) return;
        if (confirmed.menu || confirmed.claudeState !== 'empty') { turn.idleSince = 0; return; }
        s.manualTurn = null;
        this.deliver(id, s, text || 'Claude 已可接收新消息，但企微未能确认本轮回复。请查看原终端。', { final: true });
      } catch {
        turn.idleSince = 0;
      } finally {
        if (current()) {
          turn.timer = setTimeout(tick, 500);
          turn.timer.unref?.();
        }
      }
    };
    turn.timer = setTimeout(tick, 500);
    turn.timer.unref?.();
  }
  async requestTrust(id, s, directory) {
    const signal = s.trustController.signal;
    const approved = await this.confirmTrust(id, directory, signal, s.name);
    if (signal.aborted || this.sessions.get(id) !== s || !s.trustPending) return;
    const t = this.target(id), state = await this.inspect(t);
    if (signal.aborted || this.sessions.get(id) !== s || t.identity !== s.identity || state.name !== s.name) return;
    // Select explicitly instead of depending on the default focus. Local input cancels this card.
    const choice = s.name === 'codebuddy' ? (Number.isInteger(approved) && approved >= 0 && approved <= 3 ? approved : 3) : (approved ? 0 : 1);
    if (s.name === 'codebuddy') {
      // The captured prompt starts on option 1; any local input cancels this request.
      if (choice === 3) t.input('\x1b');
      else if (choice) t.input('\x1b[B'.repeat(choice));
    } else t.input(approved ? '\x1b[A' : '\x1b[B');
    await this.wait(100);
    if (signal.aborted || this.sessions.get(id) !== s) return;
    if (!(s.name === 'codebuddy' && choice === 3)) t.input('\r');
    s.startup = false; s.trustPending = false;
    this.deliver(id, s, choice < (s.name === 'codebuddy' ? 3 : 1) ? '已在 ' + s.name + ' 中确认信任：' + directory + (s.name === 'codebuddy' ? '（' + ['仅当前目录','父目录','当前目录及子目录'][choice] + '）' : '') + '。可以继续发送消息。' : '已选择不信任并请求退出 ' + s.name + '。');
  }
  async requestPermission(id, s, event) {
    if (s.permissionSeen.has(event.key)) return;
    s.permissionSeen.add(event.key);
    const controller = new AbortController(); s.permissions.set(event.key, controller); if (s.progress) s.progress.paused = true;
    try {
      const allow = event.kind === 'question' ? await this.askQuestion(id, event, controller.signal) : await this.confirmPermission(id, event, controller.signal);
      const live = !controller.signal.aborted && this.sessions.get(id) === s && this.target(id).identity === s.identity;
      s.channel.respond(event.key, live ? allow : false);
    } catch { s.channel.respond(event.key, false); }
    finally { s.permissions.delete(event.key); if (s.progress) s.progress.paused = s.permissions.size > 0 || s.errorNotified; }
  }
  cancelPermissions(s) {
    for (const [key, controller] of s.permissions) { controller.abort(); s.channel.respond(key, false); }
    s.permissions.clear();
  }
  userInput(id, text) {
    // xterm also emits focus changes, DECRPM, window-size and DECRQSS
    // responses via onData. Switching to WeCom is not local takeover.
    // Match only complete protocol responses; ordinary keys/pastes still cancel.
    if (isTerminalReply(text)) return;
    const s = this.sessions.get(id); if (!s) return;
    if (s.shareOnly) {
      s.native.input(text);
      if (s.manualTurn) {
        clearTimeout(s.manualTurn.timer);
        s.manualTurn = null;
        this.deliver(id, s, '本机已接管 Claude，本轮企微回复跟踪已结束。');
      }
      return;
    }
    if(/[\r\n]$/.test(text||'')&&!text.startsWith('\x1b[200~')&&!s.nativeMenu&&!s.permissions.size&&!s.trustPending){
      try{const command=uiCommand((this.target(id).pendingInput||'')+text);if(!s.pending||s.slashCommand){s.slashCommand=command;s.commandSubmitted=!!command;}}catch{}
    }
    s.inputRevision = (s.inputRevision || 0) + 1;
    if (s.name === 'codex' && /[\r\n]/.test(text || '')) s.localSubmittedAt = Date.now();
    if (!text || /[\x03\x04]/.test(text)) s.localSubmittedAt = null;
    s.native?.input(text);
    if(/[\x03\x04]/.test(text||'')||(text==='\x1b'&&!s.nativeMenu&&!s.trustPending&&!s.permissions.size)){s.slashCommand=null;s.commandSubmitted=false;s.localSubmittedAt=null;s.pending=false;this.finishProgress(s);}
    s.awaitingInput=false;
    s.localInput = true; s.interactionsCancelledAt = Date.now(); s.startup = false; s.trustPending = false; s.trustController?.abort(); this.cancelPermissions(s);
  }
  deliver(id, s, text, metadata) {
    if (!text?.trim()) return;
    const final=metadata?.final?{text,status:'sending'}:null;if(final)s.finalDelivery=final;
    s.sending = s.sending.catch(() => {}).then(async()=>{if(this.sessions.get(id)!==s)return;await this.notify(id,text,metadata);if(final)final.status='sent';}).catch(()=>{if(final)final.status='failed';});
    return s.sending;
  }
  result(id, s, event) {
    // A CLI-issued idle notification is a fallback for a missed Stop. Require a
    // timestamped final response from this turn's exact transcript, never silence.
    if(event.kind==='idle'){
      if(this.sessions.get(id)!==s||!s.pending||!event.turnAt||event.turnAt<s.started-2000||event.finishedAt<s.started||!event.text?.trim())return;
      event={...event,kind:'result'};
    }
    if(event.kind === 'prompt') {
      if(this.sessions.get(id)!==s || event.createdAt < (s.interactionsCancelledAt || 0))return;
      if(!s.pending || s.localInput){const command=Object.hasOwn(event,'command')?uiCommand(event.command):s.slashCommand;this.beginTask(id,s,event.createdAt);s.slashCommand=command;s.commandSubmitted=!!command;s.localInput=false;}
      return;
    }
    if(event.kind === 'session') { if(this.sessions.get(id)===s && event.source==='resume'){s.native?.invalidate();s.nativeMenu=false;s.pending=false;s.slashCommand=null;s.commandSubmitted=false;this.finishProgress(s);this.deliver(id,s,'Claude 已恢复历史会话：'+event.sessionId);} return; }
    if (event.kind === 'attachment') {
      const taskId = s.taskId;
      const authorized = () => this.sessions.get(id) === s && s.pending && s.taskId === taskId && event.createdAt >= s.started && s.channel.hasRequest(event.key);
      if (!authorized()) { s.channel.respond(event.key, { error: '当前任务已结束或未授权发送附件' }); return; }
      s.attachments ||= new Set(); if (s.attachments.has(event.key)) return; s.attachments.add(event.key);
      this.sendFile(id, event.path, { authorized, turn: taskId }).then(value => s.channel.respond(event.key, value), error => s.channel.respond(event.key, { error: error.message })).catch(() => {}); return;
    }
    if (event.kind === 'awaiting-input') {
      if (this.sessions.get(id) !== s || event.createdAt <= (s.interactionsCancelledAt || 0)) return;
      if (s.native?.current) return;
      s.awaitingInput=true;if(s.progress)s.progress.paused=true;
      const notice=()=>{
        if(this.sessions.get(id)!==s||event.createdAt<=(s.interactionsCancelledAt||0)||s.native?.current||Date.now()-(s.lastInputNotice||0)<10000)return;
        s.lastInputNotice=Date.now();this.deliver(id,s,s.name+' 已通知等待选择或文字回答，但当前问题未识别。可发送 /retry 重新读取本机当前问题，或在本机处理。');
      };
      const retried=s.native?.retry();
      if(retried&&typeof retried.then==='function')return retried.then(ok=>{if(!ok)notice();},notice);
      if(!retried)notice();return;
    }
    if (event.kind === 'progress') { if (this.sessions.get(id) === s && s.pending && event.createdAt >= s.started) s.progress?.event(event); return; }
    if (event.kind === 'permission' || event.kind === 'question') {
      if (this.sessions.get(id) !== s || s.name !== 'claude' || event.createdAt <= (s.interactionsCancelledAt || 0)) { s.channel.respond(event.key, false); return; }
      this.requestPermission(id, s, event).catch(() => {}); return;
    }
    // Codex notify has no UserPromptSubmit hook. A locally submitted turn still
    // owns its completion, but an interrupt/stop must revoke that ownership.
    if (this.sessions.get(id) === s && s.name === 'codex' && !s.pending && s.localSubmittedAt && event.createdAt >= s.localSubmittedAt && ['result','error','missing'].includes(event.kind)) this.beginTask(id,s,s.localSubmittedAt);
    if (this.sessions.get(id) !== s || !s.pending || event.createdAt < s.started || !event.key || s.seen.has(event.key)) return;
    s.seen.add(event.key); if (s.seen.size > 200) s.seen.delete(s.seen.values().next().value);
    if (!['result', 'error', 'missing'].includes(event.kind)) return;
    s.slashCommand=null;s.commandSubmitted=false;s.awaitingInput=false;s.localSubmittedAt=null; s.nativeMenu=false; s.pending = false; this.finishProgress(s);
    if (event.kind === 'result' && typeof event.text === 'string' && event.text.trim()) this.deliver(id, s, event.text,{final:true});
    else if (event.kind === 'missing') this.deliver(id, s, 'CLI 已结束本轮，但当前版本未提供最终回复。请查看本机 CLI 并检查版本；未转发终端界面内容。',{final:true});
    else if (!s.errorNotified) this.deliver(id, s, s.name + ' 本轮未完成：' + String(event.text || 'CLI 返回错误').slice(0, 2000),{final:true});
  }
  async cyclePermission(id) {
    return this.exclusive(id, async () => {
      const t = this.target(id), s = this.sessions.get(id);
      if (s?.nativeMenu || s?.trustPending || s?.permissions.size) throw Error('请先处理当前信任或操作确认，再切换权限模式');
      const state = await this.inspect(t);
      if (this.target(id).identity !== t.identity || this.sessions.get(id) !== s || state.name !== 'claude') throw Error('当前终端不是 Claude CLI，未发送权限切换快捷键');
      if (s?.trustPending || s?.permissions.size) throw Error('请先处理当前确认');
      const cancelledAt = s?.interactionsCancelledAt;
      const watcher = watchPermissionStatus(t);
      try {
        t.input('\x1b[Z');
        const status = await watcher.promise;
        if (this.target(id).identity !== t.identity || this.sessions.get(id) !== s || s?.interactionsCancelledAt !== cancelledAt) {
          return '终端会话已变化或被本机接管，暂未确认当前权限。';
        }
        return status
          ? `Claude 当前权限：${status.label}（${status.raw}）。`
          : '暂未确认当前权限，请查看终端底部。';
      } finally { watcher.cancel(); }
    });
  }
  async run(id, prompt) {
    return this.exclusive(id, async () => {
      const s = this.sessions.get(id); if (!s) throw Error('CLI 会话已退出');
      if (typeof prompt !== 'string') throw Error('消息为空、过长或包含终端控制字符');
      prompt = prompt.replace(/\r\n?/g, '\n');
      if (!prompt.trim() || prompt.length > 16000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(prompt)) throw Error('消息为空、过长或包含终端控制字符');
      if (s.shareOnly) return this.runManual(id, s, prompt);
      const t = this.target(id), state = await this.inspect(t);
      if (this.sessions.get(id) !== s || t.identity !== s.identity || state.name !== s.name) throw Error('CLI 未运行或已退出，消息未发送。请 /aiquit 返回 AI，或重新进入 CLI');
      if(s.pending&&s.channel.poll)await s.channel.poll();
      if(s.pending&&s.slashCommand&&s.commandSubmitted)await s.native?.refresh();
      if(this.sessions.get(id)!==s||this.target(id).identity!==s.identity)throw Error('终端已变化，消息未发送');
      if (s.nativeMenu) throw Error('终端正在等待选择，请处理当前问题或在本机操作');
      if (s.permissions.size) throw Error('Claude 正在等待操作审批，请先点击企微卡片中的按钮');
      if (s.trustPending) throw Error('请先在企微信任卡片中选择“信任目录”或“不信任，退出”');
      if (t.pendingInput) throw Error('终端有未提交的本地输入，请先清空');
      if (s.pending) throw Error('CLI 正在处理上一条消息，请等待结果，或先 /stop 中断');
      s.slashCommand = uiCommand(prompt);
      this.beginTask(id,s); s.localInput=false;
      const taskId = s.taskId;
      const inputRevision = s.inputRevision;
      try {
        // Bracketed paste protects multiline text from being submitted one line at a time.
        const paste='\x1b[200~' + prompt + '\x1b[201~';s.native?.input(paste);t.input(paste);
        await this.wait(100);
        if (this.sessions.get(id) !== s) throw Error('CLI 接入已关闭');
        const current = await this.inspect(this.target(id));
        if (this.target(id).identity !== s.identity || this.sessions.get(id) !== s || current.name !== s.name || s.inputRevision !== inputRevision || s.localInput || !s.pending || s.taskId !== taskId) throw Error('终端已变化或已由本机接管，未发送回车；请检查终端中的输入');
        s.native?.input('\r');t.input('\r');s.commandSubmitted=!!s.slashCommand;
      } catch (error) {
        if (this.sessions.get(id) === s && s.taskId === taskId) { s.pending=false; this.finishProgress(s); }
        throw error;
      }
      return { text: '已发送给 ' + s.name + '，正在处理。需要您确认或补充信息时，会在这里通知。' };
    });
  }
  finishProgress(s) { clearInterval(s.progressTimer); s.progress?.close(); }
  beginTask(id,s,started=Date.now()) {
    this.finishProgress(s); s.commandSubmitted=false;s.finalDelivery=null;s.awaitingInput=false;s.startup=false;s.pending=true;s.started=started;s.errorNotified=false;s.tail='';s.seen.clear();s.taskId=randomUUID();
    const taskId=s.taskId;
    s.progress=new CLIProgress({send:text=>this.deliver(id,s,text,{taskId,progress:true})});
    s.progress.paused=!!s.nativeMenu || s.permissions.size>0;
    s.progressTimer=setInterval(()=>s.progress?.tick(),1000);s.progressTimer.unref?.();
  }
  retryInteraction(id) { const s=this.sessions.get(id);if(s&&!s.pending&&!s.manualTurn&&!s.native?.current&&s.finalDelivery){const text=s.finalDelivery.text;return this.deliver(id,s,text,{final:true}).then(()=>{if(s.finalDelivery?.status==='failed')throw Error('最终回复重发失败，请检查企业微信连接后再 /retry');return '已重新发送上一轮最终回复。';});}const done=ok=>{if(!ok)throw Error(s?.native?.readError?'无法读取本机当前问题，请确认终端窗口正常运行后重试':'当前未识别到待确认的终端问题，请查看本机终端');return '已重新读取并转发本机当前问题，请查看新卡片。';};const result=s?.native?.retry();return result&&typeof result.then==='function'?result.then(done):done(result); }
  status(id) {
    const s = this.sessions.get(id);
    if (s?.shareOnly) {
      let text = 'Claude 终端已共享，可发送消息';
      if (s.native.current) text = s.native.current.processing ? '正在核对终端并提交回答' : '共享会话 · 等待回答';
      else if (s.manualTurn) text = '已发送消息，正在等待 Claude 回复';
      else if (s.finalDelivery?.status === 'failed') text = '回复发送失败，可用 /retry 重发';
      return { pending: !!s.manualTurn || !!s.native.current, text };
    }
    return s ? { taskId: s.taskId, pending: s.pending, text: s.nativeMenu || s.permissions.size || s.trustPending ? '等待您确认或回答' : s.awaitingInput?'正在等待回答，当前问题尚未识别，可发送 /retry 重试':!s.pending ? s.finalDelivery?.status==='failed'?'任务已结束，但最终回复发送失败；可发送 /retry 重发':'本轮已结束或已请求中断' : s.errorNotified ? '服务异常，CLI 可能仍在重试' : s.progress?.current || '仍在处理，尚未收到最终结果' } : null;
  }
  stop(id) { if (this.sessions.get(id)?.shareOnly) throw Error('共享会话不能从企微停止 Claude'); this.userInput(id); const s = this.sessions.get(id); if (s) { s.slashCommand=null;s.commandSubmitted=false;s.awaitingInput=false;s.localSubmittedAt=null; s.pending = false; this.finishProgress(s); this.target(id).input('\x03'); } }
  async leave(id) {
    if (this.sessions.get(id)?.shareOnly) throw Error('共享会话不能从企微退出 Claude');
    this.userInput(id);
    return this.exclusive(id, async () => {
      if (!this.active(id)) return;
      const t = this.target(id), s = this.sessions.get(id);
      if (t.identity !== s.identity) throw Error('终端已更换，请重新选择会话');
      if ((await this.inspect(t)).idle) { this.close(id); return; }
      t.input('\x03');
      // Keep the second interrupt inside the CLI double-Ctrl+C window.
      await this.wait(150);
      if (this.sessions.get(id) !== s) return;
      t.input('\x03');
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.wait(400);
        if ((await this.inspect(this.target(id))).idle) { this.close(id); return; }
      }
      throw Error('已发送 Ctrl+C，但程序尚未退出。仍保留 CLI 模式，请查看终端或再次 /aiquit');
    });
  }
  resize(id, cols, rows) { this.sessions.get(id)?.native?.resize(cols,rows); }
  close(id) { const s = this.sessions.get(id); if (!s) return; clearInterval(s.shareTimer); clearTimeout(s.manualTurn?.timer); s.native?.close(); this.finishProgress(s); s.trustController?.abort(); this.cancelPermissions(s); s.unsubscribe?.(); s.channel?.close(); this.sessions.delete(id); }
}
module.exports = { CLISessions, commandFor, inspectProcess };
