import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: "https://polyagent.cloud/sitemap.xml",
    host: "https://polyagent.cloud",
  };
}
