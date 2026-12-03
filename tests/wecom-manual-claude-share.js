'use strict';
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { inspectShareableClaude } = require('../electron/terminal-process');
const { CLISessions } = require('../electron/cli-session');
const { parseMenu } = require('../electron/cli-native-interaction');
const { openSharedTranscript } = require('../electron/claude-shared-transcript');
const { claudePromptState } = require('../public/terminal-question');
const { WecomService } = require('../electron/wecom-service');
const row = (ProcessId, ParentProcessId, Name, CommandLine = '', CreationDate = 'start-time') => ({ ProcessId, ParentProcessId, Name, CommandLine, CreationDate });
const terminalId = 't1';
const selection = (focus = 0) => parseMenu(['选择报告格式？', `${focus === 0 ? '❯' : ' '} 1. Markdown`, `${focus === 1 ? '❯' : ' '} 2. 文本`, 'Enter to select · Esc to cancel']);
const textMenu = () => parseMenu(['报告标题写什么？', '❯ ', 'Enter to submit · Esc to cancel']);
const inlineChoice = (focus = 0, draft = '') => parseMenu([
  '❯ 上一轮的用户消息', '──────────────', '☐ 标题', '报告标题用什么？',
  ...['预设一', 'Other (预设选项)', draft || 'Type something.', 'Chat about this']
    .flatMap((label, i) => [...(i === 3 ? ['──────────────'] : []), (i === focus ? '❯ ' : '  ') + (i + 1) + '. ' + label]),
  ...(focus === 2 ? ['Enter to select · ↑/↓ to navigate · ctrl+g to edit in Notepad · Esc', 'to cancel'] :
    ['Enter to select · ↑/↓ to navigate · Esc to cancel']),
]);
async function until(fn) { for (let i = 0; i < 150; i++) { const value = fn(); if (value) return value; await delay(20); } assert.fail('Timed out waiting for shared question'); }
async function checkLiveWindowsProcess() {
  if (process.platform !== 'win32') return;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fanbox-claude-share-'));
  const fixture = path.join(temp,'@anthropic-ai','claude-code','cli.js');
  fs.mkdirSync(path.dirname(fixture),{recursive:true});
  fs.writeFileSync(fixture,"console.log('SHARE_FIXTURE_READY'); setTimeout(()=>{},30000);\n");
  const shell = spawn(process.env.ComSpec || 'cmd.exe', ['/d','/q'], { windowsHide: true, stdio: ['pipe','pipe','pipe'] });
  try {
    const ready = new Promise((resolve,reject) => {
      let output='';shell.on('error',reject);shell.stdout.on('data',data=>{output+=data; if(output.includes('SHARE_FIXTURE_READY'))resolve();});
    });
    shell.stdin.write('"' + process.execPath + '" "' + fixture + '"\r\n');
    await Promise.race([ready, delay(9000,null,{ref:false}).then(()=>{throw Error('Windows Claude fixture did not start');})]);
    const target={identity:{pid:shell.pid}}, first=await inspectShareableClaude(target);
    assert(first?.pid>0 && first.started, 'Native WMI exposes a stable PID and creation time');
    assert.deepEqual(await inspectShareableClaude(target),first);
  } finally {
    if (shell.pid) try { execFileSync('taskkill',['/PID',String(shell.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}); } catch { /* Fixture already exited. */ }
    try { fs.unlinkSync(fixture); } catch { /* Temp fixture is disposable. */ }
  }
}
(async () => {
  await checkLiveWindowsProcess();
  const box = text => ['● 旧回复', '──────────────', '❯ ' + text, '──────────────', '⏵⏵ auto mode on (shift+tab to cycle)'];
  assert.equal(claudePromptState(box(''), true), 'empty');
  assert.equal(claudePromptState(box('已有输入'), true), 'draft');
  assert.equal(claudePromptState(box(''), false), 'unavailable');
  assert.equal(claudePromptState(['❯', ''], true), 'unavailable');
  assert.equal(claudePromptState(['✻ Working… (esc to interrupt)', '', ...box('')], true), 'busy');
  const root = row(10, 1, 'cmd.exe'), launcher = row(11, 10, 'cmd.exe');
  const npm = row(12, 11, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"');
  const native = row(13, 12, 'claude.exe');
  const inspect = (...rows) => inspectShareableClaude({ identity: { pid: 10 } }, async () => [root, ...rows]);
  assert.deepEqual(await inspect(launcher, npm, native, row(14, 13, 'git.exe')), { pid: 12, started: 'start-time' });
  assert.deepEqual(await inspect(row(13, 10, 'claude.exe')), { pid: 13, started: 'start-time' });
  assert.equal(await inspect(launcher, npm, row(14, 10, 'powershell.exe')), null);
  assert.equal(await inspect(launcher, npm, row(14, 11, 'claude.exe')), null);
  assert.equal(await inspect(row(14, 10, 'node.exe', 'node -e "console.log(\'@anthropic-ai/claude-code/cli.js\')"')), null);
  assert.equal(await inspect(row(14, 10, 'claude.exe', '', null)), null);

  let im, process = { pid: 49, started: 'nonce-1' }, listener, menu = selection(), focus = 0, nonce = 0, next = true;
  let claudeState = 'unavailable', query = '', onPaste, ignoreTranscript = false, inline = false;
  let prompts = 0, files = 0, released = 0;
  const cards = [], messages = [], writes = [];
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'fanbox-shared-transcript-'));
  const cwd = path.resolve('claude-fixture'), project = cwd.replace(/[^a-zA-Z0-9-]/g, '-');
  const sessionId = 'a22f82cd-8bab-419a-8150-678901234567';
  const started = Date.now() - 10000;
  const transcript = path.join(config, 'projects', project, sessionId + '.jsonl');
  const metadata = path.join(config, 'sessions', '49.json');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.mkdirSync(path.dirname(metadata), { recursive: true });
  const setStatus = status => fs.writeFileSync(metadata, JSON.stringify({
    pid: 49, sessionId, cwd, status, kind: 'interactive',
    procStart: String(BigInt(started) * 10000n + 116444736000000000n),
  }));
  const append = (role, content, extra = {}) => fs.appendFileSync(transcript, JSON.stringify({
    sessionId, type: role, timestamp: new Date().toISOString(),
    message: { role, content, id: 'fixture-' + nonce }, ...extra,
  }) + '\n');
  const receive = text => {
    append('assistant', [{ type: 'text', text }]);
    setStatus('idle'); claudeState = 'empty'; listener?.('result redraw');
  };
  append('user', '旧任务'); receive('私有旧回复');
  claudeState = 'unavailable';
  const terminal = {
    identity: { pid: 10 }, environment: { os: 'windows', cwd: 'C:\\demo' },
    readQuestion: async () => ({ menu, idle: claudeState === 'empty', claudeState }),
    subscribeOutput: fn => { listener = fn; return () => { listener = null; }; },
    input: key => {
      writes.push(key);
      if (key === '\x1b[B') { menu = inline ? inlineChoice(++focus) : selection(++focus); }
      else if (inline && menu?.kind === 'input' && key.startsWith('\x1b[200~')) { menu = inlineChoice(focus, '已粘贴的回答'); }
      else if (key === '\r' && menu) { menu = next ? textMenu() : null; next = false; }
      else if (key === '\r' && claudeState === 'draft') { append('user', query); setStatus('running'); claudeState = 'busy'; }
      else if (key.startsWith('\x1b[200~') && !menu) {
        query = key.slice(6, -6); claudeState = 'draft'; onPaste?.();
      }
      listener?.('redraw');
    },
    output: () => 'private scrollback',
  };
  const cli = new CLISessions({
    target: () => terminal, inspectManual: async () => process,
    sharedTranscript: (identity, prompt) => ignoreTranscript ? null : openSharedTranscript(identity, prompt, config),
    resultChannel: () => assert.fail('Sharing must not install hooks'),
    command: () => assert.fail('Sharing must not start Claude'),
    notify: (id, text) => im.say([...im.routes.values()].find(r => r.sessionId === id), text),
    askNative: (id, q, signal) => im.askCLIQuestion([...im.routes.values()].find(r => r.sessionId === id), q, signal, Date.now() + 30000),
  });
  im = new WecomService({ store: { data: { im: { enabled: true, allowExecution: true, users: ['owner','other'], botId: 'test' } }, persist() {} }, emit() {},
    createTerminal: async () => { files++; throw Error('Unexpected terminal'); },
    runCLI: (...args) => { prompts++; return cli.run(...args); }, closeCLI: id => cli.close(id), releaseSession: () => released++,
    retryCLIInteraction: id => cli.retryInteraction(id), activeCLI: id => cli.sessions.get(id)?.name, cliStatus: id => cli.status(id),
  });
  im.status = 'connected';
  im.client = {
    sendMessage: async (user, b) => { if (b.template_card) cards.push({ user, card: b.template_card }); else messages.push({ user, text: b.markdown.content }); },
    updateTemplateCard: async () => {}, disconnect() {},
  };
  const send = (text, user = 'owner', chattype = 'single') => im.accept({ body: { aibotid: 'test', msgid: String(++nonce), from: { userid: user }, chattype, msgtype: 'text', text: { content: text } } });
  const share = async (userid, expected) => im.shareTerminal({ sessionId: terminalId, userid, cwd: terminal.environment.cwd }, (authorized, ended) => cli.attachManual(terminalId, expected, { authorized, ended }));
  const click = (entry, value, user = 'owner', chattype = 'single') => im.questionEvent({ body: { chattype } }, { task_id: 'question_' + entry.token, event_key: `question:${entry.token}:${value}` }, user);
  try {
    const expected = await cli.manualTarget(terminalId);
    await assert.rejects(share('unbound', expected), /未绑定/);
    process = { ...process, started: 'nonce-2' };
    await assert.rejects(share('owner', expected), /已更换/);
    assert.equal(im.routes.size, 0);
    const initial = await share('owner', await cli.manualTarget(terminalId));
    const first = await until(() => [...im.questions.values()][0]);
    await until(() => cards.length === 1);
    assert.equal(cards[0].user, 'owner');
    assert.equal(im.focused('owner').sessionId, terminalId);
    assert.equal(initial.number, im.focused('owner').number);
    assert.equal(writes.length, 0, 'An already-visible question is read without a PTY write');
    await assert.rejects(share('other', expected), /已接入/);
    await send('/list'); assert(messages.some(m => m.text.includes('Claude 共享')));
    await send('/状态'); assert(messages.some(m => m.text.includes('等待回答')));
    await send('2', 'owner', 'group');
    await send(`/回答 ${first.token} 2`, 'owner', 'group');
    await send(`/回答 ${first.token} 2`, 'other');
    await click(first, '1', 'other');
    await click(first, '1', 'owner', 'group');
    assert(im.questions.has(first.token)); assert.deepEqual(writes, []);
    await send('2');
    await until(() => cards.length === 2);
    assert.deepEqual(writes, ['\x1b[B', '\r']);
    const second = [...im.questions.values()][0]; assert(second.q.nativeText);
    await send('/unshare', 'owner', 'group');
    await send('/unshare', 'other');
    await send('/unshare extra');
    assert(cli.active(terminalId), 'Unshare requires the owning account, a private chat and no arguments');
    for (const cmd of ['/stop','/aiquit','/permiss','/content','/claude']) await send(cmd);
    assert(im.questions.has(second.token), 'Blocked commands never become free-text replies');
    await send('不打断终端\r\n直接接着答');
    await until(() => writes.length === 4);
    assert.deepEqual(writes.slice(-2), ['\x1b[200~不打断终端\n直接接着答\x1b[201~', '\r']);
    await click(first, '1'); assert.equal(writes.length, 4);
    await send('Claude 尚未就绪'); assert.equal(writes.length, 4);
    await until(() => !cli.sessions.get(terminalId).native.current);
    process.started = '/Date(' + started + ')/';
    await send('/取消共享');
    await share('owner', await cli.manualTarget(terminalId));
    claudeState = 'draft';
    await send('不覆盖本机草稿'); assert.equal(writes.length, 4);
    claudeState = 'empty';
    await send('群聊不能续聊', 'owner', 'group'); assert.equal(writes.length, 4);
    await send('开始第一轮\r\n包含第二行');
    assert.deepEqual(writes.slice(-2), ['\x1b[200~开始第一轮\n包含第二行\x1b[201~', '\r']);
    await send('上一轮未结束时拒绝重复输入');
    assert.equal(writes.length, 6);
    assert.match(messages.at(-1).text, /正在处理上一轮/);
    const priorCards = cards.length;
    inline = true;
    menu = inlineChoice(focus = 0);
    const earlyNotice = messages.length;
    await send('问题已在终端出现，企微卡片还在路上');
    assert(messages.slice(earlyNotice).some(m => /正在等待回答/.test(m.text)));
    assert.equal(writes.length, 6);
    await until(() => cards.length === priorCards + 1);
    const choice = [...im.questions.values()][0];
    assert.equal(choice.q.options[1].label, 'Other (预设选项)');
    await click(choice, '2');
    await send('等文字输入卡片期间过早发出的文字');
    await until(() => [...im.questions.values()][0]?.q.nativeText);
    assert.deepEqual(writes.slice(6), ['\x1b[B', '\x1b[B']);
    assert(!messages.some(m => /任务未完成：Claude 仍在处理/.test(m.text)));
    menu = inlineChoice(focus, '本机草稿');
    listener?.('local draft redraw');
    await until(() => !im.questions.size);
    await send('不覆盖本机题目草稿');
    assert.match(messages.at(-1).text, /本机草稿.*未提交/);
    assert.equal(writes.length, 8);
    menu = inlineChoice(focus);
    listener?.('local draft cleared');
    await until(() => [...im.questions.values()][0]?.q.nativeText);
    await send('按原问题补充文字');
    await until(() => !menu && writes.length === 10);
    assert.deepEqual(writes.slice(-2), ['\x1b[200~按原问题补充文字\x1b[201~', '\r']);
    inline = false;
    append('user', [{ type: 'tool_result', tool_use_id: 'ask', content: '按原问题补充文字' }]);
    append('assistant', [{ type: 'text', text: '其他会话的回复' }], { sessionId: 'foreign' });
    receive('第一轮最终回复');
    await until(() => messages.some(m => m.text.includes('第一轮最终回复')));
    assert(!messages.some(m => /私有旧回复|其他会话的回复/.test(m.text)));
    await send('继续第二轮'); assert.equal(writes.length, 12);
    inline = true;
    menu = inlineChoice(focus = 0);
    listener?.('fixed choice redraw');
    await until(() => [...im.questions.values()][0]?.q.options.some(option => option.label === 'Other (预设选项)'));
    await send('2');
    await until(() => !menu && writes.length === 14);
    assert.deepEqual(writes.slice(-2), ['\x1b[B', '\r'], 'Preset Other submits as a fixed choice');
    inline = false;
    receive('第二轮最终回复');
    await until(() => messages.some(m => m.text.includes('第二轮最终回复')));
    await send('/retry'); assert.equal(messages.filter(m => m.text.includes('第二轮最终回复')).length, 2);
    onPaste = () => cli.userInput(terminalId, 'local edit');
    await send('粘贴后本机接管');
    assert.equal(writes.length, 15);
    assert.match(messages.at(-1).text, /未发送回车/);
    onPaste = null; claudeState = 'empty';
    ignoreTranscript = true;
    await send('无日志的这轮');
    receive('无法匹配其轮次的回复');
    for (let i = 0; i < 100 && cli.status(terminalId).pending; i++) await delay(125);
    assert(!cli.status(terminalId).pending);
    assert.match(messages.at(-1).text, /未能确认本轮回复/);
    await send('即将撤销的消息');
    await send('/unshare'); assert(!listener && !cli.active(terminalId));
    receive('撤销后不可发送的回复');
    assert(!messages.some(m => m.text.includes('撤销后不可发送的回复')));
    assert.equal(released, 0, 'Unsharing retains local history');
    await send('迟到回复'); assert.equal(files, 0, 'A late reply must not create a different terminal');
    menu = selection(); focus = 0;
    const previousWrites = writes.length;
    await share('owner', await cli.manualTarget(terminalId));
    const third = await until(() => [...im.questions.values()][0]);
    cli.userInput(terminalId, 'local takeover');
    assert(!im.questions.has(third.token));
    await click(third, '0'); assert.equal(writes.length, previousWrites);
    await send('/retry');
    const last = await until(() => [...im.questions.values()][0]);
    process = { ...process, started: 'replacement' };
    await send(`/回答 ${last.token} 1`);
    await until(() => !cli.active(terminalId));
    assert.equal(writes.length, previousWrites, 'A matching Claude PID with a different start time never receives keys');
    assert.equal(im.routes.size, 0);
    menu = null; claudeState = 'empty';
    await share('owner', await cli.manualTarget(terminalId));
    onPaste = () => { process = { ...process, started: 'replacement while posting' }; };
    await send('进程更换时不能按回车');
    assert(!cli.active(terminalId) && writes.length === previousWrites + 1);
    assert(!messages.some(m => m.text.includes('private scrollback')));
    assert(prompts >= 5);
    console.log('PASS shared manual Claude: two prompt/response turns, questions during a turn, missing transcript, retry, draft takeover, private account, stale cards and process replacement');
  } finally { im.stop(); cli.close(terminalId); fs.rmSync(config, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
