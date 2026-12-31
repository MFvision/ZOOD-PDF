import { createServer } from 'node:http';import { readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';import { extname } from 'node:path';
import { expect, test } from '@playwright/test';import { core } from '../pdfBytes';
const docs=new Map<number,any>();let hn=1;
const fr=(json:string,bl:Uint8Array[])=>{const t=Buffer.from(json);const u=(n:number)=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};return Buffer.concat([u(t.length),t,u(bl.length),...bl.flatMap(b=>[u(b.length),Buffer.from(b)])]);};
const un=(b:Buffer)=>{let a=0;const n=()=>{const v=b.readUInt32LE(a);a+=4;return v;};const tk=(k:number)=>{const s=b.subarray(a,a+k);a+=k;return s;};const json=tk(n()).toString();const c=n();const bl=[];for(let i=0;i<c;i++)bl.push(new Uint8Array(tk(n())));return{json,bl};};
async function host(c:string,h:any,body:Buffer){const m:any=await core();const j=()=>JSON.parse(body.toString()||'{}');
 if(c==='doc_open'){const d=m.Document.open(new Uint8Array(body),h['x-warraq-password-hex']?Buffer.from(h['x-warraq-password-hex'],'hex').toString():undefined);docs.set(hn,d);return hn++;}
 if(c==='core_call'){const{json,bl}=un(body);const op=h['x-warraq-op'];const r=h['x-warraq-handle']?docs.get(+h['x-warraq-handle']).call(op,json,bl):m.call_static(op,json,bl);return fr(r.json,r.blobs);}
 const a=j(),d=docs.get(a.handle);if(c==='doc_page_count')return d.page_count();if(c==='doc_page_size')return[...d.page_size(a.index)];if(c==='doc_metadata')return d.metadata();if(c==='doc_close'){return null;}if(c==='doc_save')return Buffer.from(d.save());
 if(c==='doc_render_page'){const r=d.render_page(a.index,a.scale);const b=Buffer.alloc(8);b.writeUInt32LE(r.width);b.writeUInt32LE(r.height,4);return Buffer.concat([b,Buffer.from(r.rgba)]);}
 return null;}
import { LANGS, order, say, info } from './lib';
const T:any={'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2'};
const OUT='/tmp/q-out';mkdirSync(OUT,{recursive:true});let srv:any,base='';
test.beforeAll(async()=>{srv=createServer((q,r)=>{const u=new URL(q.url!,'http://x');const p=decodeURIComponent(u.pathname);
 if(p==='/__w'){const c:Buffer[]=[];q.on('data',d=>c.push(d));q.on('end',()=>{writeFileSync(OUT+'/'+u.searchParams.get('n'),Buffer.concat(c));r.end('ok');});return;}
 if(p==='/__h'){const c:Buffer[]=[];q.on('data',d=>c.push(d));q.on('end',async()=>{try{const v=await host(u.searchParams.get('c')!,q.headers,Buffer.concat(c));if(Buffer.isBuffer(v)){r.writeHead(200,{'content-type':'application/octet-stream'});r.end(v);}else{r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify(v));}}catch(e:any){r.writeHead(500);r.end(String(e?.message??e));}});return;}
 const f=p.startsWith('/__f/')?'/tmp/f/'+p.slice(5):'/tmp/tauri-dist'+(p==='/'?'/index.html':p);if(!existsSync(f)){r.writeHead(404);return r.end();}
 r.writeHead(200,{'content-type':T[extname(f)]??'application/octet-stream'});r.end(readFileSync(f));});await new Promise<void>(k=>srv.listen(0,'127.0.0.1',k));base=`http://127.0.0.1:${srv.address().port}`;});
test.afterAll(()=>srv.close());
async function win(page:any,l:string,q:string,files:string[],tl:string|null,tag:string){
 page.on('pageerror',(e:any)=>console.log('PAGEERR',e.message));
 await page.addInitScript(({l,files,tl,tag}:any)=>{localStorage.setItem('warraq.preferences',JSON.stringify({lang:l,theme:'light'}));
  const cb=new Map();const ls:any[]=[];let n=1;const g:any=globalThis;g.__calls=[];g.__emit=(e:string,p:any)=>ls.filter(x=>x.event===e).forEach(x=>cb.get(x.handler)?.({event:e,payload:p}));
  g.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'quick'}},transformCallback(f:any){cb.set(n,f);return n++;},unregisterCallback(){},async invoke(c:string,a:any,o:any){
   g.__calls.push({c,a:a instanceof Uint8Array?a.length:a});
   if(c==='plugin:event|listen'){ls.push(a);return ls.length;}
   if(c==='quick_job')return{tool:tl,files};if(c==='ring_take')return files;if(c==='ring_phone')return false;
   if(c==='read_file_bytes')return(await fetch('/__f/'+encodeURIComponent(a.path.split('/').pop()))).arrayBuffer();
   if(c==='batch_write'){const nm=decodeURIComponent(o.headers['x-warraq-name']);await fetch('/__w?n='+encodeURIComponent(tag+'__'+nm),{method:'POST',body:a});return'/tmp/f/'+nm;}
   if(c.startsWith('doc_')||c==='core_call'){const raw=a instanceof Uint8Array||a instanceof ArrayBuffer;const x=await fetch('/__h?c='+c,{method:'POST',headers:o?.headers??{},body:raw?a:JSON.stringify(a)});if(!x.ok)throw await x.text();return x.headers.get('content-type')==='application/json'?x.json():x.arrayBuffer();}
   if(c==='core_version')return'1';if(c==='core_engine')return'pdfium+hayro';return null;}};},{l,files:files.map(f=>({name:f,path:'/tmp/f/'+f,size:statSync('/tmp/f/'+f).size})),tl,tag});
 await page.goto(base+'/index.html?'+q);}
const calls=(p:any,c:string)=>p.evaluate((c:string)=>(globalThis as any).__calls.filter((x:any)=>x.c===c).map((x:any)=>x.a),c);
for(const l of LANGS)test.describe(l,()=>{
 const run=(page:any,n=1)=>page.getByRole('button',{name:say(l,'quick.run',{count:n})});
 test('Q1 extract typed 2,4 then run',async({page})=>{await win(page,l,'quick=1',[l+'5.pdf'],'extract','q1'+l);const i=page.locator('.quick-options input.text-input[dir=ltr]').first();await i.fill('٢، ٤');await page.waitForTimeout(700);await page.screenshot({path:`/tmp/br-out/q1-${l}.png`});await run(page).click();await expect.poll(async()=>(await calls(page,'batch_write')).length).toBe(1);await page.waitForTimeout(500);const f=(await import('node:fs')).readdirSync(OUT).filter(x=>x.startsWith('q1'+l+'__'))[0]!;expect(order(OUT+'/'+f)).toEqual([2,4]);});
 test('Q2 split 620 pages, one page each: every page is in a file',async({page})=>{await win(page,l,'quick=1',['en620.pdf'],'split','q2'+l);await page.waitForTimeout(800);await run(page).click();await expect.poll(async()=>(await calls(page,'quick_outcome')).length,{timeout:50000}).toBe(1);console.log(l,'said:',await page.locator('.quick-summary').innerText().catch(()=>'closed'));expect((await calls(page,'batch_write')).length).toBe(620);});
 test('Q3 split size: clear the box, type 5',async({page})=>{await win(page,l,'quick=1',[l+'5.pdf'],'split','q3'+l);const i=page.locator('input[type=number]');await i.click();await i.press('End');await i.press('Backspace');await i.press('3');console.log(l,'box shows',await i.inputValue());expect(await i.inputValue()).toBe('3');});
 test('Q4 ranges past the end, "1-2 , 9" and gaps: told?',async({page})=>{await win(page,l,'quick=1',[l+'5.pdf'],'split','q4'+l);await page.locator('input[type=radio]').nth(1).check();await page.locator('.quick-options input[dir=ltr]').fill('1-2, 9-12');await run(page).click();await page.waitForTimeout(2500);console.log(l,'files',(await calls(page,'batch_write')).length,await page.locator('main').innerText().catch(()=>'')); });
 test('Q5 extract page 9 of 5: clear answer',async({page})=>{await win(page,l,'quick=1',[l+'5.pdf'],'extract','q5'+l);await page.locator('.quick-options input[dir=ltr]').first().fill('9');await run(page).click();await page.waitForTimeout(2500);console.log(l,(await page.locator('main').innerText()).replace(/\n/g,' | '));});
 test('Q6 locked file extract asks password, wrong then right',async({page})=>{await win(page,l,'quick=1',['locked.pdf'],'extract','q6'+l);await page.waitForTimeout(500);await page.locator('.quick-options input[dir=ltr]').first().fill('2');await run(page).click();await page.waitForTimeout(1200);const pw=page.locator('input[type=password]');await pw.fill('bad');await run(page).click();await page.waitForTimeout(1200);console.log(l,(await page.locator('main').innerText()).replace(/\n/g,' | '));await pw.fill('secret');await run(page).click();await expect.poll(async()=>(await calls(page,'batch_write')).length).toBe(1);});
 test('R1 ring at every angle: what lights is what runs',async({page})=>{await page.setViewportSize({width:420,height:420});await win(page,l,'ring=1',[l+'5.pdf'],null,'r1'+l);await page.waitForFunction(()=>(globalThis as any).__calls.filter((c:any)=>c.c==='plugin:event|listen').length>=5);
  const em=(e:string,p:any)=>page.evaluate(([e,p]:any)=>(globalThis as any).__emit(e,p),[e,p]);
  await em('ring://show',null);await em('ring://files',{names:[l+'5.pdf']});await page.waitForTimeout(400);
  const n=await page.locator('.ring-segment').count();const bad:string[]=[];
  for(let k=0;k<n;k++){const a=k*2*Math.PI/n;await em('ring://over',{x:210+97*Math.sin(a),y:210-97*Math.cos(a),scale:2});await page.waitForTimeout(80);const lit=await page.locator('.ring-segment').evaluateAll((s:any)=>s.map((x:any,i:number)=>x.classList.contains('ring-segment-over')?i:-1).filter((i:number)=>i>=0));if(String(lit)!==String(k))bad.push(`${k}->${lit}`);}
  await page.screenshot({path:`/tmp/br-out/r1-${l}.png`});
  const labels=await page.locator('.ring-segment').evaluateAll((s:any)=>s.map((x:any)=>x.getAttribute('aria-label')));console.log(l,labels.join(' / '),'text overflow:',await page.locator('.ring-segment').evaluateAll((s:any)=>s.map((x:any)=>{const t=x.querySelector('text').getBBox().width;return Math.round(t)})));
  const k=labels.indexOf(say(l,'quick.short.rotate'));const a=k*2*Math.PI/n;if(k>=0){await em('ring://drop',{x:210+97*Math.sin(a),y:210-97*Math.cos(a),scale:2});await expect.poll(async()=>(await calls(page,'ring_done')).length,{timeout:15000}).toBe(1);const f=(await import('node:fs')).readdirSync(OUT).filter(x=>x.startsWith('r1'+l+'__'))[0]!;expect(info(OUT+'/'+f)).toMatch(/Page\s+1 rot:\s+90/);}
  expect(bad).toEqual([]);});
 test('R2 ring combine good + broken file: said failed, no half file',async({page})=>{await page.setViewportSize({width:420,height:420});await win(page,l,'ring=1',['en5.pdf','broken.pdf'],null,'r2'+l);await page.waitForFunction(()=>(globalThis as any).__calls.filter((c:any)=>c.c==='plugin:event|listen').length>=5);
  const em=(e:string,p:any)=>page.evaluate(([e,p]:any)=>(globalThis as any).__emit(e,p),[e,p]);await em('ring://files',{names:['en5.pdf','broken.pdf']});await em('ring://hold',null);await page.waitForTimeout(400);
  await page.getByRole('button',{name:say(l,'quick.short.combine'),exact:true}).click();await expect.poll(async()=>(await calls(page,'ring_done')).length,{timeout:15000}).toBe(1);console.log(l,JSON.stringify(await calls(page,'ring_done')));expect((await calls(page,'batch_write')).length).toBe(0);});
});
test('R3 Convert half circle: every format lights where it is drawn (screen point turned to host point)',async({page})=>{await page.setViewportSize({width:420,height:420});await win(page,'ar','ring=1',['ar5.pdf'],null,'r3');await page.waitForFunction(()=>(globalThis as any).__calls.filter((c:any)=>c.c==='plugin:event|listen').length>=5);
 const em=(e:string,p:any)=>page.evaluate(([e,p]:any)=>(globalThis as any).__emit(e,p),[e,p]);await em('ring://files',{names:['ar5.pdf']});const a=Math.PI/4;await em('ring://over',{x:210+97*Math.sin(a),y:210-97*Math.cos(a),scale:1});await page.waitForTimeout(900);
 const boxes=await page.locator('.ring-sub text').evaluateAll((s:any)=>s.map((x:any)=>{const r=x.getBoundingClientRect();return[r.x+r.width/2,r.y+r.height/2];}));const lit=[];for(const [x,y] of boxes){await em('ring://over',{x,y,scale:await page.evaluate(()=>devicePixelRatio)});await page.waitForTimeout(80);lit.push(await page.locator('.ring-sub').evaluateAll((s:any)=>s.findIndex((x:any)=>x.classList.contains('ring-sub-over'))));}
 expect(lit).toEqual(boxes.map((_:any,i:number)=>i));});
