import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { expect, it } from "vitest";
import { createViteServer } from "vitest/node";
import type * as Module from "@/components/Render";

// Next.js compiles the JSX itself, so tsconfig.json leaves it alone. Here Vite has to.
const server = await createViteServer({ configFile: false, logLevel: "error", appType: "custom", server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: "automatic" } } });
const { Render, renders } = await (async () => {
  try { return (await server.ssrLoadModule("/src/components/Render.tsx")) as typeof Module; } finally { await server.close(); }
})();

const folder = new URL("../public/assets/3d/", import.meta.url);

it("every 3D render has its file, with its shadow, and no file is left over", () => {
  expect(readdirSync(folder).filter((f) => !f.startsWith(".")).sort()).toEqual(renders.flatMap((n) => [`${n}.webp`, `${n}-shadow.webp`]).sort());
  for (const file of readdirSync(folder).filter((f) => f.endsWith(".webp"))) expect(readFileSync(new URL(file, folder)).toString("latin1", 8, 12)).toBe("WEBP");
});

it("a render reserves its space and stays out of the way of screen readers", () => {
  for (const name of renders) {
    const html = renderToStaticMarkup(createElement(Render, { name }));
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/width="800" height="800"/g)).toHaveLength(2);
  }
});
