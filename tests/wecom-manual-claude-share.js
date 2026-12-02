'use strict';
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { inspectShareableClaude } = require('../electron/terminal-process');
const { CLISessions } = require('../electron/cli-session');
const { parseMenu } = require('../electron/cli-native-interaction');
const { WecomService } = require('../electron/wecom-service');
const row = (ProcessId, ParentProcessId, Name, CommandLine = '', CreationDate = 'start-time') => ({ ProcessId, ParentProcessId, Name, CommandLine, CreationDate });
const terminalId = 't1';
const selection = (focus = 0) => parseMenu(['选择报告格式？', `${focus === 0 ? '❯' : ' '} 1. Markdown`, `${focus === 1 ? '❯' : ' '} 2. 文本`, 'Enter to select · Esc to cancel']);
const textMenu = () => parseMenu(['报告标题写什么？', '❯ ', 'Enter to submit · Esc to cancel']);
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
  let prompts = 0, files = 0, released = 0;
  const cards = [], messages = [], writes = [];
  const terminal = {
    identity: { pid: 10 }, environment: { os: 'windows', cwd: 'C:\\demo' },
    readQuestion: async () => ({ menu, idle: false }),
    subscribeOutput: fn => { listener = fn; return () => { listener = null; }; },
    input: key => {
      writes.push(key);
      if (key === '\x1b[B') { menu = selection(++focus); }
      else if (key === '\r') { menu = next ? textMenu() : null; next = false; }
      listener?.('redraw');
    },
    output: () => 'private scrollback',
  };
  const cli = new CLISessions({
    target: () => terminal, inspectManual: async () => process,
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
    await send('/list'); assert(messages.some(m => m.text.includes('Claude 共享（仅答题）')));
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
    for (const cmd of ['/stop','/aiquit','/permiss','/content','/claude']) await send(cmd);
    assert(im.questions.has(second.token), 'Blocked commands never become free-text replies');
    await send('不打断终端\r\n直接接着答');
    await until(() => writes.length === 4);
    assert.deepEqual(writes.slice(-2), ['\x1b[200~不打断终端\n直接接着答\x1b[201~', '\r']);
    await click(first, '1'); assert.equal(writes.length, 4);
    await send('这不是问题的回复'); assert.equal(prompts, 0);
    await send('/取消共享'); assert(!listener && !cli.active(terminalId));
    assert.equal(released, 0, 'Unsharing retains local history');
    await send('迟到回复'); assert.equal(files, 0, 'A late reply must not create a different terminal');
    menu = selection(); focus = 0;
    await share('owner', await cli.manualTarget(terminalId));
    const third = await until(() => [...im.questions.values()][0]);
    cli.userInput(terminalId, 'local takeover');
    assert(!im.questions.has(third.token));
    await click(third, '0'); assert.equal(writes.length, 4);
    await send('/retry');
    const last = await until(() => [...im.questions.values()][0]);
    process = { ...process, started: 'replacement' };
    await send(`/回答 ${last.token} 1`);
    await until(() => !cli.active(terminalId));
    assert.equal(writes.length, 4, 'A matching Claude PID with a different start time never receives keys');
    assert.equal(im.routes.size, 0);
    assert(!messages.some(m => m.text.includes('private scrollback')));
    console.log('PASS shared manual Claude: safe attach, current/next question, private account, no launch/exit/prompt, stale-card rejection, process replacement and local history isolation');
  } finally { im.stop(); cli.close(terminalId); }
})().catch(e => { console.error(e); process.exitCode = 1; });
