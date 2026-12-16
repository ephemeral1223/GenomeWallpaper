/** Update a rendered tree without detaching live buttons, editors or modal dialogs. */
const drafts = new WeakSet<HTMLInputElement>();
export function retainDraft(input: HTMLInputElement): void { drafts.add(input); }
export function releaseDraft(input: HTMLInputElement): void { drafts.delete(input); }
export function discardDrafts(root: Element): void { for (const input of root.querySelectorAll('input')) drafts.delete(input); }

function key(node: Node): string {
  if (!(node instanceof Element)) return String(node.nodeType);
  for (const name of ['data-region', 'data-control', 'data-setting', 'data-motion', 'data-ruler-tick', 'data-feature-id', 'data-restriction-id']) {
    if (node.hasAttribute(name)) return `${node.tagName}:${name}:${node.getAttribute(name)}`;
  }
  return `${node.tagName}:${node.getAttribute('class')?.split(' ')[0] ?? ''}`;
}

function patch(current: Node, next: Node, preserved?: ReadonlySet<Element>): void {
  if (!(current instanceof Element) || !(next instanceof Element)) {
    if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    return;
  }
  if(preserved?.has(current))return;
  if(current.hasAttribute('data-render-fps') && next.hasAttribute('data-render-fps'))return;
  // Native equality can skip an unchanged scientific subtree in one pass.
  // Input properties can differ from identical attributes, so editors still
  // take the controlled-property/draft path below.
  if(current.isEqualNode(next)&&!current.matches('input,select,textarea,option')&&!current.querySelector('input,select,textarea,option'))return;
  const editing = current instanceof HTMLInputElement && current.type !== 'checkbox' && (current === document.activeElement || drafts.has(current));
  const retained = (name: string) => current.classList.contains('hud-console') && name === 'hidden' || editing && name === 'value';
  for (const attr of Array.from(current.attributes)) {
    if (!next.hasAttribute(attr.name) && !retained(attr.name)) current.removeAttribute(attr.name);
  }
  for (const attr of Array.from(next.attributes)) {
    if (!retained(attr.name) && current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  }
  reconcileChildren(current, next, preserved);
  if (current instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (!editing && current.value !== next.value) current.value = next.value;
    if (current.checked !== next.checked) current.checked = next.checked;
  }
  if (current instanceof HTMLSelectElement && next instanceof HTMLSelectElement && current.value !== next.value) current.value = next.value;
}

export function reconcileChildren(current: Element, next: Element, preserved?: ReadonlySet<Element>): void {
  const available = Array.from(current.childNodes);
  const buckets=new Map<string,{nodes:Node[];next:number}>();
  for(const node of available){const id=key(node);let bucket=buckets.get(id);if(!bucket){bucket={nodes:[],next:0};buckets.set(id,bucket);}bucket.nodes.push(node);}
  const used = new Set<Node>();
  let cursor = current.firstChild;
  for (const incoming of Array.from(next.childNodes)) {
    const bucket=buckets.get(key(incoming));
    const match = bucket?.nodes[bucket.next++];
    const node = match ?? incoming;
    if (match) { used.add(match); patch(match, incoming, preserved); }
    if (node !== cursor) current.insertBefore(node, cursor);
    cursor = node.nextSibling;
  }
  for (const node of available) if (!used.has(node)) node.remove();
}
