// @vitest-environment jsdom
import { expect,test } from 'vitest';
import { applyColorTheme,DEFAULT_PRIMARY,themeColor,themedCss } from '../src/theme/color-theme.ts';
import { palette } from '../src/theme/tokens.ts';

test('default theme is an identity transform, and uncertainty gray stays neutral',()=>{
  for(const color of Object.values(palette))expect(themeColor(color,DEFAULT_PRIMARY)).toBe(color);
  for(const primary of ['#f04060','#40e080','#000000','#ffffff']) {
    expect(themeColor('#819197',primary)).toBe('#819197');
    expect(themeColor('#6c838d',primary)).toBe('#6c838d');
    expect(themeColor('#ffffff',primary)).toBe('#ffffff');
    for(const color of Object.values(palette))expect(themeColor(color,primary)).toMatch(/^#[\da-f]{6}$/i);
  }
});

test('the same transform covers CSS literals, SVG fills, gradients and repeated theme changes',()=>{
  const style=document.createElement('style');
  style.textContent='.theme-test { color:#70d0f0; border:1px solid rgba(34,76,89,.5); background:linear-gradient(#000810,#103038); }';
  document.head.append(style);
  const fill=themedCss('#71cce0');
  applyColorTheme('#ed769b');
  const values=()=>['--theme-70d0f0ff','--theme-224c5980','--theme-000810ff','--theme-71cce0ff'].map(name=>document.documentElement.style.getPropertyValue(name));
  const pink=values();
  expect(pink.every(Boolean)).toBe(true);
  expect(pink[1]).toMatch(/80$/);
  expect(fill).toBe('var(--theme-71cce0ff)');
  applyColorTheme('#40e080');expect(values()).not.toEqual(pink);
  applyColorTheme('#ed769b');expect(values()).toEqual(pink);
  expect(style.sheet!.cssRules[0]!.cssText).toContain('var(--theme-224c5980)');
  style.remove();applyColorTheme(DEFAULT_PRIMARY);
});
