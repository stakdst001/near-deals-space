// Trims wasted margin from a store logo so the logo itself fills the
// thumbnail frame instead of sitting small in a sea of white.
//
// A pixel counts as margin when it is transparent, light and neutral
// (white through light gray, e.g. a #efefef matte), or close to the
// image's dominant border color when that color is neutral (a gray or
// black frame around the logo). Saturated brand backgrounds (a red
// square behind a yellow mark) are part of the logo and are never
// trimmed. Rows/columns are only cut from the edges, and only while
// they are essentially all margin, so the logo body is never cropped;
// a small margin (~1.5% of the larger side) is kept around it so it
// does not touch the frame border.
//
// This module only runs inside the privileged host handler
// (server/src/privileged.ts), never in portable action code.
// Decoding: Bun.Image converts any raster (PNG/JPEG/WebP/GIF) to PNG
// when available; otherwise pngjs decodes PNG and jpeg-js decodes
// JPEG directly. The result is always PNG (transparency preserved),
// downscaled to at most 512px on the long side for a thumbnail.
// Any failure returns null and the caller stores the original bytes.

import { Buffer } from "node:buffer";
import { PNG } from "pngjs";
import * as jpeg from "jpeg-js";

export interface TrimmedLogo {
  /** PNG bytes of the trimmed logo. */
  bytes: Uint8Array;
  /** True when margin was actually removed (vs. already filling). */
  trimmed: boolean;
  width: number;
  height: number;
}

interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

const MAX_DECODE_DIM = 1024;
const MAX_OUTPUT_DIM = 384;
const MAX_PIXELS = 16_000_000;

interface BunImageLike {
  metadata(): Promise<{ width: number; height: number; format: string }>;
  resize(width: number): BunImageLike;
  png(): { bytes(): Promise<Uint8Array> };
}

async function decodeViaBunImage(bytes: Uint8Array): Promise<RgbaImage | null> {
  const bun = (globalThis as { Bun?: { Image?: unknown } }).Bun;
  if (typeof bun?.Image !== "function") return null;
  try {
    const ImageCtor = bun.Image as new (bytes: Uint8Array) => BunImageLike;
    let image = new ImageCtor(bytes);
    const meta = await image.metadata();
    if (!meta.width || !meta.height) return null;
    const longSide = Math.max(meta.width, meta.height);
    if (longSide > MAX_DECODE_DIM) {
      const targetWidth = Math.max(
        1,
        Math.round((meta.width * MAX_DECODE_DIM) / longSide),
      );
      image = image.resize(targetWidth);
    }
    const pngBytes = await image.png().bytes();
    const png = PNG.sync.read(Buffer.from(pngBytes));
    return { width: png.width, height: png.height, data: png.data };
  } catch {
    return null;
  }
}

function decodeDirect(bytes: Uint8Array, contentType: string): RgbaImage | null {
  try {
    if (contentType === "image/png") {
      const png = PNG.sync.read(Buffer.from(bytes));
      if (png.width * png.height > MAX_PIXELS) return null;
      return { width: png.width, height: png.height, data: png.data };
    }
    if (contentType === "image/jpeg") {
      const decoded = jpeg.decode(bytes, {
        useTArray: true,
        formatAsRGBA: true,
        maxResolutionInMP: MAX_PIXELS / 1_000_000,
      });
      return { width: decoded.width, height: decoded.height, data: decoded.data };
    }
  } catch {
    return null;
  }
  return null;
}

/** Dominant opaque border color, when it is neutral and covers the edge. */
function neutralBorderColor(image: RgbaImage): [number, number, number] | null {
  const { width, height, data } = image;
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  let borderTotal = 0;
  const visit = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    borderTotal += 1;
    if ((data[i + 3] ?? 0) <= 16) return;
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  };
  for (let x = 0; x < width; x += 1) {
    visit(x, 0);
    visit(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    visit(0, y);
    visit(width - 1, y);
  }
  let best: { count: number; r: number; g: number; b: number } | null = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.count > best.count) best = bucket;
  }
  if (!best || best.count < borderTotal * 0.5) return null;
  const color: [number, number, number] = [
    Math.round(best.r / best.count),
    Math.round(best.g / best.count),
    Math.round(best.b / best.count),
  ];
  const spread = Math.max(...color) - Math.min(...color);
  return spread <= 24 ? color : null;
}

function trimBox(image: RgbaImage): { left: number; top: number; right: number; bottom: number } | null {
  const { width, height, data } = image;
  const borderColor = neutralBorderColor(image);
  const isMargin = (i: number): boolean => {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const a = data[i + 3] ?? 0;
    if (a <= 16) return true;
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    // White through light neutral gray matte.
    if (min >= 200 && max - min <= 16) return true;
    if (
      borderColor &&
      Math.max(
        Math.abs(r - borderColor[0]),
        Math.abs(g - borderColor[1]),
        Math.abs(b - borderColor[2]),
      ) <= 20
    ) {
      return true;
    }
    return false;
  };

  // A row/column is cut only while its non-margin pixels are at most
  // noise level (a couple of JPEG-artifact specks), never logo body.
  const rowNoiseLimit = Math.max(2, Math.floor(width * 0.002));
  const colNoiseLimit = Math.max(2, Math.floor(height * 0.002));
  const rowIsMargin = (y: number): boolean => {
    let content = 0;
    for (let x = 0; x < width; x += 1) {
      if (!isMargin((y * width + x) * 4)) {
        content += 1;
        if (content > rowNoiseLimit) return false;
      }
    }
    return true;
  };
  const colIsMargin = (x: number): boolean => {
    let content = 0;
    for (let y = 0; y < height; y += 1) {
      if (!isMargin((y * width + x) * 4)) {
        content += 1;
        if (content > colNoiseLimit) return false;
      }
    }
    return true;
  };

  let top = 0;
  while (top < height && rowIsMargin(top)) top += 1;
  let bottom = height - 1;
  while (bottom >= top && rowIsMargin(bottom)) bottom -= 1;
  let left = 0;
  while (left < width && colIsMargin(left)) left += 1;
  let right = width - 1;
  while (right >= left && colIsMargin(right)) right -= 1;
  if (top > bottom || left > right) return null;

  const margin = Math.max(
    1,
    Math.round(Math.max(right - left + 1, bottom - top + 1) * 0.015),
  );
  return {
    left: Math.max(0, left - margin),
    top: Math.max(0, top - margin),
    right: Math.min(width - 1, right + margin),
    bottom: Math.min(height - 1, bottom + margin),
  };
}

function cropAndScale(
  image: RgbaImage,
  box: { left: number; top: number; right: number; bottom: number },
): RgbaImage {
  const cropWidth = box.right - box.left + 1;
  const cropHeight = box.bottom - box.top + 1;
  const scale = Math.min(1, MAX_OUTPUT_DIM / Math.max(cropWidth, cropHeight));
  const outWidth = Math.max(1, Math.round(cropWidth * scale));
  const outHeight = Math.max(1, Math.round(cropHeight * scale));
  const out = new Uint8Array(outWidth * outHeight * 4);
  const { width, data } = image;
  // Bilinear sampling on premultiplied colors, so transparent pixels
  // do not bleed their (invisible) RGB into logo edges when shrinking.
  const sample = (sx: number, sy: number, channel: number): number => {
    const x0 = Math.max(box.left, Math.min(box.right, Math.floor(sx)));
    const y0 = Math.max(box.top, Math.min(box.bottom, Math.floor(sy)));
    const x1 = Math.min(box.right, x0 + 1);
    const y1 = Math.min(box.bottom, y0 + 1);
    const fx = Math.max(0, Math.min(1, sx - x0));
    const fy = Math.max(0, Math.min(1, sy - y0));
    const premult = (x: number, y: number): number => {
      const i = (y * width + x) * 4;
      const alpha = (data[i + 3] ?? 0) / 255;
      return channel === 3 ? alpha : ((data[i + channel] ?? 0) / 255) * alpha;
    };
    const topRow = premult(x0, y0) * (1 - fx) + premult(x1, y0) * fx;
    const bottomRow = premult(x0, y1) * (1 - fx) + premult(x1, y1) * fx;
    return topRow * (1 - fy) + bottomRow * fy;
  };
  for (let y = 0; y < outHeight; y += 1) {
    const srcY = box.top + (y + 0.5) / scale - 0.5;
    for (let x = 0; x < outWidth; x += 1) {
      const srcX = box.left + (x + 0.5) / scale - 0.5;
      const dst = (y * outWidth + x) * 4;
      const alpha = sample(srcX, srcY, 3);
      out[dst + 3] = Math.round(alpha * 255);
      for (let channel = 0; channel < 3; channel += 1) {
        const value = alpha > 0 ? sample(srcX, srcY, channel) / alpha : 0;
        out[dst + channel] = Math.round(Math.max(0, Math.min(1, value)) * 255);
      }
    }
  }
  return { width: outWidth, height: outHeight, data: out };
}

/**
 * Trims margin from logo bytes. Returns PNG bytes, or null when the
 * image cannot be decoded (caller keeps the original). `trimmed` is
 * false when the logo already filled its frame.
 */
export async function trimLogoImage(
  bytes: Uint8Array,
  contentType: string,
): Promise<TrimmedLogo | null> {
  const image =
    (await decodeViaBunImage(bytes)) ?? decodeDirect(bytes, contentType);
  if (!image || image.width < 2 || image.height < 2) return null;
  if (image.data.length < image.width * image.height * 4) return null;
  const box = trimBox(image);
  if (!box) return null;
  const trimmed =
    box.left > 0 ||
    box.top > 0 ||
    box.right < image.width - 1 ||
    box.bottom < image.height - 1;
  const out = cropAndScale(image, box);
  const png = new PNG({ width: out.width, height: out.height });
  png.data = out.data;
  try {
    return {
      bytes: PNG.sync.write(png),
      trimmed,
      width: out.width,
      height: out.height,
    };
  } catch {
    return null;
  }
}
