import { Element } from '../types';
import { spaceStorage } from '../services/session';

// Where the user is looking on a board. Remembered per board, on this device only: a
// phone and a laptop looking at the same board want different views, so it never syncs.

export const MAX_SCALE = 3;
const BASE_MIN_SCALE = 0.4;

export interface Point { x: number; y: number }
export interface View { pan: Point; scale: number }
export interface Rect { minX: number; minY: number; maxX: number; maxY: number }
interface Size { width: number; height: number }

/** Lets the top bar drive the canvas; the canvas owns its own pan and zoom. */
export interface CanvasViewApi {
  zoomBy: (delta: number) => void;
  zoomTo: (scale: number) => void;
  fit: () => void;
  /** The point of the board in the middle of the screen. */
  center: () => Point | null;
}

const viewKey = (boardId: string) => `gn_view_${boardId}`;

/** Saves the canvas point at the viewport's centre, so the view survives a window resize. */
export function saveView(boardId: string, view: View, viewport: Size) {
  if (!viewport.width || !viewport.height) return;
  try {
    spaceStorage.setItem(viewKey(boardId), JSON.stringify({
      x: (viewport.width / 2 - view.pan.x) / view.scale,
      y: (viewport.height / 2 - view.pan.y) / view.scale,
      scale: view.scale,
    }));
  } catch { /* storage full or unavailable: the board just opens fitted next time */ }
}

export function loadView(boardId: string, viewport: Size): View | null {
  try {
    const v = JSON.parse(spaceStorage.getItem(viewKey(boardId)) || 'null');
    if (!v || ![v.x, v.y, v.scale].every(Number.isFinite) || v.scale <= 0) return null;
    return {
      scale: v.scale,
      pan: { x: viewport.width / 2 - v.x * v.scale, y: viewport.height / 2 - v.y * v.scale },
    };
  } catch {
    return null;
  }
}

/**
 * Rectangles of the cards placed directly on the canvas. Notes, columns and lists size
 * themselves to their content and store no height, so the rendered size is used.
 */
export function measureCards(elements: Element[]): Rect[] {
  return elements
    .filter((el) => !el.style?.is_unsorted && !el.style?.parent_column_id && el.element_type !== 'line')
    .map((el) => {
      const dom = document.getElementById(`milanote-el-${el.id}`);
      const isBoard = el.element_type === 'nested_board';
      const w = dom?.offsetWidth || el.width || (isBoard ? 80 : 340);
      const h = dom?.offsetHeight || el.height || (isBoard ? 100 : 60);
      return { minX: el.x, minY: el.y, maxX: el.x + w, maxY: el.y + h };
    });
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  return rects.reduce((a, r) => ({
    minX: Math.min(a.minX, r.minX),
    minY: Math.min(a.minY, r.minY),
    maxX: Math.max(a.maxX, r.maxX),
    maxY: Math.max(a.maxY, r.maxY),
  }));
}

/** Largest scale at which `content` fits the viewport with some padding. */
export function fitScale(content: Rect, viewport: Size, padding: number): number {
  const w = Math.max(1, content.maxX - content.minX);
  const h = Math.max(1, content.maxY - content.minY);
  return Math.min(
    Math.max(100, viewport.width - padding) / w,
    Math.max(100, viewport.height - padding) / h,
  );
}

/** Lowest zoom: 40%, or less when the content needs it to fit on screen. */
export function minScaleFor(fit: number): number {
  return fit < BASE_MIN_SCALE ? Math.max(0.05, Math.floor(fit * 1000) / 1000) : BASE_MIN_SCALE;
}

export function centerPanFor(content: Rect, viewport: Size, scale: number): Point {
  return {
    x: (viewport.width - (content.minX + content.maxX) * scale) / 2,
    y: (viewport.height - (content.minY + content.maxY) * scale) / 2,
  };
}

export function anyVisible(rects: Rect[], view: View, viewport: Size): boolean {
  const { pan, scale } = view;
  return rects.some((r) =>
    r.maxX * scale + pan.x > 0 && r.minX * scale + pan.x < viewport.width &&
    r.maxY * scale + pan.y > 0 && r.minY * scale + pan.y < viewport.height);
}
