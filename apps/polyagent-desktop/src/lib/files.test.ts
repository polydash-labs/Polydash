import { describe, expect, it } from "vitest";
import { attachmentFromDocument, fileRejection, textFromDocx, textFromPdf, userPromptText } from "./files";
import { buildChatRequest, getProvider } from "./router";

function storedZip(name: string, content: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const data = new TextEncoder().encode(content);
  const header = new Uint8Array(30 + nameBytes.length + data.length);
  header[0] = 0x50;
  header[1] = 0x4b;
  header[2] = 0x03;
  header[3] = 0x04;
  header[18] = data.length & 0xff;
  header[19] = (data.length >> 8) & 0xff;
  header[26] = nameBytes.length & 0xff;
  header.set(nameBytes, 30);
  header.set(data, 30 + nameBytes.length);
  return header;
}

describe("file attachments", () => {
  it("extracts text, csv, pdf, and docx locally and caps the size", async () => {
    expect(fileRejection("notes.txt", "text/plain", 0)).toMatch(/empty/);
    expect(fileRejection("notes.txt", "text/plain", 2 * 1024 * 1024 + 1)).toMatch(/2 MB/);
    expect(fileRejection("photo.gif", "image/gif", 10)).toMatch(/text, Markdown/);

    const csv = await attachmentFromDocument(new File(["name,score\nAda,10"], "scores.csv", { type: "text/csv" }));
    expect(csv.text).toContain("Ada,10");
    const markdown = await attachmentFromDocument(new File(["# Hello"], "note.md", { type: "text/markdown" }));
    expect(markdown.text).toBe("# Hello");

    const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Length 40 >>\nstream\nBT (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF");
    expect(await textFromPdf(pdf)).toContain("Hello PDF");

    const docx = storedZip("word/document.xml", "<w:p><w:t>Hello doc</w:t></w:p>");
    expect(await textFromDocx(docx)).toContain("Hello doc");
    const word = await attachmentFromDocument(new File([docx], "brief.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    expect(word.text).toContain("Hello doc");
  });

  it("sends extracted file text as user context", () => {
    const { body } = buildChatRequest({
      provider: getProvider("openai"),
      messages: [{
        role: "user",
        content: "Summarize this",
        files: [{ name: "scores.csv", mediaType: "text/csv", bytes: 12, text: "name,score" }],
      }],
    });
    const messages = body.messages as Array<{ content: string }>;
    expect(messages[0].content).toContain("Summarize this");
    expect(messages[0].content).toContain("Attached file scores.csv");
    expect(messages[0].content).toContain("name,score");
    expect(userPromptText("Hi", [])).toBe("Hi");
  });
});
