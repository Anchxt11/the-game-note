import { downscaleImage } from './imageDownscale';

self.onmessage = async (e: MessageEvent<{ id: number; dataUrl: string; targetWidth: number }>) => {
  const { id, dataUrl, targetWidth } = e.data;
  try {
    (self as any).postMessage({ id, result: await downscaleImage(dataUrl, targetWidth) });
  } catch (err) {
    (self as any).postMessage({ id, error: String(err) });
  }
};
