// Ignore-zone painting on the live preview. Drag a finger over areas that
// should never count as motion (a window with trees, a TV, a clock).
//
// The canvas is the zone grid itself (32×24 px, one pixel per cell) stretched
// with crisp pixels over exactly the area where the video picture is drawn
// (the preview can letterbox it), so grid coordinates line up with the picture.
// While dragging, the grid is edited locally and redrawn; it is saved (and
// sent to the motion worker) once, when the finger lifts.
import { ignoreZones } from '../motion/motion';
import { countIgnored, createZoneGrid, paintCircle, type ZoneGrid } from '../motion/zones';
import { h } from './dom';

/** Brush radius as a fraction of the picture width. */
const BRUSH = 0.06;

export interface ZoneEditor {
  /** Goes inside the preview box. */
  canvas: HTMLCanvasElement;
  /** Paint / Erase / Clear / Done controls; shown only while editing. */
  toolbar: HTMLElement;
  /** Button that opens the editor (put it where it fits). */
  openButton: HTMLButtonElement;
  /** Tell the editor the stream's width/height ratio. */
  setAspect(aspect: number): void;
  dispose(): void;
}

export function createZoneEditor(onEditingChange: (editing: boolean) => void): ZoneEditor {
  let grid: ZoneGrid = ignoreZones.get();
  let editing = false;
  let mode: 0 | 1 = 1; // 1 = paint (ignore), 0 = erase

  const canvas = h('canvas', { class: 'zones' });
  const ctx = canvas.getContext('2d')!;

  const draw = () => {
    if (canvas.width !== grid.cols || canvas.height !== grid.rows) {
      canvas.width = grid.cols;
      canvas.height = grid.rows;
    }
    const img = ctx.createImageData(grid.cols, grid.rows);
    for (let i = 0; i < grid.cells.length; i++) {
      if (!grid.cells[i]) continue;
      // Blue tint; stronger while editing so the edges are easy to see.
      img.data.set([60, 140, 255, editing ? 140 : 70], i * 4);
    }
    ctx.putImageData(img, 0, 0);
  };

  // Place the canvas over the letterboxed picture inside the preview box.
  let aspect = 4 / 3;
  const layout = () => {
    const box = canvas.parentElement;
    if (!box || !box.clientWidth || !box.clientHeight) return;
    const bw = box.clientWidth;
    const bh = box.clientHeight;
    let w = bw;
    let ht = bw / aspect;
    if (ht > bh) {
      ht = bh;
      w = bh * aspect;
    }
    Object.assign(canvas.style, { width: `${w}px`, height: `${ht}px`, left: `${(bw - w) / 2}px`, top: `${(bh - ht) / 2}px` });
  };
  const ro = new ResizeObserver(layout);
  requestAnimationFrame(() => canvas.parentElement && ro.observe(canvas.parentElement));

  const pct = h('span', { class: 'muted small' });
  const updatePct = () => {
    const p = Math.round((countIgnored(grid) / grid.cells.length) * 100);
    pct.textContent = p ? `${p}% of the picture ignored` : 'Nothing ignored yet';
  };

  // --- Pointer painting ------------------------------------------------------
  let last: { x: number; y: number } | null = null;
  const pos = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const paintTo = (p: { x: number; y: number }) => {
    // Fill the gap between move events so a fast swipe leaves no holes.
    const from = last ?? p;
    const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / (BRUSH / 2)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      grid = paintCircle(grid, from.x + (p.x - from.x) * t, from.y + (p.y - from.y) * t, BRUSH, mode);
    }
    last = p;
    draw();
    updatePct();
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    last = null;
    paintTo(pos(e));
  });
  canvas.addEventListener('pointermove', (e) => {
    if (editing && last) paintTo(pos(e));
  });
  const finish = () => {
    if (!last) return;
    last = null;
    ignoreZones.set(grid); // save + send to the worker
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);

  // --- Toolbar -----------------------------------------------------------------
  const paintBtn = h('button', { class: 'btn', onclick: () => setMode(1) }, 'Paint');
  const eraseBtn = h('button', { class: 'btn', onclick: () => setMode(0) }, 'Erase');
  const clearBtn = h(
    'button',
    {
      class: 'btn',
      onclick: () => {
        grid = createZoneGrid(grid.cols, grid.rows);
        ignoreZones.set(grid);
        draw();
        updatePct();
      },
    },
    'Clear all',
  );
  const doneBtn = h('button', { class: 'btn primary', onclick: () => setEditing(false) }, 'Done');
  const toolbar = h(
    'div',
    { class: 'zone-toolbar panel', hidden: true },
    h('div', null, h('strong', null, 'Ignore zones'), ' — drag over areas where movement should not count (window, TV, clock).'),
    h('div', { class: 'row' }, paintBtn, eraseBtn, clearBtn, doneBtn),
    pct,
  );
  const openButton = h('button', { class: 'btn', onclick: () => setEditing(true) }, 'Ignore zones…');

  function setMode(m: 0 | 1) {
    mode = m;
    paintBtn.setAttribute('aria-pressed', String(m === 1));
    eraseBtn.setAttribute('aria-pressed', String(m === 0));
  }
  function setEditing(on: boolean) {
    editing = on;
    canvas.classList.toggle('editing', on);
    toolbar.hidden = !on;
    openButton.hidden = on;
    draw();
    onEditingChange(on);
  }

  const unsub = ignoreZones.subscribe((z) => {
    if (last) return; // mid-stroke: local grid is newer
    grid = z;
    draw();
    updatePct();
  });
  setMode(1);
  draw();
  updatePct();

  return {
    canvas,
    toolbar,
    openButton,
    setAspect(a) {
      if (Number.isFinite(a) && a > 0) aspect = a;
      layout();
    },
    dispose() {
      unsub();
      ro.disconnect();
    },
  };
}
