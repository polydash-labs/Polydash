import type { Metadata } from "next";

const SITE = "https://polyagent.cloud";

/**
 * Per-page metadata with matching Open Graph + Twitter cards.
 *
 * Next.js replaces (does not merge) the layout's openGraph/twitter
 * objects when a page sets its own, and inherits the layout's whole
 * when a page sets neither — which is how every page except pricing/
 * approvals/privacy ended up sharing the homepage og:url/title, and
 * those three lost og:image/site_name. Every public page builds its
 * metadata here so canonical, og:url, og:title/description, and the
 * Twitter card always describe the page itself.
 */
export function pageMetadata(title: string, description: string, path: string): Metadata {
  const url = `${SITE}${path}`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      title,
      description,
      url,
      siteName: "Polyagent",
      images: [{ url: "/og.webp", width: 1200, height: 630, alt: "Polyagent" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/og.webp"],
    },
  };
}
