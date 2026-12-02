'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const assert = require('node:assert/strict');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadURL('data:text/html;charset=utf-8,<div id="terminal">Terminal</div><div id="ssh">SSH</div>');
    await win.webContents.executeJavaScript(`
      window.calls=[]; window.notices=[]; window.handlers={}; window.routes=[];
      window.fanboxEnv={platform:'win32'}; window.remoteUI={}; window.toast=text=>notices.push(text);
      window.fanboxRemote={ on:(event,fn)=>handlers[event]=fn, call:async(action,args)=>{
        calls.push({action,args});
        if(action==='im-state')return {ok:true,value:{routes}};
        if(action==='im-share-options')return {ok:true,value:{users:['alice','bob'],cwd:'D:/demo'}};
        if(action==='im-share-terminal'){
          if(args.userid==='alice')return {ok:true,value:{cancelled:true}};
          routes=[{sessionId:args.sessionId,shareOnly:true}];handlers.im({routes});return {ok:true,value:{number:5}};
        }
        if(action==='im-unshare-terminal'){routes=[];handlers.im({routes});return {ok:true,value:{removed:true}};}
        throw Error(action);
      }};
      const fakeXterm=()=>({hasSelection:()=>false,getSelection:()=>'',attachCustomKeyEventHandler(){},modes:{mouseTrackingMode:'none'}});
      window.term={sessions:[{id:'local',xterm:fakeXterm()},{id:'remote',sshProfile:'profile',xterm:fakeXterm()}]};true;
    `);
    for (const f of ['public/im-workspace.js', 'public/terminal-clipboard.js']) await win.webContents.executeJavaScript(fs.readFileSync(f,'utf8'));
    const results = await win.webContents.executeJavaScript(`(async()=>{
      const local=document.querySelector('#terminal'), ssh=document.querySelector('#ssh');
      fbTerminalClipboard.attach(term.sessions[0].xterm,local); fbTerminalClipboard.attach(term.sessions[1].xterm,ssh);
      const menu=host=>{host.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));return [...document.querySelectorAll('.terminal-context-menu button')];};
      const pick=label=>menu(local).find(button=>button.textContent===label);
      const click=async button=>{button.click();await new Promise(resolve=>setTimeout(resolve,25));};
      const assert=(v,m)=>{if(!v)throw Error(m)};
      assert(!menu(ssh).some(button=>button.textContent.includes('共享')),'SSH cannot expose manual sharing');
      await click(pick('共享此 Claude 会话到企业微信'));
      assert(document.querySelector('dialog[open]'),'Account picker is visible');
      const form=document.querySelector('dialog form'), select=form.elements.userid;
      assert(select.value===''&&select.options.length===3,'Account must be explicitly chosen');
      await click(form.querySelector('[type=submit]'));
      assert(!calls.some(x=>x.action==='im-share-terminal'),'Blank account did not send IPC');
      select.value='alice';await click(form.querySelector('[type=submit]'));
      assert(document.querySelector('dialog[open]'),'Native confirmation cancelled without false success');
      assert(notices.length===0,'No toast on cancel');
      select.value='bob';await click(form.querySelector('[type=submit]'));
      assert(!document.querySelector('dialog[open]')&&notices.at(-1).includes('#5'),'Account confirmed and session number displayed');
      await click(pick('解除企业微信共享'));
      assert(pick('共享此 Claude 会话到企业微信'),'Share can be revoked and offered again');
      return calls.filter(x=>x.action.startsWith('im-share')||x.action==='im-unshare-terminal');
    })()`);
    assert.deepEqual(results, [
      { action: 'im-share-options', args: { sessionId: 'local' } },
      { action: 'im-share-terminal', args: { sessionId: 'local', userid: 'alice' } },
      { action: 'im-share-terminal', args: { sessionId: 'local', userid: 'bob' } },
      { action: 'im-unshare-terminal', args: { sessionId: 'local' } },
    ]);
    console.log('PASS Windows terminal context menu, explicit account choice, cancel confirmation, share and unshare, SSH exclusion');
  } finally { win.destroy(); app.quit(); }
}).catch(error => { console.error(error); app.exit(1); });
