import base from './playwright.config';
import { defineConfig } from '@playwright/test';
const D=Number(process.env.D??1);
export default defineConfig({...base,testDir:'./e2e/break',fullyParallel:true,workers:3,timeout:60_000,expect:{timeout:10_000},outputDir:'/tmp/br-out',
 use:{...base.use,deviceScaleFactor:D,viewport:D===2?{width:1280,height:680}:{width:1400,height:1000},screenshot:'only-on-failure',actionTimeout:12_000}});
