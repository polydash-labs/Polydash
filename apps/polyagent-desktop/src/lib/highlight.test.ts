import { describe, expect, it } from "vitest";
import { highlightCode } from "./highlight";

function kinds(code: string): Array<[string, string]> {
  return highlightCode(code).map((token) => [token.text, token.kind]);
}

describe("highlightCode", () => {
  it("marks keywords, strings, comments, numbers, and calls", () => {
    const tokens = kinds("const price = getPrice(\"POLYDASH\"); // fetch\nreturn price + 12;");
    expect(tokens).toContainEqual(["const", "keyword"]);
    expect(tokens).toContainEqual(["getPrice", "function"]);
    expect(tokens).toContainEqual(["\"POLYDASH\"", "string"]);
    expect(tokens).toContainEqual(["// fetch", "comment"]);
    expect(tokens).toContainEqual(["12", "number"]);
    expect(tokens).toContainEqual(["return", "keyword"]);
    // Reassembling the tokens reproduces the source exactly.
    expect(highlightCode("const price = getPrice(\"POLYDASH\"); // fetch\nreturn price + 12;").map((t) => t.text).join(""))
      .toBe("const price = getPrice(\"POLYDASH\"); // fetch\nreturn price + 12;");
  });

  it("leaves plain text plain", () => {
    expect(kinds("hello world")).toEqual([["hello", "plain"], [" ", "plain"], ["world", "plain"]]);
  });

  it("handles block comments and template strings", () => {
    const tokens = kinds("/* multi\nline */ const name = `hi ${x}`;");
    expect(tokens).toContainEqual(["/* multi\nline */", "comment"]);
    expect(tokens).toContainEqual(["`hi ${x}`", "string"]);
  });
});
