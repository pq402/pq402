// Writes spec/openapi.yaml as the JSON that pq402.com serves at /openapi.json. Run `pnpm openapi` after editing the YAML.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/**
 * Says the same in the form that x402 directories read. They look a path up as it is in the URL, without the base path in `servers`,
 * and don't follow a reference to a request body. They ignore the file's default `security`, and call an operation that has none of its
 * own to see whether it asks for a payment. They recognise a bearer token only by the name `apiKey`.
 */
function forDirectories(spec) {
  const { origin, pathname } = new URL(spec.servers[0].url);
  spec.servers[0].url = origin;
  spec.paths = Object.fromEntries(Object.entries(spec.paths).map(([path, item]) => [pathname + path, item]));
  const { MerchantToken: apiKey, ...schemes } = spec.components.securitySchemes;
  spec.components.securitySchemes = { apiKey, ...schemes };
  for (const item of Object.values(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (method === "parameters") continue;
      const body = operation.requestBody?.$ref;
      if (body) operation.requestBody = spec.components.requestBodies[body.split("/").at(-1)];
      operation.security = (operation.security ?? spec.security).map(({ MerchantToken, ...rest }) => (MerchantToken ? { apiKey: MerchantToken, ...rest } : rest));
    }
  }
}

/** The description that pq402.com serves: without operations marked `x-unlisted`, or the components that only they use. */
export function publicSpec(text) {
  const spec = parse(text);
  for (const [path, item] of Object.entries(spec.paths)) if (Object.values(item).some((operation) => operation["x-unlisted"])) delete spec.paths[path];
  forDirectories(spec);
  for (let removed = true; removed; ) {
    removed = false;
    const json = JSON.stringify(spec);
    for (const [kind, entries] of Object.entries(spec.components)) {
      if (kind === "securitySchemes") continue;
      for (const name of Object.keys(entries)) {
        if (json.includes(`"#/components/${kind}/${name}"`)) continue;
        delete entries[name];
        removed = true;
      }
    }
  }
  return spec;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../", import.meta.url);
  const spec = publicSpec(readFileSync(new URL("spec/openapi.yaml", root), "utf8"));
  writeFileSync(new URL("apps/web/public/openapi.json", root), `${JSON.stringify(spec, null, 2)}\n`);
}
