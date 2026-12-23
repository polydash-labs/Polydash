import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractFileText, pdfStreamText, stripXml } from "./file-extract.ts";

describe("file attach extraction", () => {
  it("reads txt/csv/json as plain text, capped", async () => {
    const f = new File(["a,b\n1,2"], "data.csv", { type: "text/csv" });
    const out = await extractFileText(f);
    assert.equal(out.text, "a,b\n1,2");
    assert.equal(out.truncated, false);
  });
  it("strips docx document.xml to text with paragraphs", () => {
    assert.match(stripXml("<w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p>"), /Hello & welcome/);
  });
  it("pulls shown text from a PDF content stream", () => {
    assert.equal(pdfStreamText("BT (Invoice \\(42\\)) Tj [(Total) 20 ( $99)] TJ ET"), "Invoice (42)\nTotal $99");
  });
  it("rejects unsupported types in plain words", async () => {
    await assert.rejects(() => extractFileText(new File(["x"], "a.exe")), /not supported/);
  });
});
