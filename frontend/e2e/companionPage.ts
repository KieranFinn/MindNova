import { expect, type Locator, type Page } from '@playwright/test';

export { awake, open, pet } from './embeddedIntent';
export const header=(page:Page)=>page.locator('.conversation-header .companion');
export const mark=(page:Page)=>header(page).locator('.companion-mark');
export const canvas=(at:Locator|Page)=>at.locator('.companion-visual canvas');
export const settled=(at:Locator|Page)=>expect(canvas(at)).toHaveAttribute('data-renderer','webgl');
export const node=(page:Page,title:string)=>page.locator('.graph-section .react-flow__node-topic')
  .filter({has:page.getByRole('option',{name:new RegExp('^'+title)})});
