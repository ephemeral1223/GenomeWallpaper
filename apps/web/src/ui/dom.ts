/**
 * Minimal DOM helpers for the HUD (task 05).
 *
 * Every text node is assigned through `textContent`; the HUD never builds HTML
 * from imported data (contract: qualifiers are rendered as text, never
 * executed as markup).
 */
import { themedCss } from '../theme/color-theme.ts';
type Child = Node | string | number | null | undefined | false;

export interface ElOptions {
  class?: string;
  text?: string | number;
  title?: string;
  data?: Record<string, string>;
  style?: Partial<CSSStyleDeclaration> & Record<string, string>;
  attrs?: Record<string, string>;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: ElOptions = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text !== undefined) node.textContent = String(options.text);
  if (options.title) node.title = options.title;
  if (options.data) for (const [k, v] of Object.entries(options.data)) node.dataset[k] = v;
  if (options.attrs) for (const [k, v] of Object.entries(options.attrs)) node.setAttribute(k, v);
  if (options.style) {
    for (const [k, v] of Object.entries(options.style)) {
      if (v === undefined || v === null) continue;
      if (k.startsWith('--')) node.style.setProperty(k, themedCss(String(v)));
      else (node.style as unknown as Record<string, string>)[k] = themedCss(String(v));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface SvgOptions {
  class?: string;
  attrs?: Record<string, string | number>;
  text?: string | number;
  children?: Child[];
}

export function svg(tag: string, options: SvgOptions = {}): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  if (options.class) node.setAttribute('class', options.class);
  if (options.attrs) {
    for (const [k, v] of Object.entries(options.attrs)) node.setAttribute(k, ['fill','stroke','stop-color','style'].includes(k) ? themedCss(String(v)) : String(v));
  }
  if (options.text !== undefined) node.textContent = String(options.text);
  for (const child of options.children ?? []) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

/** Absolute-positioned box inside a region; all values are CSS px. */
export function box(left: number, top: number, width: number, height: number, className?: string, children: Child[] = []): HTMLDivElement {
  return el(
    'div',
    {
      class: className,
      style: {
        position: 'absolute',
        left: `${left}px`,
        top: `${top}px`,
        width: `${width}px`,
        height: `${height}px`,
      },
    },
    children,
  );
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}
