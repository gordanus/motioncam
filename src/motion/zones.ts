// Ignore zones: regions of the picture where change never counts as motion
// (a window with trees, a TV, a wall clock).
//
// Stored as a coarse grid in *normalized* picture coordinates (cols × rows
// cells over the whole frame), independent of camera resolution and of the
// detector's working size. The worker rasterizes it to a per-pixel mask at
// whatever size it is analyzing. Painting UI arrives in Milestone 7.

export interface ZoneGrid {
  cols: number;
  rows: number;
  /** cols*rows cells, row-major; 1 = ignore. */
  cells: Uint8Array;
}

export const ZONE_COLS = 32;
export const ZONE_ROWS = 24;

export function createZoneGrid(cols = ZONE_COLS, rows = ZONE_ROWS): ZoneGrid {
  return { cols, rows, cells: new Uint8Array(cols * rows) };
}

/**
 * Paints (value 1) or erases (value 0) a round brush. Coordinates and radius
 * are normalized: x, y in 0..1 across the picture, r as a fraction of its
 * width. Returns a new grid (inputs are not mutated).
 */
export function paintCircle(g: ZoneGrid, x: number, y: number, r: number, value: 0 | 1): ZoneGrid {
  const cells = g.cells.slice();
  for (let row = 0; row < g.rows; row++) {
    for (let col = 0; col < g.cols; col++) {
      const cx = (col + 0.5) / g.cols;
      const cy = (row + 0.5) / g.rows;
      // Measure in width units on both axes so the brush is round on a
      // 4:3 picture regardless of the grid's cell shape.
      const dy = ((cy - y) * g.rows) / g.cols;
      if (Math.hypot(cx - x, dy) <= r) cells[row * g.cols + col] = value;
    }
  }
  return { ...g, cells };
}

/** Marks a normalized rectangle [x0,x1)×[y0,y1) as ignored. */
export function paintRect(g: ZoneGrid, x0: number, y0: number, x1: number, y1: number, value: 0 | 1 = 1): ZoneGrid {
  const cells = g.cells.slice();
  for (let row = 0; row < g.rows; row++) {
    const cy = (row + 0.5) / g.rows;
    if (cy < y0 || cy >= y1) continue;
    for (let col = 0; col < g.cols; col++) {
      const cx = (col + 0.5) / g.cols;
      if (cx >= x0 && cx < x1) cells[row * g.cols + col] = value;
    }
  }
  return { ...g, cells };
}

export function isEmpty(g: ZoneGrid): boolean {
  return !g.cells.some((c) => c !== 0);
}

/**
 * Nearest-neighbour upscale of the grid to a width×height pixel mask
 * (1 = ignore). Returns null when no zone is set, so the detector can skip
 * mask checks entirely.
 */
export function rasterize(g: ZoneGrid, width: number, height: number): Uint8Array | null {
  if (isEmpty(g)) return null;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = Math.min(g.rows - 1, Math.floor(((y + 0.5) * g.rows) / height));
    for (let x = 0; x < width; x++) {
      const col = Math.min(g.cols - 1, Math.floor(((x + 0.5) * g.cols) / width));
      mask[y * width + x] = g.cells[row * g.cols + col]!;
    }
  }
  return mask;
}
