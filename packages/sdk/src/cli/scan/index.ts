/** What pq402.com needs to pick files for a scan. The scan itself runs in ./worker.ts. Not in package.json's exports. */
export { isWanted, LIMITS } from "./files.js";
