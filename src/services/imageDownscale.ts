// Shrinks a picture to the size it is shown at. Runs in a worker where possible, so
// decoding a large photo never blocks the page (see imagePreview.ts).

export interface DownscaleResult {
  /** The picture's own size, before shrinking. */
  width: number;
  height: number;
  /** Missing when the picture is already small enough to show as it is. */
  blob?: Blob;
}

const hasMarker = (bytes: Uint8Array, marker: string): boolean => {
  const codes = [...marker].map((c) => c.charCodeAt(0));
  const end = Math.min(bytes.length, 4096) - codes.length;
  for (let i = 0; i <= end; i++) {
    if (codes.every((c, j) => bytes[i + j] === c)) return true;
  }
  return false;
};

/** GIF, animated WebP/PNG and SVG would lose their motion or sharpness as a still copy. */
const mustStayOriginal = (mime: string, bytes: Uint8Array): boolean =>
  mime === 'image/gif' ||
  mime === 'image/svg+xml' ||
  (mime === 'image/webp' && hasMarker(bytes, 'ANIM')) ||
  (mime === 'image/png' && hasMarker(bytes, 'acTL'));

const makeCanvas = (width: number, height: number): OffscreenCanvas | HTMLCanvasElement => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

const toBlob = (canvas: OffscreenCanvas | HTMLCanvasElement, type: string): Promise<Blob> => {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality: 0.92 });
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode preview'))), type, 0.92);
  });
};

/** Returns null when the picture should be shown from its original. */
export async function downscaleImage(dataUrl: string, targetWidth: number): Promise<DownscaleResult | null> {
  const comma = dataUrl.indexOf(',');
  const mime = /^data:([^;,]+);base64$/i.exec(dataUrl.slice(0, comma))?.[1].toLowerCase();
  if (!mime) return null;

  // Decoded by hand: the app's CSP does not allow fetch() on data: addresses.
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (mustStayOriginal(mime, bytes)) return null;

  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  try {
    const { width, height } = bitmap;
    if (width <= targetWidth * 1.25) return { width, height };

    const finalWidth = targetWidth;
    const finalHeight = Math.max(1, Math.round((height * targetWidth) / width));
    // Halving step by step keeps fine detail that one big jump would skip over.
    let source: CanvasImageSource = bitmap;
    let w = width;
    let h = height;
    for (;;) {
      const last = w <= finalWidth * 2;
      const nextW = last ? finalWidth : Math.round(w / 2);
      const nextH = last ? finalHeight : Math.max(1, Math.round(h / 2));
      const canvas = makeCanvas(nextW, nextH);
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, w, h, 0, 0, nextW, nextH);
      if (last) {
        // Only JPEG is certain to have no transparency.
        const blob = await toBlob(canvas, mime === 'image/jpeg' ? 'image/jpeg' : 'image/png');
        return { width, height, blob };
      }
      source = canvas;
      w = nextW;
      h = nextH;
    }
  } finally {
    bitmap.close();
  }
}
