import { describe, expect, it } from "vitest";
import { imageSize, mayShowImage } from "./imageSize";

const be = (n: number, size: number) => Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 0xff);
const le = (n: number, size: number) => be(n, size).reverse();
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

const png = (w: number, h: number) => [0x89, ...text("PNG\r\n\x1a\n"), ...be(13, 4), ...text("IHDR"), ...be(w, 4), ...be(h, 4)];
const gif = (w: number, h: number) => [...text("GIF89a"), ...le(w, 2), ...le(h, 2)];
const webp = (kind: string, body: number[]) => [...text("RIFF"), 0, 0, 0, 0, ...text("WEBP"), ...text(kind), 0, 0, 0, 0, ...body, ...Array(12).fill(0)];
/** `before`: the size of an Exif segment ahead of the frame header. */
const jpeg = (w: number, h: number, before = 0) => [0xff, 0xd8, ...(before ? [0xff, 0xe1, ...be(before, 2), ...Array(before - 2).fill(0)] : []), 0xff, 0xc4, ...be(4, 2), 0, 0, 0xff, 0xc2, ...be(17, 2), 8, ...be(h, 2), ...be(w, 2), 3];
const url = (type: string, bytes: number[]) => `data:image/${type};base64,${btoa(String.fromCharCode(...bytes))}`;

describe("the size an image declares (TOD-245)", () => {
  it.each([
    ["PNG", png(640, 480)],
    ["GIF", gif(640, 480)],
    ["JPEG", jpeg(640, 480)],
    ["WebP lossy", webp("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, ...le(640, 2), ...le(480, 2)])],
    ["WebP lossless", webp("VP8L", [0x2f, ...le(639 | (479 << 14), 4)])],
    ["WebP extended", webp("VP8X", [0, 0, 0, 0, ...le(639, 3), ...le(479, 3)])],
  ])("%s", (_, bytes) => {
    expect(imageSize(Uint8Array.from(bytes))).toEqual({ width: 640, height: 480 });
  });

  it("is unknown for a cut header, or something else", () => {
    expect(imageSize(Uint8Array.from(png(640, 480).slice(0, 20)))).toBeNull();
    expect(imageSize(Uint8Array.from(jpeg(640, 480).slice(0, 10)))).toBeNull();
    expect(imageSize(Uint8Array.from(text("<svg xmlns='http://www.w3.org/2000/svg'/>")))).toBeNull();
    expect(imageSize(new Uint8Array())).toBeNull();
  });

  it("a small file declaring a huge picture isn't shown", () => {
    expect(mayShowImage(url("png", png(20000, 20000)))).toBe(false);
    expect(mayShowImage(url("png", png(8001, 10)))).toBe(false);
    expect(mayShowImage(url("png", png(0, 10)))).toBe(false);
    expect(mayShowImage(url("png", png(8000, 8000)))).toBe(true);
    // The header decides, not the declared type.
    expect(mayShowImage(url("jpeg", png(20000, 20000)))).toBe(false);
    expect(mayShowImage("data:image/png;base64,!!")).toBe(false);
  });

  it("finds a JPEG's size after a large segment", () => {
    expect(mayShowImage(url("jpeg", jpeg(4000, 3000, 60000)))).toBe(true);
    expect(mayShowImage(url("jpeg", jpeg(9000, 3000, 60000)))).toBe(false);
  });
});
