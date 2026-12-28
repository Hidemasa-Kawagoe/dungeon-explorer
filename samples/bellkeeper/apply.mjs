// 「鐘守りの灯」(全5階)を、ローカルのエディタ経由で作成して公開する。
//   1) apps/editor で `npx wrangler dev --port 8788 --persist-to ../../.wrangler/state`
//   2) リポジトリ直下で `node samples/bellkeeper/apply.mjs`
import { readFileSync } from "node:fs";
import { FLOORS, NAME, SIZE, build } from "./dungeon.mjs";

const BASE = process.env.EDITOR_URL ?? "http://localhost:8788";

async function call(path, init = {}) {
	const res = await fetch(`${BASE}/api/dungeons${path}`, { ...init, headers: { origin: BASE, "content-type": "application/json", ...init.headers } });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${JSON.stringify(body)}`);
	return body;
}

const existing = (await call("")).find((d) => d.name === NAME);
const id = existing?.id ?? (await call("", { method: "POST", body: JSON.stringify({ name: NAME, width: SIZE, height: SIZE, floors: FLOORS.length }) })).id;
const { dungeon } = await call(`/${id}`);

build(dungeon);
dungeon.scenario = readFileSync(new URL("./scenario.scn", import.meta.url), "utf8");

await call(`/${id}`, { method: "PUT", headers: { "if-match": String(dungeon.revision) }, body: JSON.stringify(dungeon) });
const published = await call(`/${id}/publish`, { method: "POST" });
console.log(`published "${NAME}" (${id}) r${published.publishedRevision}`);
