// An image's size, read from its header before it is shown (TOD-245). A picture of a few
// KB may declare 20,000 × 20,000 pixels: decoding it would take more than a gigabyte, on
// every computer reading the shared folder.

/** Beyond this many pixels on a side, a picture from the folder isn't shown. */
export const MAX_IMAGE_SIDE = 8000;

export interface ImageSize {
  width: number;
  height: number;
}

const ascii = (b: Uint8Array, at: number, text: string) => [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/** The size a PNG, GIF, WebP or JPEG declares; null when it isn't one, or its header is cut. */
export function imageSize(b: Uint8Array): ImageSize | null {
  const be16 = (i: number) => (b[i] << 8) | b[i + 1];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le24 = (i: number) => le16(i) | (b[i + 2] << 16);
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, "PNG")) {
    return { width: be16(16) * 65536 + be16(18), height: be16(20) * 65536 + be16(22) };
  }
  if (b.length >= 10 && ascii(b, 0, "GIF8")) return { width: le16(6), height: le16(8) };
  if (b.length >= 30 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) {
    if (ascii(b, 12, "VP8X")) return { width: le24(24) + 1, height: le24(27) + 1 };
    if (ascii(b, 12, "VP8L")) return { width: (le16(21) & 0x3fff) + 1, height: ((le24(22) >> 6) & 0x3fff) + 1 };
    if (ascii(b, 12, "VP8 ")) return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) return jpegSize(b, be16);
  return null;
}

/** A JPEG's size is in its frame header, after segments (Exif, profile) of up to 64 KB each. */
function jpegSize(b: Uint8Array, be16: (i: number) => number): ImageSize | null {
  let at = 2;
  while (at + 9 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // SOF0 to SOF15, but DHT (c4), JPG (c8) and DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: be16(at + 5), width: be16(at + 7) };
    const length = be16(at + 2);
    if (length < 2) return null;
    at += 2 + length;
  }
  return null;
}

const HEAD = 64 * 1024;
const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Whether this data URL's picture may be shown: its size is known, and reasonable. */
export function mayShowImage(dataUrl: string): boolean {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  try {
    // The start is enough, but for a JPEG with large segments first.
    const size = imageSize(bytesOf(base64.slice(0, HEAD))) ?? (base64.length > HEAD ? imageSize(bytesOf(base64)) : null);
    return !!size && size.width > 0 && size.height > 0 && size.width <= MAX_IMAGE_SIDE && size.height <= MAX_IMAGE_SIDE;
  } catch {
    return false;
  }
}
