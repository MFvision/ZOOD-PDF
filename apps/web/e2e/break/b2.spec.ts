import { LANGS, act, activeMode, annotationTypes, edit, expect, file, order, open, pageBox, save, say, start, test, text, tool } from './lib';
import { unzipSync } from 'fflate';import { readFileSync } from 'node:fs';
const tile=(page:any,n:number)=>page.locator(`.organize-tile[data-page="${n}"]`);
for(const l of LANGS)test.describe(l,()=>{
 test.beforeEach(async({page})=>{await start(page,l);});
 test('D1 undo button after closing Edit',async({page,stayLocal:_})=>{
  await open(page,file(l));const s=await edit(page,l);await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill('ZZTOP');await a.press('Control+Enter');await expect(s.locator('.text-layer')).toContainText('ZZTOP');
  const u=()=>page.getByRole('toolbar').getByRole('button',{name:say(l,'edit.undo'),exact:true}).first();
  console.log(l,'in edit undo enabled',await u().isEnabled());
  await page.getByRole('button',{name:say(l,'tool.back')}).click();await page.waitForTimeout(1500);console.log(l,'after closing undo enabled',await u().isEnabled());
  await edit(page,l);await page.waitForTimeout(500);console.log(l,'back in Edit undo enabled',await u().isEnabled());
 });
 for(const [k,ty] of [['highlight',9],['underline',10],['strikeout',12]] as const)test(`M1 ${k} over a line, undo, redo, save`,async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');await act(page,l,'action.'+k).click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');
  const b=await pageBox(page);const sc=b.width/595;const y=b.y+ (l==='ar'?77:75)*sc;const xs=l==='ar'?[540,200]:[40,400];
  await page.mouse.move(b.x+xs[0]!*sc,y);await page.mouse.down();await page.mouse.move(b.x+xs[1]!*sc,y,{steps:12});await page.mouse.up();
  await page.waitForTimeout(500);await page.screenshot({path:`/tmp/br-out/m1-${l}-${k}.png`});
  await expect.poll(()=>annotationTypes(page)).toContain(ty);
  await page.keyboard.press('Control+z');await expect.poll(()=>annotationTypes(page)).not.toContain(ty);
  await page.keyboard.press('Control+Shift+z');await expect.poll(()=>annotationTypes(page)).toContain(ty);
  const p=await save(page,l,`m1-${l}-${k}`);const raw=readFileSync(p,'latin1');expect(raw.includes('/Subtype/'+k[0]!.toUpperCase())||new RegExp('/Subtype ?/(Highlight|Underline|StrikeOut)').test(raw)).toBe(true);
 });
 for(const [k,ty] of [['rectangle',5],['arrow',4],['draw',15],['textBox',3]] as const)test(`M2 ${k}: draw, Delete key removes, undo brings back`,async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');await act(page,l,'action.'+k).click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');
  const b=await pageBox(page);const X=b.x+b.width*.3,Y=b.y+b.height*.4;
  if(k==='textBox'){await page.mouse.click(X,Y);await page.waitForTimeout(400);await page.keyboard.type(l==='ar'?'ملاحظة أحمد':'Note Ahmed',{delay:40});await page.mouse.click(b.x+20,b.y+b.height*.5);}
  else{await page.mouse.move(X,Y);await page.mouse.down();await page.mouse.move(X+120,Y+60,{steps:8});await page.mouse.up();}
  await expect.poll(()=>annotationTypes(page)).toContain(ty);await page.waitForTimeout(900);
  if((await activeMode(page))!=='pointerMode')await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await page.mouse.click(b.x+20,b.y+b.height*.6);await page.waitForTimeout(300);
  if(k==='rectangle')await page.mouse.click(X+1,Y+30);else await page.mouse.click(k==='textBox'?X+15:X+60,k==='textBox'?Y+8:Y+30);
  await page.waitForTimeout(500);await page.screenshot({path:`/tmp/br-out/m2-${l}-${k}.png`});
  await page.keyboard.press('Delete');await page.waitForTimeout(700);const gone=!(await annotationTypes(page)).includes(ty);
  await page.keyboard.press('Control+z');await page.waitForTimeout(700);const back=(await annotationTypes(page)).includes(ty);
  expect({gone,back}).toEqual({gone:true,back:gone});
 });
 test('T1 very long added line stays on the page',async({page,stayLocal:_})=>{
  await open(page,file(l));const s=await edit(page,l);await act(page,l,'edit.addText').click();const t=s.locator('.edit-place-target');const b=(await t.boundingBox())!;await t.click({position:{x:b.width*.5,y:b.height*.35}});
  const i=page.getByRole('textbox',{name:say(l,'edit.addLabel')});await i.fill((l==='ar'?'كلمة طويلة جدا ':'very long words ').repeat(9)+'ENDMARK');await i.press('Enter');await page.waitForTimeout(1500);await page.screenshot({path:`/tmp/br-out/t1-${l}.png`});
  await save(page,l,`t1-${l}`);
 });
 test('T2 longer paragraph pushes over the next one?',async({page,stayLocal:_})=>{
  await open(page,file(l));const s=await edit(page,l);await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');
  await a.fill((l==='ar'?'هذا نص أطول بكثير من النص الأصلي في هذه الفقرة. ':'This is far longer than the text that was here before. ').repeat(8));await a.press('Control+Enter');await page.waitForTimeout(1500);await page.screenshot({path:`/tmp/br-out/t2-${l}.png`});await save(page,l,`t2-${l}`);
 });
 test('T3 emptied paragraph goes, undo brings it back',async({page,stayLocal:_})=>{
  await open(page,file(l));const s=await edit(page,l);const layer=s.locator('.text-layer');const was=await layer.textContent();await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill('');await a.press('Control+Enter');await page.waitForTimeout(1000);
  const now=await layer.textContent();await page.keyboard.press('Control+z');await page.waitForTimeout(1000);expect(now!.length).toBeLessThan(was!.length);expect(await layer.textContent()).toBe(was);
 });
 test('P1 split 620 pages one each',async({page,stayLocal:_})=>{
  await open(page,'/tmp/f/en620.pdf');await tool(page,l,'tool.organize');await expect(page.locator('.organize-tile')).toHaveCount(620);
  const[d]=await Promise.all([page.waitForEvent('download',{timeout:50000}),act(page,l,'organize.splitRun').click()]);await d.saveAs(`/tmp/br-out/p1-${l}.zip`);expect(Object.keys(unzipSync(readFileSync(`/tmp/br-out/p1-${l}.zip`))).length).toBe(620);
 });
 test('P2 protected file: delete a page, save, still protected and right',async({page,stayLocal:_})=>{
  await page.locator('input[type="file"]').first().setInputFiles('/tmp/f/locked.pdf');await page.locator('input[type="password"]').fill('secret');await page.keyboard.press('Enter');await page.waitForTimeout(2500);
  await tool(page,l,'tool.organize');await tile(page,2).click();await page.keyboard.press('Delete');await expect(page.locator('.organize-tile')).toHaveCount(4);await page.keyboard.press('Control+z');await expect(page.locator('.organize-tile')).toHaveCount(5);await tile(page,1).click();await page.keyboard.press('Delete');await expect(page.locator('.organize-tile')).toHaveCount(4);
  const p=await save(page,l,`p2-${l}`);const {execFileSync}=await import('node:child_process');expect(execFileSync('pdfinfo',['-upw','secret',p],{encoding:'utf8'})).toMatch(/Pages:\s+4[\s\S]*Encrypted:\s+yes/);
 });
 test('P3 merge en5+ar5 dropped order, twice the same file',async({page,stayLocal:_})=>{
  await tool(page,l,'tool.combine').catch(()=>page.locator('.tool-card',{hasText:say(l,'tool.combine')}).first().click());
  const inp=page.locator('.pane-end input[type=file]');await inp.setInputFiles(['/tmp/f/en5.pdf','/tmp/f/ar5.pdf','/tmp/f/en5.pdf']);await page.waitForTimeout(1500);
  await page.locator('.pane-end').getByRole('button',{name:say(l,'combine.go',{count:15})}).click();await page.waitForTimeout(3000);
  const p=await save(page,l,`p3-${l}`);expect(order(p).length).toBe(15);expect(text(p)[5]).toContain('الصفحة');
 });
});
