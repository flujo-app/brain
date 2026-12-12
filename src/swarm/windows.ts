/** Floating lenses for O — presentation only.
 *
 * O is a mouth, and a lens is how it shows a record. Every window is built
 * once and stays mounted for the life of the page: a closed window is made
 * invisible and inert, never detached and never `display:none`, so transcript
 * scroll, open tool disclosures and the painted DOM survive close and reopen.
 * Opening morphs the frame out of whatever the person touched — a dock key, a
 * control, a point in the field — and closing returns it the same way, then
 * returns focus to the opener without scrolling the field behind it.
 *
 * Nothing here reads an observation. A lens knows a title, a note and a side. */

export type WindowSide = 'left' | 'right' | 'center' | 'wide';
export interface WindowSpec { id: string; title: string; note?: string; side: WindowSide }
export interface LensSpec extends WindowSpec { order: number; label: string; glyph: SVGElement; href?: string; hint?: string; onOpen?: () => void }
/** A control, a measured rect (a point in the field), or nothing. */
export type Origin = HTMLElement | DOMRect | null;

const media = (query: string): MediaQueryList | null => (typeof matchMedia === 'function' ? matchMedia(query) : null);
const stillness = (): boolean => media('(prefers-reduced-motion: reduce)')?.matches ?? false;
const sheet = (): boolean => media('(max-width: 760px)')?.matches ?? false;
/** Duck-typed on purpose: this module is also exercised outside a browser
 * global scope, where `Element` and `HTMLElement` are not defined. */
const isNode = (value: Origin | undefined): value is HTMLElement =>
  !!value && typeof (value as HTMLElement).focus === 'function' && typeof (value as HTMLElement).getBoundingClientRect === 'function';
const rectOf = (origin: Origin | undefined): DOMRect | null => (isNode(origin) ? origin.getBoundingClientRect() : (origin as DOMRect | null | undefined) ?? null);
const animatable = (node: Element): boolean => typeof node.animate === 'function';

/** Hold a thrown lens inside the viewport.
 *
 * The close control lives in the top-right corner of the bar, so that corner
 * wins the argument: the floor and the left edge give way, the ceiling and the
 * right edge decide. A lens wider or taller than the viewport therefore
 * overhangs away from its × rather than across it. Pure arithmetic — it takes
 * a measured rect and gives back the offset the window should hold. */
export interface Point { x: number; y: number }
export interface Edges { left: number; top: number; right: number; bottom: number }
export function confine(box: Edges, view: { width: number; height: number }, offset: Point, edge = 10): Point {
  // Each correction is measured from the offset the window is already holding,
  // never stacked on the one before it, so two opposite edges cannot drag the
  // window twice. The last one written wins: the ceiling for y, the right edge
  // for x — the two the close control is pinned to.
  let { x, y } = offset;
  if (box.bottom > view.height - edge) y = offset.y - (box.bottom - (view.height - edge));
  if (box.top < edge) y = offset.y + (edge - box.top);
  if (box.left < edge) x = offset.x + (edge - box.left);
  if (box.right > view.width - edge) x = offset.x - (box.right - (view.width - edge));
  return { x: Math.round(x), y: Math.round(y) };
}
const make = (tag: string, cls: string, text?: string): HTMLElement => {
  const node = document.createElement(tag); node.className = cls; if (text !== undefined) node.textContent = text; return node;
};

let topMost = 40;
let layerNode: HTMLElement | null = null;
let host: Document | null = null;
/** One fixed layer over the field. It never paints; only lenses inside it do.
 * The layer belongs to the document that owns it: a viewer mounted into a
 * fresh document starts with a fresh layer, dock and lens registry. */
function layer(): HTMLElement {
  if (host !== document) { host = document; layerNode = null; dockNode = null; registry.clear(); topMost = 40; }
  if (!layerNode) { layerNode = make('div', 'o-layer'); layerNode.id = 'o-layer'; }
  if (!layerNode.isConnected) document.body.append(layerNode);
  return layerNode;
}

export class OWindow {
  readonly id: string;
  readonly root: HTMLElement;
  readonly frame: HTMLElement;
  readonly body: HTMLElement;
  private bar: HTMLElement;
  private noteNode: HTMLElement;
  private opener: HTMLElement | null = null;
  private motion: Animation | null = null;
  private live = false;
  private offset: Point = { x: 0, y: 0 };
  private drag: { pointer: number; x: number; y: number } | null = null;
  onToggle: (open: boolean) => void = () => undefined;

  constructor(spec: WindowSpec) {
    this.id = spec.id;
    this.root = make('aside', 'o-window');
    this.root.id = `window-${spec.id}`;
    this.root.dataset.side = spec.side;
    this.root.dataset.open = 'false';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-labelledby', `window-${spec.id}-title`);
    this.root.setAttribute('inert', '');
    this.frame = make('div', 'o-window__frame');
    this.frame.tabIndex = -1;
    this.bar = make('header', 'o-window__bar');
    const title = make('h2', 'o-window__title', spec.title);
    title.id = `window-${spec.id}-title`;
    this.noteNode = make('p', 'o-window__note', spec.note ?? '');
    const close = make('button', 'o-window__close', '×') as HTMLButtonElement;
    close.type = 'button';
    close.setAttribute('aria-label', `Close ${spec.title}`);
    close.onclick = () => this.close();
    this.bar.append(make('span', 'o-window__grip'), title, this.noteNode, close);
    this.body = make('div', 'o-window__body');
    this.frame.append(this.bar, this.body);
    this.root.append(this.frame);
    this.root.addEventListener('pointerdown', () => this.raise());
    this.root.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation(); event.preventDefault(); this.close();
    });
    this.wireDrag();
    // A window that was moved is measured again when the viewport changes, so
    // resizing can never strand it — or its close control — off the screen.
    if (typeof addEventListener === 'function') addEventListener('resize', this.settle);
    layer().append(this.root);
  }

  get isOpen(): boolean { return this.live; }
  note(text: string): void { this.noteNode.textContent = text; }
  raise(): void { this.root.style.setProperty('--z', String(++topMost)); }

  /** Open the lens. `focus` stays false when a selection in the field opened
   * it, so arrow-key travel across the swarm never loses the canvas. */
  open(origin?: Origin, focus = true): void {
    if (isNode(origin)) this.opener = origin;
    if (this.live) { this.raise(); if (focus) this.frame.focus({ preventScroll: true }); return; }
    this.live = true;
    this.root.dataset.open = 'true';
    this.root.removeAttribute('inert');
    this.raise();
    this.morph(rectOf(origin ?? this.opener), true);
    if (focus) this.frame.focus({ preventScroll: true });
    this.onToggle(true);
  }

  /** Close it. The body is kept — scroll, disclosures and painted rows stay. */
  close(returnFocus = true): void {
    if (!this.live) return;
    this.live = false;
    const back = this.opener;
    this.root.dataset.open = 'false';
    this.root.setAttribute('inert', '');
    this.morph(rectOf(back), false);
    if (returnFocus) back?.focus({ preventScroll: true });
    this.onToggle(false);
  }

  toggle(origin?: Origin): void { if (this.live) this.close(); else this.open(origin); }

  /** Lift the frame out of the thing that was touched, or set it back down.
   * Under reduced motion the lens simply is, or is not, on the screen. */
  private morph(from: DOMRect | null, opening: boolean): void {
    this.motion?.cancel(); this.motion = null;
    delete this.root.dataset.closing;
    if (!animatable(this.frame) || stillness()) return;
    const to = this.frame.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const source = from && from.width ? from : null;
    const dx = source ? source.left + source.width / 2 - (to.left + to.width / 2) : 0;
    const dy = source ? source.top + source.height / 2 - (to.top + to.height / 2) : 26;
    const scale = source ? Math.max(0.5, Math.min(0.96, source.width / to.width)) : 0.965;
    const lifted: Keyframe[] = [
      { opacity: 0, filter: 'blur(10px)', transform: `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px) scale(${scale.toFixed(3)})` },
      { opacity: 1, filter: 'blur(0px)', transform: 'translate(0px,0px) scale(1)', offset: 1 },
    ];
    if (!opening) { lifted.reverse(); this.root.dataset.closing = 'true'; }
    this.motion = this.frame.animate(lifted, {
      duration: opening ? 420 : 200, fill: 'both',
      easing: opening ? 'cubic-bezier(.16,1,.3,1)' : 'cubic-bezier(.45,0,.85,.4)',
    });
    this.motion.onfinish = () => { this.motion?.cancel(); this.motion = null; delete this.root.dataset.closing; };
  }

  /** The title bar is a handle. Dragging never leaves the bar unreachable. */
  private wireDrag(): void {
    this.bar.addEventListener('pointerdown', event => {
      if (sheet() || (event.target as HTMLElement).closest('button')) return;
      this.drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
      this.bar.setPointerCapture?.(event.pointerId);
      this.root.dataset.drag = 'true';
      event.preventDefault();
    });
    this.bar.addEventListener('pointermove', event => {
      if (!this.drag || event.pointerId !== this.drag.pointer) return;
      this.offset = { x: this.offset.x + event.clientX - this.drag.x, y: this.offset.y + event.clientY - this.drag.y };
      this.drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
      this.place();
    });
    const release = () => { this.drag = null; delete this.root.dataset.drag; };
    this.bar.addEventListener('pointerup', release);
    this.bar.addEventListener('pointercancel', release);
    this.bar.addEventListener('dblclick', () => { this.offset = { x: 0, y: 0 }; this.place(); });
  }

  /** On a phone a lens is a sheet on the bottom edge and is not draggable, so
   * any offset it was holding is set back down on the way across. */
  private settle = (): void => {
    if (sheet()) { if (this.offset.x || this.offset.y) { this.offset = { x: 0, y: 0 }; this.place(); } return; }
    if (this.offset.x || this.offset.y) this.place();
  };

  private place(): void {
    const apply = () => {
      this.root.style.setProperty('--dx', `${Math.round(this.offset.x)}px`);
      this.root.style.setProperty('--dy', `${Math.round(this.offset.y)}px`);
    };
    apply();
    const box = this.root.getBoundingClientRect();
    if (!box.width) return;
    const held = confine(box, { width: window.innerWidth, height: window.innerHeight }, this.offset);
    if (held.x === this.offset.x && held.y === this.offset.y) return;
    this.offset = held;
    apply();
  }
}

/* ── The dock ────────────────────────────────────────────────────────────────
 * One row of keys along the bottom edge is the entire navigation. A key is a
 * drawn glyph and a short word; the row swells under the pointer the way a
 * hand finds a key in the dark, and holds still under reduced motion. Keys
 * are ordinary links and buttons, so arrow keys and a tap reach every lens. */

interface Registered { key: HTMLElement; lens: OWindow }
const registry = new Map<string, Registered>();
let dockNode: HTMLElement | null = null;

export function dock(): HTMLElement {
  const home = layer();
  if (dockNode && dockNode.isConnected) return dockNode;
  dockNode = make('nav', 'o-dock');
  dockNode.id = 'o-dock';
  dockNode.setAttribute('aria-label', 'Lenses');
  dockNode.append(make('ol', 'o-dock__keys'));
  const lift = (event: PointerEvent) => {
    if (stillness() || sheet()) return;
    for (const { key } of registry.values()) {
      const box = key.getBoundingClientRect();
      if (!box.width) continue;
      const away = Math.abs(event.clientX - (box.left + box.width / 2)) / 104;
      key.style.setProperty('--lift', Math.max(0, 1 - away * away).toFixed(3));
    }
  };
  const settle = () => { for (const { key } of registry.values()) key.style.setProperty('--lift', '0'); };
  dockNode.addEventListener('pointermove', lift);
  dockNode.addEventListener('pointerleave', settle);
  dockNode.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const keys = [...registry.values()].map(entry => entry.key).filter(key => key.isConnected);
    const at = keys.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    keys[(at + (event.key === 'ArrowLeft' ? -1 : 1) + keys.length) % keys.length]?.focus({ preventScroll: true });
  });
  home.append(dockNode);
  return dockNode;
}

/** Build a lens and its dock key. `order` is the reading order of evidence. */
export function lens(spec: LensSpec): OWindow {
  const made = new OWindow(spec);
  // A cascade seat keeps two lenses on the same side from landing identically.
  made.root.style.setProperty('--seat', String(spec.order % 5));
  const keys = dock().querySelector('.o-dock__keys')!;
  const slot = make('li', 'o-dock__slot');
  slot.dataset.order = String(spec.order);
  const key = make(spec.href ? 'a' : 'button', 'o-dock__key');
  if (spec.href) key.setAttribute('href', spec.href); else (key as HTMLButtonElement).type = 'button';
  key.id = `lens-${spec.id}`;
  key.dataset.lens = spec.id;
  key.style.setProperty('--lift', '0');
  key.setAttribute('aria-controls', made.root.id);
  key.setAttribute('aria-expanded', 'false');
  if (spec.hint) key.title = spec.hint;
  const glyph = make('span', 'o-dock__glyph');
  glyph.setAttribute('aria-hidden', 'true');
  glyph.append(spec.glyph);
  key.append(glyph, make('span', 'o-dock__label', spec.label));
  key.addEventListener('click', event => { event.preventDefault(); made.toggle(key); });
  made.onToggle = open => {
    key.setAttribute('aria-expanded', String(open));
    key.dataset.open = String(open);
    if (open) spec.onOpen?.();
  };
  slot.append(key);
  const after = [...keys.children].find(child => Number((child as HTMLElement).dataset.order) > spec.order);
  if (after) keys.insertBefore(slot, after); else keys.append(slot);
  registry.set(spec.id, { key, lens: made });
  return made;
}

export const lensById = (id: string): OWindow | undefined => registry.get(id)?.lens;
export const lensKey = (id: string): HTMLElement | undefined => registry.get(id)?.key;
