// Fotografa una pagina con Chrome: node shot.mjs pagina.html larghezza altezza scala uscita1.png:#hash1 uscita2.png:#hash2 …
import {spawn} from 'child_process'; import {mkdtempSync, writeFileSync, rmSync} from 'fs'; import {tmpdir} from 'os'; import path from 'path';
const [,, page, W, H, scale, ...outs] = process.argv; const dir = mkdtempSync(path.join(tmpdir(),'lampo-chrome-'));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless=new','--remote-debugging-port=0','--no-first-run','--hide-scrollbars','--allow-file-access-from-files','--user-data-dir='+dir,'about:blank']);
const url = await new Promise((r,x)=>{ let s=''; chrome.stderr.on('data',d=>{ s+=d; const m=s.match(/ws:\/\/\S+/); if (m) r(m[0]); }); setTimeout(()=>x(new Error('Chrome non parte: '+s.slice(0,300))),20000); });
const ws = new WebSocket(url); await new Promise(r=>ws.onopen=r); let n=0; const wait=new Map();
ws.onmessage=e=>{const r=JSON.parse(e.data); if (r.id) wait.get(r.id)(r);};
const send=(method,params={},sessionId)=>new Promise(r=>{const id=++n; wait.set(id,r); ws.send(JSON.stringify({id,method,params,sessionId}));});
const {result:{targetId}} = await send('Target.createTarget',{url:'about:blank'}); const {result:{sessionId:s}} = await send('Target.attachToTarget',{targetId,flatten:true});
await send('Emulation.setDeviceMetricsOverride',{width:+W,height:+H,deviceScaleFactor:+scale,mobile:false},s); await send('Emulation.setDefaultBackgroundColorOverride',{color:{r:0,g:0,b:0,a:0}},s);
for (const o of outs) { const i=o.indexOf(':#'); const file=i<0?o:o.slice(0,i), hash=i<0?'':o.slice(i+1);
  await send('Page.navigate',{url:'about:blank'},s); await send('Page.navigate',{url:'file://'+path.resolve(page)+hash},s); await new Promise(r=>setTimeout(r,700));
  await send('Runtime.evaluate',{expression:'Promise.all([document.fonts.ready,...[...document.images].map(i=>i.decode().catch(()=>0))])',awaitPromise:true},s);
  const {result:{data}} = await send('Page.captureScreenshot',{format:'png'},s); writeFileSync(file, Buffer.from(data,'base64')); console.log(file); }
await send('Browser.close'); await new Promise(r=>setTimeout(r,500)); chrome.kill(); rmSync(dir,{recursive:true,force:true}); process.exit(0);
