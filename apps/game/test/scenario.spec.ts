import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createDungeon, setEvent, type Dungeon } from "@dungeon/shared";

const ORIGIN = "https://example.com";

const SCN = `
@scene intro
@once
@when !flag.met
msg 風が吹いた。
say 老人: 戻れ。
set met
add visits 1
choice 話しかける?
  | はい -> talk
  | いいえ -> end
@end
@scene talk
say 老人: 鍵を探せ。
set knows_key
@end
@scene gate
if flag.knows_key
  msg 鍵を知っている。
else
  msg 何も知らない。
end
@end
@scene again
add visits 1
msg 繰り返し。
@end
`;

async function publish(id: string, build: (d: Dungeon) => void, scenario: string | null = SCN) {
	const d = createDungeon({ id, name: id, width: 10, height: 10, floors: 2 });
	build(d);
	await env.PUBLISHED.put(`dungeons/${id}/manifest.json`, JSON.stringify({
		id, name: id, revision: 1, updatedAt: "2026-01-01T00:00:00Z", startPoint: d.startPoint,
		floors: d.floors.map((f) => ({ index: f.index, width: f.width, height: f.height })),
		...(scenario ? { hasScenario: true } : {}),
	}));
	for (const f of d.floors) await env.PUBLISHED.put(`dungeons/${id}/r1/floor-${f.index}.json`, JSON.stringify(f));
	if (scenario) await env.PUBLISHED.put(`dungeons/${id}/r1/scenario.scn`, scenario);
}
const put = (d: Dungeon, x: number, y: number, scene: string, fi = 0) => {
	const err = setEvent(d, fi, x, y, { type: "scenario", scene });
	if (err) throw new Error(err);
};

function client() {
	const pid = `pid=${crypto.randomUUID()}`;
	const call = (path: string, method = "POST", body?: unknown, headers: Record<string, string> = {}) =>
		SELF.fetch(`${ORIGIN}/api/player${path}`, {
			method, headers: { cookie: pid, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	return { call };
}
type C = ReturnType<typeof client>;
const start = async (c: C, id: string, floor: number, x?: number, y?: number) =>
	((await (await c.call("/scenario/start", "POST", { dungeonId: id, floor, ...(x === undefined ? {} : { x, y }) })).json()) as { scenario: any }).scenario;
const choose = async (c: C, id: string, index: number) => (await c.call("/scenario/choose", "POST", { dungeonId: id, index }));

describe("scenario API", () => {
	it("plays a scene from a cell event, applies flags, and handles a choice", async () => {
		await publish("sc1", (d) => { put(d, 2, 2, "intro"); put(d, 5, 5, "gate"); });
		const c = client();
		const gate0 = await start(c, "sc1", 0, 5, 5);
		expect(gate0.steps[0].text).toContain("何も知らない");
		const r = await start(c, "sc1", 0, 2, 2);
		expect(r.started).toBe(true);
		expect(r.steps.map((s: any) => s.t)).toEqual(["msg", "say"]);
		expect(r.choice).toEqual({ prompt: "話しかける?", options: ["はい", "いいえ"] });
		const after = (await (await choose(c, "sc1", 0)).json()) as { scenario: any };
		expect(after.scenario.steps[0]).toMatchObject({ t: "say", who: "老人" });
		expect(after.scenario.choice).toBeNull();
		// flags set by the scenario now steer another scene
		expect((await start(c, "sc1", 0, 5, 5)).steps[0].text).toContain("鍵を知っている");
	});

	it("honours @once / @when and keeps flags per player", async () => {
		await publish("sc2", (d) => put(d, 2, 2, "intro"));
		const a = client(), b = client();
		expect((await start(a, "sc2", 0, 2, 2)).started).toBe(true);
		expect((await start(a, "sc2", 0, 2, 2)).started).toBe(false); // once
		expect((await start(b, "sc2", 0, 2, 2)).started).toBe(true); // another player is unaffected
	});

	it("repeats scenes that are not @once and counts with numeric flags", async () => {
		await publish("sc3", (d) => put(d, 2, 2, "again"));
		const c = client();
		for (let i = 0; i < 3; i++) expect((await start(c, "sc3", 0, 2, 2)).started).toBe(true);
	});

	it("plays a floor's onEnter and ignores cells without a scenario event", async () => {
		await publish("sc4", (d) => { d.floors[1]!.onEnter = "again"; });
		const c = client();
		expect((await start(c, "sc4", 1)).started).toBe(true);
		expect((await start(c, "sc4", 0)).started).toBe(false);
		expect((await start(c, "sc4", 0, 3, 3)).started).toBe(false);
	});

	it("never takes a scene id from the client", async () => {
		await publish("sc5", (d) => put(d, 2, 2, "again"));
		const c = client();
		const res = await c.call("/scenario/start", "POST", { dungeonId: "sc5", floor: 0, x: 2, y: 2, scene: "talk" });
		const body = (await res.json()) as { scenario: any };
		expect(body.scenario.steps[0].text).toBe("繰り返し。"); // the event's own scene, not "talk"
	});

	it("rejects bad choices and choices with nothing pending", async () => {
		await publish("sc6", (d) => put(d, 2, 2, "intro"));
		const c = client();
		const none = await choose(c, "sc6", 0);
		expect(none.status).toBe(400);
		expect((await none.json() as { ok?: boolean }).ok).not.toBe(true);
		await start(c, "sc6", 0, 2, 2);
		for (const bad of [5, -1, 1.5, "0", null]) expect((await c.call("/scenario/choose", "POST", { dungeonId: "sc6", index: bad })).ok).toBe(false);
		expect((await c.call("/scenario/choose", "POST", { dungeonId: "other", index: 0 })).ok).toBe(false);
		expect((await choose(c, "sc6", 1)).ok).toBe(true); // "いいえ" -> end
		expect((await choose(c, "sc6", 1)).ok).toBe(false); // nothing pending any more
	});

	it("does nothing for dungeons without a scenario, and validates input", async () => {
		await publish("sc7", () => undefined, null);
		const c = client();
		expect((await start(c, "sc7", 0, 2, 2)).started).toBe(false);
		expect((await c.call("/scenario/choose", "POST", { dungeonId: "sc7", index: 0 })).status).toBe(400);
		expect((await c.call("/scenario/start", "POST", { dungeonId: "../x", floor: 0 })).status).toBe(400);
		await publish("sc8", (d) => put(d, 2, 2, "again"));
		expect((await c.call("/scenario/start", "POST", { dungeonId: "sc8", floor: 99 })).status).toBe(400);
		expect((await c.call("/scenario/start", "POST", { dungeonId: "sc8", floor: 0, x: -1, y: 2 })).status).toBe(400);
		expect((await c.call("/scenario/start", "POST", [])).status).toBe(400);
		expect((await c.call("/scenario/start", "POST", { dungeonId: "sc8", floor: 0 }, { origin: "https://evil.example" })).status).toBe(403);
		expect((await c.call("/scenario/start", "GET")).status).toBe(405);
	});

	it("refuses to start while a fight is in progress", async () => {
		await publish("sc9", (d) => { put(d, 2, 2, "again"); setEvent(d, 0, 4, 4, { type: "boss", monsters: [{ monsterId: "slime", count: 1 }] }); });
		const c = client();
		for (let i = 0; i < 2; i++) {
			const { bonus } = (await (await c.call("/roll", "POST")).json()) as { bonus: number };
			await c.call("/characters", "POST", { name: `h${i}`, race: "human", alignment: "good", class: "fighter", allocation: { str: Math.min(bonus, 10), int: 0, pie: 0, vit: Math.max(0, bonus - 10), agi: 0, luck: 0 } });
		}
		const roster = ((await (await c.call("", "GET")).json()) as { roster: { characters: { id: string }[] } }).roster;
		await c.call("/party", "PUT", { ids: roster.characters.map((x) => x.id) });
		await c.call("/event", "POST", { dungeonId: "sc9", floor: 0, x: 4, y: 4 });
		expect((await start(c, "sc9", 0, 2, 2)).started).toBe(false);
	});

	it("reads boss-cleared state through sys.boss in conditions", async () => {
		const scn = "@scene a\nif sys.boss.0_4_4\n  msg 倒した。\nelse\n  msg まだ。\nend\n@end";
		await publish("sc10", (d) => put(d, 2, 2, "a"), scn);
		const c = client();
		expect((await start(c, "sc10", 0, 2, 2)).steps[0].text).toBe("まだ。");
	});
});
