// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { syncConsole } from '../src/ui/page-dialog.ts';

test('WE panel opening only toggles DOM visibility without native focus or inert',()=>{
  document.documentElement.dataset.host='we';
  document.body.innerHTML='<main><button data-control="console-open"></button><div class="hud-console-backdrop" hidden></div><div class="hud-console" hidden><button data-control="console-close"></button></div></main>';
  const root=document.querySelector('main')!,dialog=root.querySelector<HTMLElement>('.hud-console')!;
  const focus=vi.spyOn(HTMLElement.prototype,'focus');
  syncConsole(root,true);expect(dialog.hidden).toBe(false);expect(root.classList.contains('hud--console-open')).toBe(true);
  syncConsole(root,false);expect(dialog.hidden).toBe(true);expect(root.querySelector('[inert]')).toBeNull();expect(root.querySelector('dialog')).toBeNull();expect(focus).not.toHaveBeenCalled();
  focus.mockRestore();delete document.documentElement.dataset.host;
});
