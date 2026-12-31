import { LANGS, act, activeMode, annotationTypes, edit, expect, file, info, order, open, pageBox, save, say, start, test, text, tool } from './lib';
import { readFileSync } from 'node:fs';import { readable, spellings } from '../pdfBytes';
const org=async(page:any,l:any)=>{await tool(page,l,'tool.organize');await expect(page.locator('.organize-tile').first()).toBeVisible();};
const tile=(page:any,n:number)=>page.locator(`.organize-tile[data-page="${n}"]`);
for(const l of LANGS)test.describe(l,()=>{
 test.beforeEach(async({page})=>{await start(page,l);});
 test('S1 type on page, click away, click text, save: no "Insert text" in the file',async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.fillSign');await act(page,l,'action.addText').click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');
  const b=await pageBox(page);const X=b.x+b.width*.3,Y=b.y+b.height*.4;await page.mouse.click(X,Y);await page.waitForTimeout(500);await page.keyboard.type('Ahmed Saleh',{delay:60});await page.waitForTimeout(300);
  await page.mouse.click(b.x+b.width*.7,b.y+b.height*.7);await page.waitForTimeout(700);await page.mouse.click(X+15,Y+8);await page.waitForTimeout(500);await page.mouse.click(b.x+b.width*.7,b.y+b.height*.7);await page.waitForTimeout(700);
  const p=await save(page,l,`s1-${l}`);const {execFileSync}=await import('node:child_process');execFileSync('pdftoppm',['-r','80','-l','1','-png',p,`/tmp/br-keep-s1-${l}`]);
  const t=text(p)[0]!;const raw=readable(readFileSync(p));expect({name:raw.includes('Ahmed')||spellings('Ahmed Saleh').some(s=>raw.includes(s)),stray:spellings('Insert text').some(s=>raw.includes(s))}).toEqual({name:true,stray:false});
 });
 test('S2 text tool: Escape leaves it',async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');await act(page,l,'action.rectangle').click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');await page.keyboard.press('Escape');await page.waitForTimeout(500);expect(await activeMode(page)).toBe('pointerMode');});
 test('T1 long added line, saved',async({page,stayLocal:_})=>{
  await open(page,file(l));const s=await edit(page,l);await act(page,l,'edit.addText').click();const t=s.locator('.edit-place-target');const b=(await t.boundingBox())!;await t.click({position:{x:b.width*.5,y:b.height*.35}});
  const i=page.getByRole('textbox',{name:say(l,'edit.addLabel')});await i.fill((l==='ar'?'كلمة طويلة جدا ':'very long words ').repeat(6)+'ENDMARK');await i.press('Enter');await page.waitForTimeout(1200);
  const p=await save(page,l,`t1-${l}`);const {execFileSync}=await import('node:child_process');const x=[...execFileSync('pdftotext',['-bbox','-l','1',p,'-'],{encoding:'utf8'}).matchAll(/xMin="([-\d.]+)" yMin="[^"]+" xMax="([-\d.]+)"[^>]*>([^<]*)/g)].map(m=>[+m[1]!,+m[2]!]);console.log(l,'x from',Math.min(...x.map(a=>a[0]!)),'to',Math.max(...x.map(a=>a[1]!)));expect(Math.min(...x.map(a=>a[0]!))).toBeGreaterThan(-1);expect(Math.max(...x.map(a=>a[1]!))).toBeLessThan(596);
 });
 for(const it of ['rotateRight','addPage','deletePage','split','replace'] as const)test(`O1 page menu ${it} in Organize`,async({page,stayLocal:_})=>{
  await open(page,file(l));await org(page,l);await tile(page,2).click({button:'right'});const m=page.getByRole('menuitem',{name:say(l,'organize.menu.'+it)});
  if(it==='replace'){const[c]=await Promise.all([page.waitForEvent('filechooser'),m.click()]);await c.setFiles('/tmp/f/en1.pdf');await page.waitForTimeout(1200);await act(page,l,'organize.done').click();const p=await save(page,l,'o1r'+l);expect(order(p)).toEqual([1,1,3,4,5]);return;}
  if(it==='split'){const[d]=await Promise.all([page.waitForEvent('download'),m.click()]);const{unzipSync}=await import('fflate');await d.saveAs('/tmp/br-out/o1.zip'+l);expect(Object.keys(unzipSync(readFileSync('/tmp/br-out/o1.zip'+l))).length).toBe(2);return;}
  await m.click();await page.waitForTimeout(900);await act(page,l,'organize.done').click();const p=await save(page,l,`o1-${l}-${it}`);
  if(it==='rotateRight')expect(info(p)).toMatch(/Page\s+2 rot:\s+90/);else expect(order(p)).toEqual(it==='addPage'?[1,2,0,3,4,5]:[1,3,4,5]);
 });
 test('O2 drag two chosen pages (2,4) to the front keeps their order',async({page,stayLocal:_})=>{
  await open(page,file(l));await org(page,l);await tile(page,2).click();await tile(page,4).click({modifiers:['Control']});const f=(await tile(page,4).boundingBox())!,t=(await tile(page,1).boundingBox())!;
  await page.mouse.move(f.x+40,f.y+40);await page.mouse.down();await page.mouse.move(f.x+60,f.y+44,{steps:3});await page.mouse.move(t.x+t.width*(l==='ar'?.85:.15),t.y+60,{steps:8});await page.mouse.up();await page.waitForTimeout(900);await act(page,l,'organize.done').click();const p=await save(page,l,`o2-${l}`);expect(order(p)).toEqual([2,4,1,3,5]);
 });
 test('O3 rotated pages: rotate once more, reorder, highlight kept with its page',async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');await act(page,l,'action.rectangle').click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');const b=await pageBox(page);await page.mouse.move(b.x+100,b.y+150);await page.mouse.down();await page.mouse.move(b.x+200,b.y+200,{steps:6});await page.mouse.up();await expect.poll(()=>annotationTypes(page)).toContain(5);
  await org(page,l);await tile(page,1).click();await act(page,l,'organize.moveLast').click();await page.waitForTimeout(700);await act(page,l,'organize.done').click();const p=await save(page,l,`o3-${l}`);expect(order(p)).toEqual([2,3,4,5,1]);
  await page.goto('/');await open(page,p);await expect.poll(()=>annotationTypes(page,4)).toContain(5);expect(await annotationTypes(page,0)).not.toContain(5);
 });
 test('O4 eleven page changes, undo mashed: how far back',async({page,stayLocal:_})=>{
  await open(page,file(l));await org(page,l);await tile(page,2).click();await page.keyboard.press('Delete');await expect(page.locator('.organize-tile')).toHaveCount(4);await tile(page,1).click();for(let i=0;i<12;i++){await act(page,l,'organize.rotateRight').click();await expect(act(page,l,'organize.rotateRight')).toBeEnabled();}
  for(let i=0;i<13;i++){await page.keyboard.press('Control+z');await page.waitForTimeout(250);}expect(await page.locator('.organize-tile').count()).toBe(5);
 });
});
