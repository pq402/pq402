import type { AppProps } from "next/app";
import "@fontsource/geist/latin-400.css";
import "@fontsource/geist/latin-500.css";
import "@fontsource/geist/latin-600.css";
import "@fontsource/geist-mono/latin-400.css";
import "@fontsource/geist-mono/latin-500.css";
import "@/styles/geist.css";
import "@/app/globals.css";
import { ScrollRoot } from "@/components/ScrollRoot";
import { FooterView } from "@/components/site/FooterView";
import { SiteNav } from "@/components/site/SiteNav";
import { footer, withGame } from "@/content/site-map";

/** The game is in this footer too, so it doesn't change from page to page. */
const columns = withGame(footer);

/**
 * The frame of /rob. The rest of the site is in src/app. Next.js writes the 404 page of src/app into the source of every page there, with the
 * token in its bar and footer, so the only way to keep that out of /rob is to have it here. It looks the same as app/layout.tsx.
 */
export default function RobFrame({ Component, pageProps }: AppProps & { Component: { bare?: true } }) {
  if (Component.bare) return <Component {...pageProps} />;
  return (
    <>
      <a href="#content" className="skip">
        Skip to content
      </a>
      <ScrollRoot />
      <SiteNav />
      <div className="page">
        <main id="content" tabIndex={-1} style={{ outline: "none" }}>
          <Component {...pageProps} />
        </main>
        <FooterView columns={columns} />
      </div>
    </>
  );
}
