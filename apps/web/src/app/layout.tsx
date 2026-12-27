import type { Viewport } from "next";
import "@fontsource/host-grotesk/latin-700.css";
import "@fontsource/geist/latin-300.css";
import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500.css";
import "@fontsource/geist/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-500.css";
import "./globals.css";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { ScrollRoot } from "@/components/ScrollRoot";
import { site } from "@/config/site";
import { CRATE, EMAIL, GITHUB, groups, NPM, X } from "@/content/site-map";
import { githubStars } from "@/lib/github-stars";
import { rootMetadata } from "@/lib/metadata";

export const metadata = rootMetadata;
export const viewport: Viewport = { themeColor: "#ffffff" };

/** Tells search engines who runs the site and which profiles are ours. */
const structuredData = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${site.url}/#organization`,
      name: site.name,
      url: site.url,
      logo: { "@type": "ImageObject", url: `${site.url}/icons/icon-512.png`, width: 512, height: 512 },
      description: site.description,
      email: EMAIL,
      sameAs: [X, GITHUB, NPM, CRATE],
    },
    { "@type": "WebSite", "@id": `${site.url}/#website`, name: site.name, url: site.url, publisher: { "@id": `${site.url}/#organization` } },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const stars = await githubStars();
  return (
    <html lang="en">
      <body id="top">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
        <a href="#content" className="skip">
          Skip to content
        </a>
        <ScrollRoot />
        <Header groups={groups} stars={stars} />
        <div className="page">
          <main id="content" tabIndex={-1} style={{ outline: "none" }}>
            {children}
          </main>
          <Footer />
        </div>
      </body>
    </html>
  );
}
