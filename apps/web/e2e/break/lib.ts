import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test as base } from '../helpers';
import { expect as ex } from '@playwright/test';
import type { Page } from '@playwright/test';
import { embedTiles, ink, test } from '../helpers';
export { test, ex as expect };
export * from '../helpers';
export type L='en'|'ar';
export const LANGS:L[]=(process.env.LL?.split(',') as L[])??['en','ar'];
const W:any={en:JSON.parse(readFileSync(new URL('../../../../packages/ui/src/i18n/en.json',import.meta.url),'utf8')),ar:JSON.parse(readFileSync(new URL('../../../../packages/ui/src/i18n/ar.json',import.meta.url),'utf8'))};
export const say=(l:L,k:string,v:any={})=>{const t=W[l][k];if(t===undefined)throw new Error('no text '+k);return t.replace(/\{(\w+)\}/g,(_:any,n:string)=>String(v[n]??`{${n}}`));};
export async function start(page:Page,l:L){await page.addInitScript((g)=>{if(localStorage.getItem('warraq.fontLibrary')===null)localStorage.setItem('warraq.fontLibrary',JSON.stringify({allowed:false}));if(localStorage.getItem('warraq.preferences')===null)localStorage.setItem('warraq.preferences',JSON.stringify({lang:g,theme:'light'}));},l);await page.goto('/');}
export async function open(page:Page,f:string){await page.locator('input[type="file"]').first().setInputFiles(f);await ex.poll(()=>embedTiles(page)).toBeGreaterThan(0);}
export async function tool(page:Page,l:L,k:string){const b=page.getByRole('button',{name:say(l,'tool.back')});if(await b.isVisible())await b.click();await page.locator('.pane-end .tool-card',{hasText:say(l,k)}).first().click();}
export const act=(page:Page,l:L,k:string)=>page.locator('.pane-end').getByRole('button',{name:say(l,k),exact:true});
export async function edit(page:Page,l:L){await tool(page,l,'tool.edit');const s=page.locator('section[data-page="1"]');await ex(s).toBeVisible();await ex.poll(()=>ink(s.locator('canvas.page-canvas'))).toBeGreaterThan(200);return s;}
export async function save(page:Page,l:L,n:string){const[d]=await Promise.all([page.waitForEvent('download'),page.getByRole('toolbar').getByRole('button',{name:say(l,'file.save'),exact:true}).click()]);const p=`/tmp/br-out/${n}.pdf`;await d.saveAs(p);return p;}
const norm=(s:string)=>s.normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/[ \t]+/g,' ');
export const text=(p:string)=>norm(execFileSync('pdftotext',['-layout',p,'-'],{encoding:'utf8'})).split('\f').slice(0,-1);
export const order=(p:string)=>text(p).map(t=>Number(/(?:Page number|الصفحة رقم)\s*(\d+)/.exec(t)?.[1]??0));
export const info=(p:string)=>execFileSync('pdfinfo',['-f','1','-l','20',p],{encoding:'utf8'});
export const file=(l:L)=>`/tmp/f/${l}5.pdf`;
