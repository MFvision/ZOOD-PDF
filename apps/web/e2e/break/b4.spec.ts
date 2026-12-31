import { LANGS, act, activeMode, annotationTypes, edit, expect, file, order, open, pageBox, save, say, start, test, text, tool } from './lib';
for(const l of LANGS)test.describe(l,()=>{
 test.beforeEach(async({page})=>{await start(page,l);});
 for(const [k,ty] of [['rectangle',5],['arrow',4],['draw',15]] as const)for(const key of ['Delete','Backspace'])test(`M3 ${k} just drawn and still selected: ${key}`,async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');await act(page,l,'action.'+k).click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');
  const b=await pageBox(page);const X=b.x+b.width*.3,Y=b.y+b.height*.4;await page.mouse.move(X,Y);await page.mouse.down();await page.mouse.move(X+120,Y+60,{steps:8});await page.mouse.up();
  await expect.poll(()=>annotationTypes(page)).toContain(ty);await page.waitForTimeout(900);
  if(k==='draw'){await page.keyboard.press('Escape');await page.waitForTimeout(300);await page.mouse.click(X+60,Y+30);await page.waitForTimeout(400);}
  const mode=await activeMode(page);await page.keyboard.press(key);await page.waitForTimeout(800);
  expect({mode,types:await annotationTypes(page)}).toEqual({mode:'pointerMode',types:[]});
 });
 for(const [tl,a] of [['tool.comment','action.textBox'],['tool.fillSign','action.addText']] as const)test(`M4 ${a}: type, click away, click it: still one box; typed words whole`,async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,tl);await act(page,l,a).click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');
  const b=await pageBox(page);const X=b.x+b.width*.3,Y=b.y+b.height*.4;const w=l==='ar'?'اسمي أحمد صالح':'Ahmed Saleh';
  await page.mouse.click(X,Y);await page.waitForTimeout(500);await page.keyboard.type(w,{delay:60});await page.waitForTimeout(300);await page.screenshot({path:`/tmp/br-out/m4a-${l}-${a}.png`});
  await page.mouse.click(b.x+b.width*.7,b.y+b.height*.7);await page.waitForTimeout(900);const n1=(await annotationTypes(page)).filter(t=>t===3).length,m1=await activeMode(page);
  await page.mouse.click(X+15,Y+8);await page.waitForTimeout(700);const n2=(await annotationTypes(page)).filter(t=>t===3).length;await page.screenshot({path:`/tmp/br-out/m4b-${l}-${a}.png`});
  expect({n1,n2,m1}).toEqual({n1:1,n2:1,m1:'pointerMode'});
 });
 test('D2 come back to Edit after leaving: Undo offered?',async({page,stayLocal:_})=>{
  await open(page,file(l));const s=await edit(page,l);await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill('ZZTOP');await a.press('Control+Enter');await expect(s.locator('.text-layer')).toContainText('ZZTOP');
  await expect(act(page,l,'edit.undo')).toBeEnabled();await page.getByRole('button',{name:say(l,'tool.back')}).click();await page.waitForTimeout(1500);await page.screenshot({path:`/tmp/br-out/d2-${l}.png`});await edit(page,l);await page.waitForTimeout(500);expect(await act(page,l,'edit.undo').isEnabled()).toBe(true);
 });
 test('D3 organize delete, Done, then Ctrl+Z',async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.organize');await page.locator('.organize-tile[data-page="2"]').click();await page.keyboard.press('Delete');await expect(page.locator('.organize-tile')).toHaveCount(4);await act(page,l,'organize.done').click();await page.waitForTimeout(1500);await page.keyboard.press('Control+z');await page.waitForTimeout(1000);
  await tool(page,l,'tool.organize');await page.waitForTimeout(800);expect({undo:await act(page,l,'organize.done').isVisible()&&await act(page,l,'edit.undo').isEnabled(),pages:await page.locator('.organize-tile').count()}).toEqual({undo:false,pages:5});
 });
 test('P3 merge 3 files, one moved, one protected',async({page,stayLocal:_})=>{
  await open(page,'/tmp/f/en5.pdf');await tool(page,l,'tool.combine');const inp=page.locator('.pane-end input[type=file]');await inp.setInputFiles(['/tmp/f/ar5.pdf','/tmp/f/en1.pdf']);await page.waitForTimeout(1500);
  await page.locator('.pane-end').getByRole('button',{name:say(l,'combine.earlier',{name:'en1.pdf'})}).click();
  await page.locator('.pane-end').getByRole('button',{name:say(l,'combine.go',{count:11})}).click();await page.waitForTimeout(3000);
  const p=await save(page,l,`p3-${l}`);expect(order(p).length).toBe(11);const g=text(p);expect(g[5]).toContain('Page number 1');expect(g[6]).toContain('الصفحة');
 });
});
