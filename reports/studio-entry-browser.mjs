// Isolated UI fixture: never contacts a Controller or submits scientific work.
import { Cdp } from '../frontend/dsh-plugin/test/browser-smoke.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
const root = path.resolve('frontend'), delay = ms => new Promise(r=>setTimeout(r,ms));
let projects = [{project_id:'p-one', name:'BCB_Allene', description:'环加成反应研究', updated_at:'2026-08-22T15:25:47.260268+00:00',settings:{}},{project_id:'p-two',name:'催化路径比较',updated_at:'2026-11-05T10:20:00Z',settings:{}}];
const server = http.createServer((req,res)=>{
  const url = new URL(req.url,'http://fixture');
  if(url.pathname.startsWith('/api/')) {
    res.setHeader('Content-Type','application/json');
    if(req.method==='POST' && url.pathname.endsWith('/projects')) {
      let body=''; req.on('data',c=>body+=c); req.on('end',()=>{ const p={...JSON.parse(body),project_id:'p-created',settings:{}};projects.push(p);res.end(JSON.stringify(p)); });return;
    }
    res.end(JSON.stringify({ok:true,projects,jobs:[],items:[]}));return;
  }
  const target = path.resolve(root,'.'+decodeURIComponent(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
  if(!target.startsWith(root+path.sep)||!fs.existsSync(target)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',target.endsWith('.js')?'text/javascript':target.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(target));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'acp-studio-ui-'));
const browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run','--disable-background-networking','about:blank'],{stdio:'ignore',windowsHide:true});
let cdp;
try {
  const portFile=path.join(profile,'DevToolsActivePort');
  for(let i=0;i<100&&!fs.existsSync(portFile);i++)await delay(100);
  const port=fs.readFileSync(portFile,'utf8').split('\n')[0];
  const tabs=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp=await Cdp.open(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
  await cdp.call('Runtime.enable');await cdp.call('Page.enable');
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await cdp.call('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/next/`});
  for(let i=0;i<100&&!await cdp.evaluate('!!window.ACPShell?.projectSwitcher');i++)await delay(100);
  await delay(1800);
  const shot=async name=>fs.writeFileSync(`reports/studio-${name}.png`,Buffer.from((await cdp.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
  assert.equal(await cdp.evaluate('document.querySelectorAll(".acp-recent-project").length'),2);
  await shot('welcome');
  await cdp.evaluate('ACPShell.projectSwitcher.managementPage()');await delay(150);
  assert.equal(await cdp.evaluate('document.querySelectorAll(".acp-project-page-row").length'),2);
  assert.equal(await cdp.evaluate('document.querySelector(".acp-project-page time").textContent.includes("T")'),false);
  await shot('projects');
  await cdp.evaluate('ACPShell.projectSwitcher.createPage()');await delay(70);
  assert.equal(await cdp.evaluate('document.activeElement.name'),'name');
  await shot('create');
  await cdp.evaluate('document.querySelector(".acp-project-modal input[name=name]").value="新的反应研究";document.querySelector(".acp-project-modal form").requestSubmit()');
  await delay(600);
  assert.equal(await cdp.evaluate('!!document.querySelector(".acp-project-modal")'),false);
  assert.equal(await cdp.evaluate('ACPShell.context.getSnapshot().projectId'),'p-created');
  assert.equal(await cdp.evaluate('getComputedStyle(document.querySelector(".acp-import-paper")).backgroundColor'),'rgb(9, 11, 16)');
  await shot('structure');
  await cdp.evaluate('document.querySelectorAll(".acp-canvas-modes button")[1].click()');
  assert.equal(await cdp.evaluate('document.querySelector(".acp-canvas-body").hidden'),true);
  await cdp.evaluate(`(()=>{const dt=new DataTransfer();dt.items.add(new File(['ORCA TERMINATED NORMALLY'],'example.out',{type:'text/plain'}));document.querySelector('.acp-file-drop').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));})()`);
  await delay(100);
  assert.equal(await cdp.evaluate('document.querySelectorAll(".acp-result-inventory-row").length'),1);
  assert.equal(await cdp.evaluate('document.querySelector(".acp-result-preview button").disabled'),true);
  await shot('results');
  for(const width of [390,768,1440]) {
    await cdp.call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await delay(100);
    assert.equal(await cdp.evaluate('document.documentElement.scrollWidth<=innerWidth'),true,`${width}px viewport overflow`);
  }
  await shot('results-desktop');
  await cdp.evaluate('ACPShell.projectSwitcher.managementPage();ACPShell.projectSwitcher.createPage()');
  await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await cdp.evaluate('!!document.querySelector(".acp-project-modal")'),false);
  await cdp.evaluate('ACPShell.projectSwitcher.openProject("p-created",true)');
  await cdp.call('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:false});
  await delay(100);
  await cdp.evaluate('document.querySelectorAll(".acp-canvas-modes button")[0].click()');
  assert.equal(await cdp.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
  await shot('structure-mobile');
  await cdp.evaluate('ACPShell.projectSwitcher.managementPage()');await delay(100);
  assert.equal(await cdp.evaluate('document.documentElement.scrollWidth<=innerWidth'),true);
  await shot('projects-mobile');
  await cdp.evaluate('ACPShell.projectSwitcher.createPage()');await delay(100);
  assert.equal(await cdp.evaluate('document.querySelector(".acp-project-create").getBoundingClientRect().width<=innerWidth'),true);
  await shot('create-mobile');
  const errors=cdp.events.filter(e=>e.method==='Runtime.exceptionThrown');assert.equal(errors.length,0,JSON.stringify(errors));
  console.log('PASS: recent projects, management, modal creation, real project focus, dark structure surface, mode switching, file drop, disabled unsupported publication, 390/768/1440px, no page errors.');
} finally {
  if(cdp)cdp.close();browser.kill();server.close();
}
