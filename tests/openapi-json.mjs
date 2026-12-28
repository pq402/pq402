// Writes spec/openapi.yaml as the JSON that pq402.com serves at /openapi.json. Run `pnpm openapi` after editing the YAML.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

/** The description without operations marked `x-unlisted`, or the components that only they use. */
export function publicSpec(text) {
  const spec = parse(text);
  for (const [path, item] of Object.entries(spec.paths)) if (Object.values(item).some((operation) => operation["x-unlisted"])) delete spec.paths[path];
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
