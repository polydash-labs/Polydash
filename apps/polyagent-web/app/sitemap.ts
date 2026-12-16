import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-12-15");
  return [
    { url: "https://polyagent.cloud/", lastModified, changeFrequency: "weekly", priority: 1 },
    { url: "https://polyagent.cloud/chat", lastModified, changeFrequency: "weekly", priority: 0.8 },
    { url: "https://polyagent.cloud/pricing", lastModified, changeFrequency: "monthly", priority: 0.7 },
    { url: "https://polyagent.cloud/credits", lastModified, changeFrequency: "monthly", priority: 0.6 },
    { url: "https://polyagent.cloud/credits/pay", lastModified, changeFrequency: "monthly", priority: 0.6 },
    { url: "https://polyagent.cloud/credits/usage", lastModified, changeFrequency: "monthly", priority: 0.5 },
    { url: "https://polyagent.cloud/connectors", lastModified, changeFrequency: "monthly", priority: 0.6 },
    { url: "https://polyagent.cloud/routines", lastModified, changeFrequency: "monthly", priority: 0.5 },
    { url: "https://polyagent.cloud/privacy", lastModified, changeFrequency: "monthly", priority: 0.4 },
    { url: "https://polyagent.cloud/terms", lastModified, changeFrequency: "monthly", priority: 0.4 },
    { url: "https://polyagent.cloud/approvals", lastModified, changeFrequency: "monthly", priority: 0.4 },
  ];
}
