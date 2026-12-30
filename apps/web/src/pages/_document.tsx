import { Head, Html, Main, NextScript } from "next/document";

/** The same <html> and <body> as in app/layout.tsx. */
export default function Document() {
  return (
    <Html lang="en">
      <Head />
      <body id="top">
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
