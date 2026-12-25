// Writes spec/openapi.yaml as the JSON that pq402.com serves at /openapi.json. Run `pnpm openapi` after editing the YAML.
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

const root = new URL("../", import.meta.url);
const spec = parse(readFileSync(new URL("spec/openapi.yaml", root), "utf8"));
writeFileSync(new URL("apps/web/public/openapi.json", root), `${JSON.stringify(spec, null, 2)}\n`);
