import type { MetadataRoute } from "next";
import { site } from "@/config/site";
import { tokenShown } from "@/config/token";
import { docHref, docPages } from "@/content/docs/nav";
import { pages } from "@/content/site-map";
import { allPages } from "@/content/token-pages";

/** No lastModified: a build date would say every page changed on every deploy. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: site.url, changeFrequency: "weekly", priority: 1 },
    ...Object.values(tokenShown() ? allPages : pages).map((page) => ({ url: `${site.url}${page.path}`, changeFrequency: "weekly" as const, priority: 0.7 })),
    ...docPages.map((page) => ({ url: `${site.url}${docHref(page.slug)}`, changeFrequency: "weekly" as const, priority: 0.6 })),
  ];
}
