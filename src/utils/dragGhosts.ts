// While a card moves, a copy of it is drawn above the board and the card itself is hidden.
//
// The copy gets its own layer, so moving it costs almost nothing. The card can't have one: in
// WebKitGTK a layer inside the scaled board turns the whole board into a stretched picture, and
// the text of every card goes soft. Here the zoom is applied inside the layer instead, so the
// copy is drawn at the size it is shown at.

/** Drawn this many times larger and shown smaller, which keeps text and edges clean on a tilt. */
const DETAIL = 2;

interface Ghost {
  card: HTMLElement;
  outer: HTMLDivElement;
  inner: HTMLDivElement;
  innerTransform: string;
  halfWidth: number;
  halfHeight: number;
}

export interface DragGhosts {
  /** Shows the copy of `card` with its top left corner at (x, y) in the overlay, in screen pixels. */
  move: (overlay: HTMLElement, id: string, card: HTMLElement, x: number, y: number, scale: number, tilt: number) => void;
  /** Removes all copies and shows the cards again. */
  clear: () => void;
}

export function createDragGhosts(): DragGhosts {
  const ghosts = new Map<string, Ghost>();

  const create = (overlay: HTMLElement, card: HTMLElement): Ghost => {
    const copy = card.cloneNode(true) as HTMLElement;
    [copy, ...copy.querySelectorAll('[id]')].forEach((node) => node.removeAttribute('id'));
    copy.style.transform = 'none';
    copy.style.visibility = 'visible';
    const inner = document.createElement('div');
    inner.className = 'drag-ghost-scale';
    inner.append(copy);
    const outer = document.createElement('div');
    outer.className = 'drag-ghost';
    outer.append(inner);
    overlay.append(outer);
    return { card, outer, inner, innerTransform: '', halfWidth: 0, halfHeight: 0 };
  };

  return {
    move(overlay, id, card, x, y, scale, tilt) {
      let ghost = ghosts.get(id);
      if (!ghost) {
        ghost = create(overlay, card);
        ghosts.set(id, ghost);
      }
      // Set again if the card was drawn anew, as when a drag carries it into another board.
      if (ghost.card !== card || card.style.visibility !== 'hidden') {
        ghost.card = card;
        card.style.visibility = 'hidden';
      }
      // The layer sits on whole pixels; the fraction goes inside it, where text can be drawn
      // at that offset the same way as on the board.
      const left = Math.floor(x);
      const top = Math.floor(y);
      const innerTransform = `scale(${DETAIL}) translate(${(x - left).toFixed(2)}px, ${(y - top).toFixed(2)}px) scale(${scale})`;
      if (innerTransform !== ghost.innerTransform) {
        ghost.innerTransform = innerTransform;
        ghost.inner.style.transform = innerTransform;
        ghost.halfWidth = (card.offsetWidth * scale) / 2;
        ghost.halfHeight = (card.offsetHeight * scale) / 2;
        ghost.outer.style.width = `${ghost.halfWidth * 2 * DETAIL}px`;
        ghost.outer.style.height = `${ghost.halfHeight * 2 * DETAIL}px`;
      }
      // Leans around its middle.
      const { halfWidth: w, halfHeight: h } = ghost;
      ghost.outer.style.transform =
        `translate(${left + w}px, ${top + h}px) rotate(${tilt}deg) scale(${1 / DETAIL}) translate(${-w * DETAIL}px, ${-h * DETAIL}px)`;
    },
    clear() {
      ghosts.forEach(({ card, outer }) => {
        outer.remove();
        card.style.visibility = '';
      });
      ghosts.clear();
    },
  };
}
