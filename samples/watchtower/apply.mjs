// 参考シナリオ「忘れられた見張り台」を、ローカルのエディタ経由で作成して公開する。
//   1) apps/editor で `npx wrangler dev --port 8788 --persist-to ../../.wrangler/state`
//   2) リポジトリ直下で `node samples/watchtower/apply.mjs`
import { readFileSync } from "node:fs";

const BASE = process.env.EDITOR_URL ?? "http://localhost:8788";
const NAME = "参考: 忘れられた見張り台";
const scenario = readFileSync(new URL("./scenario.scn", import.meta.url), "utf8");

// Each string is one walk through open passages; every other edge stays a wall.
const PATHS = [
	["0,7", "0,6", "0,5", "0,4", "0,3"], // entrance -> guard
	["0,5", "1,5", "2,5", "3,5"], // corridor east
	["3,5", "4,5", "5,5", "6,5", "7,5"], // storeroom
	["3,5", "3,4", "3,3", "3,2", "3,1", "3,0"], // to the beacon
	["3,3", "2,3", "1,3"], // the stone
];
const EVENTS = {
	"0,3": { type: "scenario", scene: "guard" },
	"6,5": { type: "scenario", scene: "crest" },
	"1,3": { type: "scenario", scene: "stone" },
	"3,1": { type: "boss", monsters: [{ monsterId: "kobold", count: 1 }], text: "灯台の守り手が立ちはだかった!" },
	"3,0": { type: "scenario", scene: "beacon" },
};
const CHEST = "7,5";

async function call(path, init = {}) {
	const res = await fetch(`${BASE}/api/dungeons${path}`, { ...init, headers: { origin: BASE, "content-type": "application/json", ...init.headers } });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${JSON.stringify(body)}`);
	return body;
}

const existing = (await call("")).find((d) => d.name === NAME);
const id = existing?.id ?? (await call("", { method: "POST", body: JSON.stringify({ name: NAME, width: 8, height: 8, floors: 1 }) })).id;
const { dungeon } = await call(`/${id}`);

const f = dungeon.floors[0];
const { width: w } = f;
f.cells.fill(0);
f.hEdges.fill(1);
f.vEdges.fill(1);
const xy = (k) => k.split(",").map(Number);
for (const path of PATHS) {
	path.forEach((key, i) => {
		const [x, y] = xy(key);
		f.cells[y * w + x] = 1;
		if (i === 0) return;
		const [px, py] = xy(path[i - 1]);
		if (px === x) f.hEdges[Math.max(y, py) * w + x] = 0;
		else f.vEdges[y * (w + 1) + Math.max(x, px)] = 0;
	});
}
const [cx, cy] = xy(CHEST);
f.cells[cy * w + cx] = 2;
f.chests = { [CHEST]: { id: "watchtower-chest" } };
f.links = [];
f.events = EVENTS;
f.encounter = { rate: 0.04, table: [{ monsterId: "slime", weight: 1 }, { monsterId: "rat", weight: 1 }] };
f.onEnter = "intro";
dungeon.startPoint = { floor: 0, x: 0, y: 7, dir: 0 };
dungeon.scenario = scenario;

await call(`/${id}`, { method: "PUT", headers: { "if-match": String(dungeon.revision) }, body: JSON.stringify(dungeon) });
const published = await call(`/${id}/publish`, { method: "POST" });
console.log(`published "${NAME}" (${id}) r${published.publishedRevision}`);
