import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-12-06");
  return [
    { url: "https://polyagent.cloud/", lastModified, changeFrequency: "weekly", priority: 1 },
    { url: "https://polyagent.cloud/connectors", lastModified, changeFrequency: "monthly", priority: 0.6 },
    { url: "https://polyagent.cloud/privacy", lastModified, changeFrequency: "monthly", priority: 0.4 },
    { url: "https://polyagent.cloud/approvals", lastModified, changeFrequency: "monthly", priority: 0.4 },
  ];
}
