import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CellType, chestKey, createDungeon, setCell, type Roster } from "@dungeon/shared";

const ORIGIN = "https://example.com";

function client() {
	const id = crypto.randomUUID();
	const call = async (path: string, method = "GET", body?: unknown) => {
		const res = await SELF.fetch(`${ORIGIN}/api/player${path}`, {
			method,
			headers: { cookie: `pid=${id}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: res.status, body: (await res.json()) as { roster: Roster; itemId: string | null; opened: string[] } };
	};
	return { id, call };
}

/** A one-floor dungeon with a chest at (2,2) and a fixed-content chest at (4,4). */
async function publish(id: string) {
	const d = createDungeon({ id, name: id, width: 8, height: 8, floors: 1 });
	const f = d.floors[0]!;
	for (const n of [2, 4]) {
		setCell(f, n, n, CellType.CHEST);
		f.chests[chestKey(n, n)] = { id: `c${n}`, ...(n === 4 ? { contents: "royal_crest" } : {}) };
	}
	await env.PUBLISHED.put(`dungeons/${id}/manifest.json`, JSON.stringify({
		id, name: id, revision: 1, updatedAt: "2026-01-01T00:00:00Z", startPoint: d.startPoint,
		floors: [{ index: 0, width: 8, height: 8 }],
	}));
	await env.PUBLISHED.put(`dungeons/${id}/r1/floor-0.json`, JSON.stringify(f));
}

async function enter(c: ReturnType<typeof client>, dungeonId: string) {
	await runInDurableObject(env.PLAYER.getByName(c.id), (_, state) => {
		state.storage.kv.put("roster", {
			version: 2, gold: 0, party: ["a"],
			characters: [{ id: "a", name: "a", race: "human", alignment: "good", class: "fighter", level: 1, exp: 0, hp: 9, maxHp: 9, status: "ok", stats: { str: 10, int: 8, pie: 8, vit: 10, agi: 8, luck: 8 }, items: [], sp: [] }],
		});
	});
	expect((await c.call("/expedition/start", "POST", { dungeonId })).status).toBe(200);
}

/** Put a bag straight into storage: what drops in a fight is random. */
const giveLoot = (id: string, loot: Record<string, number>) =>
	runInDurableObject(env.PLAYER.getByName(id), (_, state) => {
		state.storage.kv.put("roster", { version: 2, gold: 100, characters: [], party: [], loot });
	});

describe("treasure API", () => {
	it("sells from the bag and keeps the result", async () => {
		const c = client();
		await giveLoot(c.id, { old_coin: 2, amber: 1 });
		expect((await c.call("/shop/sell-loot", "POST", { itemId: "old_coin", count: 3 })).status).toBe(400);
		expect((await c.call("/shop/sell-loot", "POST", { itemId: "old_coin", count: 1 })).body.roster.gold).toBe(112);
		const all = await c.call("/shop/sell-loot", "POST", {});
		expect(all.body.roster).toMatchObject({ gold: 112 + 12 + 250, loot: {} });
		expect((await c.call("")).body.roster.gold).toBe(374);
	});

	it("starts with no opened chests and refuses a chest that is not in the published floor", async () => {
		const c = client();
		expect((await c.call("/chest?dungeonId=nowhere")).body.opened).toEqual([]);
		expect((await c.call("/chest", "POST", { dungeonId: "nowhere", floor: 0, x: 1, y: 1 })).status).toBe(400);
		expect((await c.call("/chest", "POST", { dungeonId: "nowhere", floor: 0, x: -1, y: 1 })).status).toBe(400);
	});

	it("pays out each chest once, and only to a party exploring that dungeon", async () => {
		await publish("chest1");
		const c = client();
		const open = (x: number, y: number) => c.call("/chest", "POST", { dungeonId: "chest1", floor: 0, x, y });
		expect((await open(2, 2)).status).toBe(400); // nobody is down there

		await enter(c, "chest1");
		expect((await open(3, 3)).status).toBe(400); // no chest
		const first = await open(2, 2);
		expect(first.body.itemId).not.toBeNull();
		expect(first.body.roster.loot).toEqual({ [first.body.itemId!]: 1 });
		const again = await open(2, 2);
		expect(again.body.itemId).toBeNull();
		expect(again.body.roster.loot).toEqual({ [first.body.itemId!]: 1 });
		expect((await open(4, 4)).body.itemId).toBe("royal_crest");
		expect((await c.call("/chest?dungeonId=chest1")).body.opened).toEqual(["0:2,2", "0:4,4"]);
	});
});
