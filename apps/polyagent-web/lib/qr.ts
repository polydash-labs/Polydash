/**
 * Tiny typed wrapper around the vendored qrcode-generator (see
 * ./qrcode-generator.ts). Returns the QR as a grid of dark modules,
 * or null when the text cannot be encoded. The caller renders the
 * grid (SVG, canvas, pixels) — this module does no drawing.
 */

import qrcodeFactory from "./qrcode-generator.ts";

/** The vendored module is @ts-nocheck, so its export types as {}. Cast it to the small API this wrapper uses. */
interface QRCodeInstance {
  addData(data: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
}

type QRCodeFactory = (typeNumber: number, errorCorrectLevel: "L" | "M" | "Q" | "H") => QRCodeInstance;

const qrcode = qrcodeFactory as unknown as QRCodeFactory;

export function qrModules(text: string): boolean[][] | null {
  if (!text) return null;
  try {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    if (!Number.isFinite(count) || count <= 0) return null;
    const grid: boolean[][] = [];
    for (let row = 0; row < count; row++) {
      const line: boolean[] = [];
      for (let col = 0; col < count; col++) line.push(qr.isDark(row, col));
      grid.push(line);
    }
    return grid;
  } catch {
    return null;
  }
}
