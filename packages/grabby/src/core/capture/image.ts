/** An attached image, ready to upload. */
export interface PreparedImage {
  blob: Blob;
  width: number;
  height: number;
}

/** Longest side of an uploaded image, in pixels. */
const MAX_SIDE = 1600;
const MAX_BYTES = 1.5 * 1024 * 1024;

function paint(canvas: HTMLCanvasElement, bitmap: ImageBitmap, maxSide: number): CanvasRenderingContext2D {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return ctx;
}

const encode = (canvas: HTMLCanvasElement, type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85));

/** Scales and re-encodes a chosen file; null when it isn't an image this browser can read. */
export async function prepareImage(file: Blob): Promise<PreparedImage | null> {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    for (let side = MAX_SIDE; side > 200; side *= 0.75) {
      const ctx = paint(canvas, bitmap, side);
      let blob = await encode(canvas, 'image/webp');
      if (blob?.type !== 'image/webp') {
        // Safari can't write WebP and answers with a PNG. JPEG has no transparency: put white behind.
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        blob = await encode(canvas, 'image/jpeg');
      }
      if (blob && blob.size < MAX_BYTES) return { blob, width: canvas.width, height: canvas.height };
    }
  } catch { /* not an image, or too large to decode */ } finally {
    bitmap?.close();
  }
  return null;
}

/**
 * Draws an image on a canvas. Never an `<img>`: a site's img-src policy would
 * block blob: URLs and the collector's address, and a canvas needs neither.
 */
export async function drawImage(canvas: HTMLCanvasElement, blob: Blob, maxSide: number): Promise<boolean> {
  try {
    const bitmap = await createImageBitmap(blob);
    paint(canvas, bitmap, maxSide);
    bitmap.close();
    return true;
  } catch {
    return false;
  }
}
