/** Ordinary DOM overlays work in embedded renderers without native modal APIs. */
const focusable = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]';

export function trapDialogTab(dialog: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  const items = [...dialog.querySelectorAll<HTMLElement>(focusable)].filter(node => node.getClientRects().length > 0);
  const first = items[0], last = items.at(-1);
  if (!first || !last) { event.preventDefault(); dialog.focus(); return; }
  if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
}

export function syncConsole(root: HTMLElement, open: boolean): void {
  const dialog = root.querySelector<HTMLElement>('.hud-console');
  if (!dialog) return;
  const wasOpen = !dialog.hidden;
  dialog.hidden = !open;
  dialog.setAttribute('aria-modal', 'true');
  const backdrop = root.querySelector<HTMLElement>('.hud-console-backdrop');
  if (backdrop) backdrop.hidden = !open;
  root.classList.toggle('hud--console-open', open);
  root.querySelector('[data-control="console-open"]')?.setAttribute('aria-expanded', String(open));
  // Wallpaper Engine embeds a windowless CEF renderer. Opening a panel should
  // only change page visibility, without native focus/IME or inert operations.
  if (document.documentElement.dataset.host !== 'we') {
    if (open && !wasOpen) dialog.querySelector<HTMLElement>('[data-control="console-close"]')?.focus({ preventScroll: true });
    if (!open && wasOpen) root.querySelector<HTMLElement>('[data-control="console-open"]')?.focus({ preventScroll: true });
  }
}

/** One-shot expanded scientific panel; closing restores its original focus. */
export function showPageDialog(dialog: HTMLElement, parent: HTMLElement): () => void {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const backdrop = document.createElement('div');
  backdrop.className = 'page-dialog-backdrop';
  dialog.classList.add('page-dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('tabindex', '-1');
  dialog.setAttribute('role', 'dialog');
  const focus = document.documentElement.dataset.host !== 'we';
  const close = () => { document.removeEventListener('keydown', keydown, true); backdrop.remove(); dialog.remove(); if (focus && previous?.isConnected) previous.focus(); };
  const keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
    else trapDialogTab(dialog, event);
  };
  backdrop.addEventListener('click', close);
  document.addEventListener('keydown', keydown, true);
  parent.append(backdrop, dialog);
  if (focus) (dialog.querySelector<HTMLElement>('button') ?? dialog).focus();
  return close;
}
