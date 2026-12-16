import { describe, expect, it } from "vitest";
import { externalUrlFromAnchor } from "./external-links";

const anchor = (href: string, download = false) => ({
  href,
  hasAttribute: (name: string) => name === "download" && download,
});

describe("externalUrlFromAnchor", () => {
  it("routes https links (wallet sign-in, key pages, citations) to the system browser", () => {
    expect(externalUrlFromAnchor(anchor("https://polyagent.cloud/desktop-signin"))).toBe(
      "https://polyagent.cloud/desktop-signin",
    );
  });

  it("leaves downloads, in-app and non-https links alone", () => {
    expect(externalUrlFromAnchor(anchor("https://example.com/file.png", true))).toBeNull();
    expect(externalUrlFromAnchor(anchor("data:image/png;base64,AAAA"))).toBeNull();
    expect(externalUrlFromAnchor(anchor("http://127.0.0.1:1420/chat"))).toBeNull();
    expect(externalUrlFromAnchor(null)).toBeNull();
    expect(externalUrlFromAnchor(anchor("not a url"))).toBeNull();
  });
});
