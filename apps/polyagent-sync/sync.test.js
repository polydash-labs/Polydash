import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  base64ToBytes,
  decryptJson,
  deriveSyncKey,
  encryptJson,
  mergeRecords,
  randomBytes,
  sha256Hex,
} from "./index.js";
import { buildXaiResponsesBody, readResponsesDelta, takeSseEvents } from "./xai.js";

describe("sync crypto", () => {
  it("round-trips a note and rejects a different passphrase", () => {
    const salt = randomBytes(16);
    const key = deriveSyncKey("correct horse", salt);
    const sealed = encryptJson(key, { title: "Name", body: "Call me Ada" });
    assert.equal(sealed.ciphertext.includes("Call me Ada"), false);
    assert.deepEqual(decryptJson(key, sealed.nonce, sealed.ciphertext), { title: "Name", body: "Call me Ada" });
    const other = deriveSyncKey("other passphrase", salt);
    assert.throws(() => decryptJson(other, sealed.nonce, sealed.ciphertext));
  });

  it("hashes a token without keeping the token", () => {
    assert.equal(sha256Hex("secret-token"), sha256Hex("secret-token"));
    assert.notEqual(sha256Hex("secret-token"), "secret-token");
    assert.equal(base64ToBytes(Buffer.from("hi").toString("base64")).length, 2);
  });

  it("keeps the newer record and lets a newer tombstone win", () => {
    const merged = mergeRecords(
      [
        { id: "a", updatedAt: 2, body: { title: "old" } },
        { id: "b", updatedAt: 5, body: { title: "keep" } },
      ],
      [
        { id: "a", updatedAt: 4, body: { title: "new" } },
        { id: "b", updatedAt: 9, deleted: true },
      ],
    );
    assert.deepEqual(merged.find((record) => record.id === "a")?.body, { title: "new" });
    assert.equal(merged.find((record) => record.id === "b")?.deleted, true);
  });

  it("on an exact tie the remote record wins (the server keeps the loser as a conflict)", () => {
    const merged = mergeRecords(
      [{ id: "a", updatedAt: 10, body: { title: "local" } }],
      [{ id: "a", updatedAt: 10, body: { title: "remote" } }],
    );
    assert.deepEqual(merged.find((record) => record.id === "a")?.body, { title: "remote" });
    // And a strictly older remote record never overwrites a newer local one.
    const kept = mergeRecords(
      [{ id: "a", updatedAt: 20, body: { title: "local" } }],
      [{ id: "a", updatedAt: 10, body: { title: "remote" } }],
    );
    assert.deepEqual(kept.find((record) => record.id === "a")?.body, { title: "local" });
  });
});

describe("xAI responses helper", () => {
  it("asks for web search and an image without putting a key in the body", () => {
    const body = buildXaiResponsesBody({
      text: "What happened?",
      webSearch: true,
      images: ["data:image/png;base64,aaaa"],
      history: [{ role: "assistant", content: "Hello" }],
    });
    assert.equal(body.model, "grok-4.7");
    assert.equal(body.stream, true);
    assert.deepEqual(body.tools, [{ type: "web_search" }]);
    assert.equal(JSON.stringify(body).includes("api-key"), false);
    const input = body.input;
    assert.equal(input[0].role, "assistant");
    assert.equal(input[1].content[0].type, "input_image");
  });

  it("reads a text delta and a citation from the event stream", () => {
    const raw = [
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello "}',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"world"}',
      'event: response.output_text.annotation.added\ndata: {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://x.ai/news","title":"News"}}',
      'event: response.completed\ndata: {"type":"response.completed","response":{"output":[]}}',
      "",
    ].join("\n\n");
    const split = takeSseEvents(raw);
    let text = "";
    const citations = [];
    let done = false;
    for (const event of split.events) {
      const piece = readResponsesDelta(event);
      text += piece.text;
      citations.push(...piece.citations);
      done = done || piece.done;
    }
    assert.equal(text, "Hello world");
    assert.equal(citations[0].url, "https://x.ai/news");
    assert.equal(done, true);
  });
});
