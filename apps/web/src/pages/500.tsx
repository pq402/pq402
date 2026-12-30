import Head from "next/head";

/**
 * What the whole site shows when the server fails outside of any page. Next.js has this same page built in, but uses it only while there is no
 * src/pages. It has no frame, no script of ours and no site font, because it's for the moment when the rest doesn't work.
 */
export default function ServerError() {
  return (
    <>
      <Head>
        <title>500: This page couldn’t load</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="icon" href="/favicon.ico" sizes="48x48" type="image/x-icon" />
        <style>{THEME}</style>
      </Head>
      <div style={{ font: `16px/normal ${FONT}`, letterSpacing: "normal", height: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ boxSizing: "content-box", marginTop: -32, maxWidth: 325, padding: "32px 28px", textAlign: "left" }}>
          <svg width="32" height="32" viewBox="-0.2 -1.5 32 32" fill="none" style={{ display: "inline", verticalAlign: "baseline", marginBottom: 24 }} aria-hidden>
            <path fill="var(--error-text)" d="M16.9328 0C18.0839 0.000116771 19.1334 0.658832 19.634 1.69531L31.4299 26.1309C32.0708 27.4588 31.1036 28.9999 29.6291 29H2.00215C0.527541 29 -0.439628 27.4588 0.201371 26.1309L11.9973 1.69531C12.4979 0.658823 13.5474 7.75066e-05 14.6984 0H16.9328ZM3.59493 26H28.0363L16.9328 3H14.6984L3.59493 26ZM15.8156 19C16.9202 19.0001 17.8156 19.8955 17.8156 21C17.8156 22.1045 16.9202 22.9999 15.8156 23C14.7111 23 13.8156 22.1046 13.8156 21C13.8156 19.8954 14.7111 19 15.8156 19ZM17.3156 16.5H14.3156V8.5H17.3156V16.5Z" />
          </svg>
          <h1 style={{ font: `500 24px/32px ${FONT}`, letterSpacing: "-0.02em", margin: "0 0 12px" }}>This page couldn’t load</h1>
          <p style={{ font: `400 14px/21px ${FONT}`, margin: "0 0 20px" }}>A server error occurred. Reload to try again.</p>
          <form style={{ margin: 0 }}>
            <button type="submit" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", height: 32, padding: "0 12px", font: "500 14px/20px Arial, sans-serif", letterSpacing: "normal", borderRadius: 6, border: "none", cursor: "pointer", color: "var(--error-back)", background: "var(--error-text)" }}>
              Reload
            </button>
          </form>
        </div>
      </div>
    </>
  );
}
ServerError.bare = true;

const FONT = 'system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji"';
const THEME =
  ":root{--error-back:#fff;--error-text:#171717}@media (prefers-color-scheme:dark){:root{--error-back:#0a0a0a;--error-text:#ededed}}body#top{margin:0;color:var(--error-text);background:var(--error-back)}";
