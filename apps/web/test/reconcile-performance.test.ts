// @vitest-environment jsdom
import {afterEach,expect,test,vi} from 'vitest';
import {reconcileChildren,retainDraft} from '../src/ui/reconcile.ts';
afterEach(()=>{vi.restoreAllMocks();document.body.replaceChildren();});
function tree(html:string){const root=document.createElement('div');root.innerHTML=html;document.body.append(root);return root;}

test('an unchanged scientific visualization does not inspect every descendant attribute again',()=>{
 const html=`<section class="chart">${Array.from({length:1000},(_,i)=>`<span class="point">${i}</span>`).join('')}</section>`;
 const current=tree(html),next=tree(html),probe=vi.spyOn(Element.prototype,'hasAttribute');
 reconcileChildren(current,next);
 expect(current.textContent).toBe(next.textContent);
 expect(probe.mock.calls.length).toBeLessThan(50);
});

test('equal markup still synchronizes changed form properties and preserves an active draft',()=>{
 const current=tree('<section><input type="checkbox"><select><option>A</option><option>B</option></select><input class="draft" value="10"></section>');
 const next=tree(current.innerHTML),checkbox=current.querySelector('input')!,select=current.querySelector('select')!,draft=current.querySelector<HTMLInputElement>('.draft')!;
 checkbox.checked=true;select.value='B';draft.value='125';retainDraft(draft);
 reconcileChildren(current,next);
 expect(checkbox.checked).toBe(false);expect(select.value).toBe('A');expect(draft.value).toBe('125');
});

test('repeated sibling keys retain their original nodes and ordering when content changes',()=>{
 const current=tree('<div class="row">A</div><div class="row">B</div><div class="row">C</div>'),original=[...current.children];
 reconcileChildren(current,tree('<div class="row">D</div><div class="row">E</div>'));
 expect([...current.children]).toEqual(original.slice(0,2));expect(current.textContent).toBe('DE');
});
