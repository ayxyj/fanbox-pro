'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, offscreen: true } });
  win.webContents.on('console-message', details => {
    if (details.level === 'error') console.error(details.message);
  });
  const evaluate = async source => {
    const result = await win.webContents.executeJavaScript(`(async()=>{try{return {value:await eval(${JSON.stringify(source)})}}catch(e){return {error:e.stack||String(e)}}})()`);
    if (result.error) throw Error(result.error);
    return result.value;
  };
  try {
    await win.loadURL('data:text/html;charset=utf-8,<div id="main-body"><div id="terminal">Terminal</div><div id="ssh">SSH</div><div id="term-tabs"></div></div><aside id="sidebar"><div id="gs-nav-section"></div></aside>');
    for (const f of ['public/style.css', 'public/remote-workspace.css', 'public/dialog-ui.css']) await win.webContents.insertCSS(fs.readFileSync(f, 'utf8'));
    await win.webContents.executeJavaScript(`
      window.calls=[]; window.notices=[]; window.handlers={}; window.routes=[];
      window.fanboxEnv={platform:'win32'}; window.remoteUI={}; window.toast=text=>notices.push(text);
      window.fanboxRemote={ on:(event,fn)=>handlers[event]=fn, call:async(action,args)=>{
        calls.push({action,args});
        if(action==='im-state')return {ok:true,value:{routes}};
        if(action==='im-share-options')return {ok:true,value:{users:['alice','bob'],cwd:'D:/demo'}};
        if(action==='im-share-terminal'){
          const approved=await new Promise(resolve=>{
            window.resolveApproval=resolve;
            handlers.approval({token:'fixture-approval',kind:'share_claude',message:'共享此 Claude 会话到企业微信',userid:args.userid,cwd:'D:/demo'});
          });
          if(!approved)return {ok:true,value:{cancelled:true}};
          routes=[{sessionId:args.sessionId,shareOnly:true}];handlers.im({routes});return {ok:true,value:{number:5}};
        }
        if(action==='approval-reply'){resolveApproval(args.approved);return {ok:true};}
        if(action==='im-terminal-created')return {ok:true};
        if(action==='im-unshare-terminal'){routes=[];handlers.im({routes});return {ok:true,value:{removed:true}};}
        throw Error(action);
      }};
      const fakeXterm=()=>({hasSelection:()=>false,getSelection:()=>'',attachCustomKeyEventHandler(){},modes:{mouseTrackingMode:'none'}});
      window.term={sessions:[{id:'local',xterm:fakeXterm()},{id:'remote',sshProfile:'profile',xterm:fakeXterm()}]};true;
    `);
    for (const f of ['public/dialog-ui.js', 'public/remote-workspace.js', 'public/im-workspace.js', 'public/terminal-clipboard.js']) {
      await win.webContents.executeJavaScript(fs.readFileSync(f,'utf8') + '\n;true;');
    }
    await evaluate(`(async()=>{
      document.documentElement.dataset.theme='terminal';
      const local=document.querySelector('#terminal'), ssh=document.querySelector('#ssh');
      fbTerminalClipboard.attach(term.sessions[0].xterm,local); fbTerminalClipboard.attach(term.sessions[1].xterm,ssh);
      const menu=host=>{host.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true}));return [...document.querySelectorAll('.terminal-context-menu button')];};
      window.pick=label=>menu(local).find(button=>button.textContent===label);
      window.click=async button=>{button.click();await new Promise(resolve=>setTimeout(resolve,25));};
      window.check=(v,m)=>{if(!v)throw Error(m)};
      check(!menu(ssh).some(button=>button.textContent.includes('共享')),'SSH cannot expose manual sharing');
      await click(pick('共享此 Claude 会话到企业微信'));
      check(document.querySelector('dialog[open]'),'Account picker is visible');
      const form=document.querySelector('dialog form');
      window.accountSelect=form.elements.userid;
      check(accountSelect.value===''&&accountSelect.options.length===3,'Account must be explicitly chosen');
      await click(form.querySelector('[type=submit]'));
      check(!calls.some(x=>x.action==='im-share-terminal'),'Blank account did not send IPC');
      window.continueAs=async userid=>{accountSelect.value=userid;await click(form.querySelector('[type=submit]'));};
      await continueAs('alice');
      const confirm=document.querySelector('.ui-confirm[open]');
      check(confirm?.querySelector('dl').textContent==='接收账号alice本地目录D:/demo','Verified account and cwd shown as facts');
      check(confirm.querySelector('[data-approve]').textContent==='确认共享','Explicit confirm label');
      check(document.activeElement.hasAttribute('data-cancel')&&accountSelect.disabled,'Safe focus and no account change while pending');
      check(!routes.length,'Opening confirmation has not shared the session');
    })()`);
    const previewDir = path.resolve('dist/test-data');
    fs.mkdirSync(previewDir, { recursive: true });
    const capture = async (theme, expectedBackground) => {
      const rect = await evaluate(`(async () => {
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const dialog=document.querySelector('.ui-confirm[open]');
        check(getComputedStyle(dialog).backgroundColor===${JSON.stringify(expectedBackground)},'Confirmation follows theme');
        check(dialog.querySelector('.ui-confirm-command').hidden,'No command section');
        const {x,y,width,height}=dialog.getBoundingClientRect();
        return {x:Math.floor(x),y:Math.floor(y),width:Math.ceil(width),height:Math.ceil(height)};
      })()`);
      const shot = await win.webContents.capturePage(rect);
      fs.writeFileSync(path.join(previewDir, 'claude-share-confirm-' + theme + '.png'), shot.toPNG());
    };
    await capture('terminal', 'rgb(19, 20, 16)');
    await capture('warm', 'rgb(250, 246, 239)');
    const results = await evaluate(`(async()=>{
      document.querySelector('.ui-confirm').dispatchEvent(new Event('cancel',{cancelable:true}));
      await new Promise(resolve=>setTimeout(resolve,25));
      check(document.querySelector('dialog[open]')&&!document.querySelector('.ui-confirm'),'Escape returns to the account picker');
      check(document.activeElement===accountSelect&&!accountSelect.disabled,'Focus restored to account field');
      check(notices.length===0&&!routes.length,'No share on cancel');
      await continueAs('bob');
      await click(document.querySelector('.ui-confirm [data-approve]'));
      check(!document.querySelector('dialog[open]')&&notices.at(-1).includes('#5'),'Account confirmed and session number displayed');
      await click(pick('解除企业微信共享'));
      check(pick('共享此 Claude 会话到企业微信'),'Share can be revoked and offered again');
      return calls.filter(x=>x.action.startsWith('im-share')||['approval-reply','im-unshare-terminal'].includes(x.action));
    })()`);
    assert.deepEqual(results, [
      { action: 'im-share-options', args: { sessionId: 'local' } },
      { action: 'im-share-terminal', args: { sessionId: 'local', userid: 'alice' } },
      { action: 'approval-reply', args: { token: 'fixture-approval', approved: false } },
      { action: 'im-share-terminal', args: { sessionId: 'local', userid: 'bob' } },
      { action: 'approval-reply', args: { token: 'fixture-approval', approved: true } },
      { action: 'im-unshare-terminal', args: { sessionId: 'local' } },
    ]);
    await evaluate(`(async()=>{
      const panel=document.querySelector('.remote-workspace'), main=document.querySelector('#main-body');
      const events=[];
      panel.hidden=false;
      main.classList.add('remote-page-open');
      term.openInDir=async(cwd,{shell})=>{
        events.push(['open',cwd,shell]);
        if(cwd==='D:/broken')return {dead:true};
        term.active='wechat';
        return {id:'wechat'};
      };
      term.renderTabs=()=>{};
      term.fitActive=()=>{};
      term.maximized=true;
      term.toggleMax=state=>{term.maximized=state;};
      window.previewMaximized=false;
      window.navigate=async cwd=>events.push(['browse',cwd]);
      remoteUI.openAI=()=>{throw Error('A new WeCom terminal must open the file pane');};
      await handlers['im-create-terminal']({token:'new',cwd:'D:/我的项目',project:'我的项目',shell:'powershell'});
      check(panel.hidden&&!main.classList.contains('remote-page-open')&&!term.maximized,'File pane visible');
      check(JSON.stringify(events)===JSON.stringify([['open','D:/我的项目','powershell'],['browse','D:/我的项目']]),'New terminal and browser use the same folder');
      check(calls.at(-1).args.sessionId==='wechat','Bridge registered the terminal');
      await handlers['im-create-terminal']({token:'failed',cwd:'D:/broken',shell:'cmd'});
      check(calls.at(-1).args.error==='本地终端启动失败'&&events.length===3,'Failed terminal does not navigate');
    })()`);
    console.log('PASS Windows terminal context menu, explicit account choice, cancel confirmation, share and unshare, SSH exclusion');
    console.log('PASS WeCom terminal opens project folder without opening the AI panel');
  } finally { win.destroy(); app.quit(); }
}).catch(error => { console.error(error); app.exit(1); });
