import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { qrModules } from "./qr.ts";

/** The 7x7 finder pattern in a corner of a QR grid. */
const FINDER = [
  [1, 1, 1, 1, 1, 1, 1],
  [1, 0, 0, 0, 0, 0, 1],
  [1, 0, 1, 1, 1, 0, 1],
  [1, 0, 1, 1, 1, 0, 1],
  [1, 0, 1, 1, 1, 0, 1],
  [1, 0, 0, 0, 0, 0, 1],
  [1, 1, 1, 1, 1, 1, 1],
];

function hasFinder(grid: boolean[][], top: number, left: number): boolean {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      if (grid[top + r][left + c] !== Boolean(FINDER[r][c])) return false;
    }
  }
  return true;
}

describe("qrModules", () => {
  it("encodes the treasury address into a real QR grid", () => {
    const grid = qrModules("0x976A793c51C5266382B6A949D8C3F13428bC8Aa5");
    assert.ok(grid);
    assert.equal(grid.length, 29);
    for (const row of grid) assert.equal(row.length, 29);
    assert.ok(hasFinder(grid, 0, 0), "top-left finder");
    assert.ok(hasFinder(grid, 0, 22), "top-right finder");
    assert.ok(hasFinder(grid, 22, 0), "bottom-left finder");
  });

  it("returns null for empty text", () => {
    assert.equal(qrModules(""), null);
  });
});
