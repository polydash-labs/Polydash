/**
 * External links inside the Tauri webview.
 *
 * `target="_blank"` anchors (wallet/sign-in links, provider key pages,
 * citations, markdown links) do nothing useful in the desktop webview —
 * there is no second tab — so clicks looked dead. In Tauri every https
 * link is routed to the system browser through `open_external` instead.
 * In the browser preview the default behaviour is kept.
 */

export function externalUrlFromAnchor(anchor: { href: string; hasAttribute: (name: string) => boolean } | null): string | null {
  if (!anchor || anchor.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  return url.toString();
}

export function installExternalLinkHandler(open: (url: string) => Promise<void>): () => void {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest?.("a") as HTMLAnchorElement | null;
    const url = externalUrlFromAnchor(anchor);
    if (!url) return;
    event.preventDefault();
    void open(url).catch(() => {
      // The system browser refused; there is no in-webview fallback that
      // would not strand the user on an external page inside the app.
    });
  };
  document.addEventListener("click", onClick);
  return () => document.removeEventListener("click", onClick);
}
