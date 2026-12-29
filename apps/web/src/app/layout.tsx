import type { Viewport } from "next";
import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500.css";
import "@fontsource/geist/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-500.css";
import "@/styles/geist.css";
import "./globals.css";
import { NetworkAtBuild } from "@/components/site/ByNetwork";
import { SiteFooter } from "@/components/site/SiteFooter";
import { SiteNav } from "@/components/site/SiteNav";
import { ScrollRoot } from "@/components/ScrollRoot";
import { TokenPill } from "@/components/TokenPill";
import { site } from "@/config/site";
import { tokenConfig } from "@/config/token";
import { CRATE, EMAIL, GITHUB, NPM, X } from "@/content/site-map";
import { launchMenu, pillText } from "@/content/token-pages";
import { rootMetadata } from "@/lib/metadata";
import { TEST_NETWORK_DUE_TO_END } from "@/lib/test-network-rules";

export const metadata = rootMetadata;
export const viewport: Viewport = { themeColor: "#ffffff" };

/** Read once, when the site is built. In the browser, the server's own answer replaces it. */
const ENDED = Date.now() >= TEST_NETWORK_DUE_TO_END;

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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Launch slot: nothing about the token until NEXT_PUBLIC_PQ402_CA is set. See config/token.ts.
  const { address, pumpUrl } = tokenConfig();
  return (
    <html lang="en">
      <body id="top">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }} />
        <a href="#content" className="skip">
          Skip to content
        </a>
        <ScrollRoot />
        {address ? <SiteNav slot={<TokenPill address={address} pumpUrl={pumpUrl} text={pillText(address)} />} menu={launchMenu()} /> : <SiteNav />}
        <div className="page">
          <main id="content" tabIndex={-1} style={{ outline: "none" }}>
            <NetworkAtBuild ended={ENDED}>{children}</NetworkAtBuild>
          </main>
          <SiteFooter />
        </div>
      </body>
    </html>
  );
}
