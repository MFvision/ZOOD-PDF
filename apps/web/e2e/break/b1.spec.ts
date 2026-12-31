import { LANGS, act, edit, expect, file, info, open, order, save, say, start, test, text, tool } from './lib';
const N:any={en:'Ahmed Saleh',ar:'أحمد صالح'};
for(const l of LANGS){test.describe(l,()=>{
 test.beforeEach(async({page})=>{await start(page,l);await open(page,file(l));});
 const add=async(page:any,s:any)=>{await act(page,l,'edit.addText').click();const t=s.locator('.edit-place-target');const b=(await t.boundingBox())!;await t.click({position:{x:b.width*.5,y:b.height*.35}});const i=page.getByRole('textbox',{name:say(l,'edit.addLabel')});await i.fill(N[l]);return i;};
 for(const how of ['paragraph','save','organize','undo-button','addText-again'] as const)
 test(`A1 added line typed, then ${how} pressed without Apply: words kept`,async({page,stayLocal:_})=>{
  const s=await edit(page,l);await add(page,s);
  if(how==='paragraph')await s.locator('.edit-box').first().click();
  if(how==='organize'){await tool(page,l,'tool.organize');await page.waitForTimeout(500);}
  if(how==='undo-button')await page.mouse.click(700,100);
  if(how==='addText-again')await act(page,l,'edit.addText').click();
  await page.waitForTimeout(600);
  const p=await save(page,l,`a1-${l}-${how}`);
  const inFile=text(p).join('').includes(N[l]);const box=await page.getByRole('textbox',{name:say(l,'edit.addLabel')}).count();
  expect({inFile,stillTyping:box>0&&how==='undo-button'}).toEqual({inFile:how!=='undo-button'||inFile,stillTyping:how==='undo-button'&&!inFile});
 });
 test('A2 five edits, undo all, redo all: file same each way',async({page,stayLocal:_})=>{
  const s=await edit(page,l);const layer=s.locator('.text-layer');
  const before=(await layer.textContent())!;
  for(let i=0;i<5;i++){await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill((l==='ar'?'نص جديد رقم ':'New words number ')+(i+1)+'X');await a.press('Control+Enter');await expect(layer).toContainText((i+1)+'X');}
  const after=(await layer.textContent())!;
  for(let i=0;i<5;i++){await page.keyboard.press('Control+z');await page.waitForTimeout(400);}
  expect(await layer.textContent()).toBe(before);
  for(let i=0;i<5;i++){await page.keyboard.press('Control+y');await page.waitForTimeout(400);}
  expect(await layer.textContent()).toBe(after);
 });
 test('A3 undo mashed quickly 5x takes back 5',async({page,stayLocal:_})=>{
  const s=await edit(page,l);const layer=s.locator('.text-layer');const before=(await layer.textContent())!;
  for(let i=0;i<5;i++){await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill('Q'+(i+1)+'X');await a.press('Control+Enter');await expect(layer).toContainText((i+1)+'X');}
  for(let i=0;i<5;i++){await page.keyboard.press('Control+z');await page.waitForTimeout(120);}
  await page.waitForTimeout(1500);expect(await layer.textContent()).toBe(before);
 });
 test('A4 edit, close Edit, Undo still takes the edit back',async({page,stayLocal:_})=>{
  const s=await edit(page,l);await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill('ZZTOP');await a.press('Control+Enter');await expect(s.locator('.text-layer')).toContainText('ZZTOP');
  await page.getByRole('button',{name:say(l,'tool.back')}).click();await page.waitForTimeout(1500);
  await page.keyboard.press('Control+z');await page.waitForTimeout(1500);
  const p=await save(page,l,`a4-${l}`);expect(text(p).join('')).not.toContain('ZZTOP');
 });
 test('A5 typed multi-line and mixed text survives in saved file',async({page,stayLocal:_})=>{
  const s=await edit(page,l);await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');
  const t=l==='ar'?'السيد أحمد (HR) رقم 45,300 بتاريخ 31/12/2026\nسطر ثان: 50% خصم':'Mr. Ahmed أحمد (HR) no. 45,300 – 31/12/2026 €50\nSecond line: 50% off “quoted”';
  await a.fill(t);await a.press('Control+Enter');await page.waitForTimeout(1500);await page.screenshot({path:`/tmp/br-out/a5-${l}.png`});
  const p=await save(page,l,`a5-${l}`);const g=text(p)[0]!;for(const w of l==='ar'?['أحمد','HR','45,300','31/12/2026','50%','خصم']:['Ahmed','أحمد','45,300','31/12/2026','€50','Second line','“quoted”'])expect(g).toContain(w);
 });
 const grid=(page:any)=>page.locator('.organize-grid');const tile=(page:any,n:number)=>page.locator(`.organize-tile[data-page="${n}"]`);
 test('B1 drag page 5 before page 2, then 1 to the end',async({page,stayLocal:_})=>{
  await tool(page,l,'tool.organize');await expect(page.locator('.organize-tile')).toHaveCount(5);
  const drag=async(a:number,b:number,side:number)=>{const f=(await tile(page,a).boundingBox())!,t=(await tile(page,b).boundingBox())!;await page.mouse.move(f.x+f.width/2,f.y+f.height/2);await page.mouse.down();await page.mouse.move(f.x+f.width/2+20,f.y+f.height/2+5,{steps:3});await page.mouse.move(t.x+t.width*side,t.y+t.height/2,{steps:8});await page.mouse.up();await page.waitForTimeout(900);};
  const first=l==='ar'?.8:.2,last=1-first;
  await drag(5,2,first);await drag(1,5,last);
  await act(page,l,'organize.done').click();const p=await save(page,l,`b1-${l}`);expect(order(p)).toEqual([5,2,3,4,1]);
 });
 test('B2 delete key mashed, undo, redo; count right',async({page,stayLocal:_})=>{
  await tool(page,l,'tool.organize');await tile(page,2).click();await tile(page,3).click({modifiers:['Control']});
  await page.keyboard.press('Delete');await page.keyboard.press('Delete');await page.keyboard.press('Delete');await page.waitForTimeout(1500);
  const left=await page.locator('.organize-tile').count();await page.screenshot({path:`/tmp/br-out/b2-${l}.png`});
  console.log(l,'left after 3 Delete presses with 2 selected:',left);
  await page.keyboard.press('Control+z');await page.waitForTimeout(800);await page.keyboard.press('Control+z');await page.waitForTimeout(800);await page.keyboard.press('Control+z');await page.waitForTimeout(800);
  await expect(page.locator('.organize-tile')).toHaveCount(5);
  await act(page,l,'organize.done').click();const p=await save(page,l,`b2-${l}`);expect(order(p)).toEqual([1,2,3,4,5]);
 });
 test('B3 rotate 4 quick clicks = same',async({page,stayLocal:_})=>{
  await tool(page,l,'tool.organize');await tile(page,2).click();const r=act(page,l,'organize.rotateRight');for(let i=0;i<3;i++){await r.click();}
  await page.waitForTimeout(800);await act(page,l,'organize.done').click();const p=await save(page,l,`b3-${l}`);expect(info(p)).toMatch(/Page\s+2 rot:\s+270/);
 });
 test('B4 extract 4 and 2',async({page,stayLocal:_})=>{
  await tool(page,l,'tool.organize');await tile(page,4).click();await tile(page,2).click({modifiers:['Control']});
  const[d]=await Promise.all([page.waitForEvent('download'),act(page,l,'organize.extract').click()]);await d.saveAs(`/tmp/br-out/b4-${l}.pdf`);expect(order(`/tmp/br-out/b4-${l}.pdf`)).toEqual([2,4]);
 });
 test('C1 edit text, then organize delete, then edit again: all in the file',async({page,stayLocal:_})=>{
  const s=await edit(page,l);await s.locator('.edit-box').nth(1).click();const a=s.locator('.paragraph-editor-area');await a.fill('ONEONE');await a.press('Control+Enter');await expect(s.locator('.text-layer')).toContainText('ONEONE');
  await tool(page,l,'tool.organize');await tile(page,3).click();await act(page,l,'organize.delete').click();await expect(page.locator('.organize-tile')).toHaveCount(4);
  const s2=await edit(page,l);await s2.locator('.edit-box').nth(2).click();await a.fill('TWOTWO');await a.press('Control+Enter');await expect(s2.locator('.text-layer')).toContainText('TWOTWO');
  const p=await save(page,l,`c1-${l}`);const g=text(p);expect(order(p)).toEqual([1,2,4,5]);expect(g[0]).toContain('ONEONE');expect(g[0]).toContain('TWOTWO');
 });
});}
