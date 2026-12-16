/**
 * The single user-gesture ingress (task 07).
 *
 * No DOM handler touches the science directly: every gesture becomes one
 * ViewAction on the controller, so every panel, the molecule and the bridge
 * observe the same committed snapshot (contract :408, :411-:413).
 */
import type { ViewController } from '../client/view-controller.ts';
import type { WallpaperSettings } from '../settings/settings.ts';
import type { HudUiState } from './ui-state.ts';
import { retainDraft, releaseDraft } from '../ui/reconcile.ts';
import { trapDialogTab } from '../ui/page-dialog.ts';

export interface InteractionHost {
  root: HTMLElement;
  controller: ViewController;
  getUi(): HudUiState;
  setUi(patch: Partial<HudUiState>): void;
  /** Ask for a repaint; the composition root may defer it while a field has focus. */
  repaint(): void;
  /** Color input previews locally; change commits once to host storage. */
  setSettings?(patch: Partial<WallpaperSettings>, persist?: boolean): void;
  /** Choose local source files through the current host's authorised picker. */
  importFiles?(): void;
}

export interface Interactions {
  dispose(): void;
}

const DRAG_THRESHOLD_PX = 3;
const DRAG_INTERVAL_MS = 40;
const NUMBER_SETTINGS = new Set(['travelBpPerSecond', 'rotationDegPerSecond', 'detailWindowBp', 'contextWindowBp', 'targetFps', 'uiScale']);

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function bpOnMap(map: Element, clientX: number, clientY: number, rect = map.getBoundingClientRect()): number | null {
  const lengthBp = Number(map.getAttribute('data-record-length'));
  if (rect.width <= 0 || rect.height <= 0 || !Number.isFinite(lengthBp) || lengthBp <= 0) return null;
  if (map.getAttribute('data-bp-map') === 'ring') {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    if (clientX === cx && clientY === cy) return null;
    const turns = (((Math.atan2(clientY - cy, clientX - cx) + Math.PI / 2) / (Math.PI * 2)) % 1 + 1) % 1;
    return Math.min(lengthBp - 1, Math.floor(turns * lengthBp));
  }
  const start = Number(map.getAttribute('data-window-start'));
  const windowBp = Number(map.getAttribute('data-window-length'));
  if (!Number.isFinite(start) || !Number.isFinite(windowBp) || windowBp <= 0) return null;
  const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const bp = start + Math.floor(Math.min(windowBp - 1, fraction * windowBp + Number(map.getAttribute('data-visual-offset-bp') ?? 0)));
  return ((bp % lengthBp) + lengthBp) % lengthBp;
}

export function bindInteractions(host: InteractionHost): Interactions {
  const { root, controller } = host;
  let pending: { map: Element; rect: DOMRect; x: number; y: number; moved: boolean } | null = null;
  let lastDragAt = 0;
  let suppressClick = false;

  const input = (control: string): HTMLInputElement | null => root.querySelector('[data-control="' + control + '"]');

  const seekFromField = (): void => {
    const field = input('focus');
    if (!field) return;
    const value = Number(field.value);
    const ui = host.getUi();
    const length = ui.records.find(record => record.id === ui.recordId)?.lengthBp ?? 0;
    if (!field.value.trim() || !Number.isSafeInteger(value) || value < 1 || value > length) {
      field.setCustomValidity(ui.settings.locale === 'zh-CN' ? `请输入1到${length}之间的整数坐标` : `Enter an integer coordinate from 1 to ${length}`);
      field.reportValidity();
      return;
    }
    field.setCustomValidity('');
    releaseDraft(field);
    controller.seek(value - 1);
  };

  const seekOnMap = (map: Element, clientX: number, clientY: number): void => {
    const bp = bpOnMap(map, clientX, clientY);
    if (bp !== null) controller.seek(bp);
  };

  const onClick = (event: Event): void => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const control = target.closest('[data-control]');
    const name = control ? control.getAttribute('data-control') : null;
    if (name === 'locale-toggle') {
      host.setSettings?.({ locale: document.documentElement.lang === 'zh-CN' ? 'en' : 'zh-CN' });
      return;
    }
    if (name === 'console-open') {
      host.setUi({ consoleOpen: true });
      host.repaint();
      return;
    }
    if (name === 'console-close') {
      host.setUi({ consoleOpen: false });
      host.repaint();
      return;
    }
    if (name === 'import-files') {
      host.importFiles?.();
      return;
    }
    if (name === 'focus-go') {
      seekFromField();
      return;
    }
    if (name === 'feature-expand') {
      const id = control ? control.getAttribute('data-feature-id') : null;
      if (id) {
        host.setUi({ expandedFeatureId: host.getUi().expandedFeatureId === id ? null : id });
        host.repaint();
      }
      event.stopPropagation();
      return;
    }
    const restriction = target.closest('[data-restriction-id]');
    if (restriction) {
      const id = restriction.getAttribute('data-restriction-id');
      if (id) controller.selectRestriction(id);
      return;
    }
    const feature = target.closest('[data-feature-id]');
    if (feature) {
      const id = feature.getAttribute('data-feature-id');
      if (id) controller.selectFeature(id);
      return;
    }
    const map = target.closest('[data-bp-map]');
    if (map) seekOnMap(map, (event as MouseEvent).clientX, (event as MouseEvent).clientY);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const map = target ? target.closest('[data-bp-map]') : null;
    if (!map) return;
    pending = { map, rect: map.getBoundingClientRect(), x: event.clientX, y: event.clientY, moved: false };
    lastDragAt = 0;
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!pending) return;
    if (!pending.moved) {
      if (Math.abs(event.clientX - pending.x) < DRAG_THRESHOLD_PX && Math.abs(event.clientY - pending.y) < DRAG_THRESHOLD_PX) return;
      pending.moved = true;
    }
    const now = performance.now();
    if (now - lastDragAt < DRAG_INTERVAL_MS) return;
    lastDragAt = now;
    const bp = bpOnMap(pending.map, event.clientX, event.clientY, pending.rect);
    if (bp !== null) controller.seek(bp);
  };

  const onPointerUp = (): void => {
    if (pending && pending.moved) suppressClick = true;
    pending = null;
  };

  const onChange = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return;
    if (target instanceof HTMLInputElement && target.dataset.control !== 'focus') releaseDraft(target);
    const setting = target.dataset.setting;
    if (setting) {
      const patch: Record<string, string | number | boolean> = {};
      if (target instanceof HTMLInputElement && target.type === 'checkbox') patch[setting] = target.checked;
      else if (NUMBER_SETTINGS.has(setting)) {
        if (target.value.trim() === '') return;
        const value = Number(target.value);
        if (!Number.isFinite(value)) return;
        patch[setting] = value;
      } else patch[setting] = target.value;
      host.setSettings?.(patch as Partial<WallpaperSettings>);
      host.repaint();
      return;
    }
    const control = target.closest('[data-control]');
    const name = control ? control.getAttribute('data-control') : null;
    if (!name) return;
    const ui = host.getUi();
    if (name === 'record' && target instanceof HTMLSelectElement) {
      controller.selectRecord(target.value);
      return;
    }
    if (name === 'detail' || name === 'context') {
      const detailField = input('detail');
      const contextField = input('context');
      const detail = clampNumber(Number(detailField ? detailField.value : ui.detailWindowBp), 8, 112, ui.detailWindowBp);
      const context = clampNumber(Number(contextField ? contextField.value : ui.contextWindowBp), 256, 65536, ui.contextWindowBp);
      controller.setWindows(Math.round(detail), Math.round(context));
      return;
    }
    if (name === 'travel-speed') {
      const speed = clampNumber(Number(target.value), 0, 1000, ui.travelBpPerSecond);
      controller.setTravelSpeed(speed);
      host.setUi({ travelBpPerSecond: speed });
      return;
    }
    if (name === 'rotation-speed') {
      const rotation = clampNumber(Number(target.value), -90, 90, ui.rotationDegPerSecond);
      host.setUi({ rotationDegPerSecond: rotation });
      host.repaint();
      return;
    }
    if (name === 'orf-enabled' && target instanceof HTMLInputElement) {
      controller.setAnalysis({ orfEnabled: target.checked });
      return;
    }
    if (name === 'orf-table' && target instanceof HTMLSelectElement) {
      controller.setAnalysis({ orfTableId: Number(target.value) === 1 ? 1 : 11 });
      return;
    }
    if (name === 'orf-min-length') {
      // v1 pins the minimum at 90 nt (AnalysisOptions.orfMinLengthNt: 90).
      if (target instanceof HTMLInputElement) target.value = String(ui.orf.orfMinLengthNt);
    }
  };

  const onInput = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type === 'checkbox') return;
    retainDraft(target);
    if (target.type === 'color' && target.dataset.setting === 'primaryColor') host.setSettings?.({ primaryColor: target.value }, false);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (host.getUi().consoleOpen && event.key === 'Tab') {
      const dialog = root.querySelector<HTMLElement>('.hud-console');
      if (dialog) trapDialogTab(dialog, event);
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (event.key === 'Escape' && host.getUi().consoleOpen) {
      event.preventDefault();
      host.setUi({ consoleOpen: false });
      host.repaint();
      return;
    }
    if (typing) {
      if (event.key === 'Enter' && target instanceof HTMLInputElement && target.getAttribute('data-control') === 'focus') {
        event.preventDefault();
        seekFromField();
      }
      return;
    }
    // Space/Enter on a button belongs to that button, including modal actions.
    if (target?.closest('button, a')) return;
    const ui = host.getUi();
    const record = ui.records.find((item) => item.id === ui.recordId);
    const step = event.shiftKey ? 10 : 1;
    if (event.key === 'ArrowLeft') { event.preventDefault(); controller.seek(ui.focusBp - step); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); controller.seek(ui.focusBp + step); return; }
    if (event.key === 'Home') { event.preventDefault(); controller.seek(0); return; }
    if (event.key === 'End' && record) { event.preventDefault(); controller.seek(record.lengthBp - 1); return; }
    if (event.key === ' ') { event.preventDefault(); controller.setPlaying(!ui.playing); }
  };

  root.addEventListener('click', onClick);
  root.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  window.addEventListener('keydown', onKeyDown);

  return {
    dispose(): void {
      root.removeEventListener('click', onClick);
      root.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      root.removeEventListener('change', onChange);
      root.removeEventListener('input', onInput);
      window.removeEventListener('keydown', onKeyDown);
      pending = null;
    },
  };
}
