import { LANGS, act, activeMode, annotationTypes, expect, file, open, pageBox, say, start, test, tool } from './lib';
for(const l of LANGS)test.describe(l,()=>{
 test.beforeEach(async({page})=>{await start(page,l);});
 for(const [k,ty] of [['rectangle',5],['draw',15],['highlight',9],['note',1]] as const)test(`M5 ${k}: tool put away, mark clicked, Delete`,async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');const btn=act(page,l,'action.'+k);await btn.click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');
  const b=await pageBox(page);const sc=b.width/595;const X=k==='highlight'?b.x+(l==='ar'?300:100)*sc:b.x+b.width*.4,Y=k==='highlight'?b.y+(l==='ar'?60:57)*sc:b.y+b.height*.4;
  if(k==='note')await page.mouse.click(X,Y);else{await page.mouse.move(X,Y);await page.mouse.down();await page.mouse.move(X+100,k==='highlight'?Y:Y+50,{steps:8});await page.mouse.up();}
  await expect.poll(()=>annotationTypes(page)).toContain(ty);await page.waitForTimeout(1000);
  if((await activeMode(page))!=='pointerMode'){await btn.click();await page.waitForTimeout(500);}const mode=await activeMode(page);
  await page.mouse.click(b.x+b.width*.8,b.y+b.height*.7);await page.waitForTimeout(400);
  await page.mouse.click(k==='rectangle'?X+1:k==='note'?X+8:X+50,k==='rectangle'?Y+25:k==='draw'?Y+25:k==='note'?Y+8:Y);await page.waitForTimeout(600);await page.screenshot({path:`/tmp/br-out/m5-${l}-${k}.png`});
  await page.keyboard.press('Delete');await page.waitForTimeout(700);const afterKey=(await annotationTypes(page)).includes(ty);expect({mode,afterKey}).toEqual({mode:'pointerMode',afterKey:false});
 });
 test('M6 Ctrl+Y redoes a mark',async({page,stayLocal:_})=>{
  await open(page,file(l));await tool(page,l,'tool.comment');await act(page,l,'action.rectangle').click();await expect.poll(()=>activeMode(page)).not.toBe('pointerMode');const b=await pageBox(page);await page.mouse.move(b.x+100,b.y+150);await page.mouse.down();await page.mouse.move(b.x+200,b.y+200,{steps:6});await page.mouse.up();await expect.poll(()=>annotationTypes(page)).toContain(5);
  await page.keyboard.press('Control+z');await expect.poll(()=>annotationTypes(page)).not.toContain(5);await page.keyboard.press('Control+y');await page.waitForTimeout(700);expect(await annotationTypes(page)).toContain(5);
 });
});
