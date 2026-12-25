import { env, SELF, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
	createDungeon, setEncounter, setEvent, type CellEvent, type Combat, type Dungeon, type EncounterConfig, type Roster,
} from "@dungeon/shared";

const ORIGIN = "https://example.com";

/** Publish a 2-floor open-room dungeon to R2 under `id`, after letting `build` add events. */
async function publish(id: string, build: (d: Dungeon) => void) {
	const d = createDungeon({ id, name: id, width: 10, height: 10, floors: 2 });
	build(d);
	await env.PUBLISHED.put(`dungeons/${id}/manifest.json`, JSON.stringify({
		id, name: id, revision: 1, updatedAt: "2026-01-01T00:00:00Z", startPoint: d.startPoint,
		floors: d.floors.map((f) => ({ index: f.index, width: f.width, height: f.height })),
	}));
	for (const f of d.floors) await env.PUBLISHED.put(`dungeons/${id}/r1/floor-${f.index}.json`, JSON.stringify(f));
}
const put = (d: Dungeon, x: number, y: number, ev: CellEvent, fi = 0) => {
	const err = setEvent(d, fi, x, y, ev);
	if (err) throw new Error(err);
};

function client() {
	const pid = `pid=${crypto.randomUUID()}`;
	const call = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
		SELF.fetch(`${ORIGIN}/api/player${path}`, {
			method,
			headers: { cookie: pid, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	return { pid, call };
}
type C = ReturnType<typeof client>;
const alloc = (o: Record<string, number>) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });

async function party(c: C, n = 2) {
	const ids: string[] = [];
	for (let i = 0; i < n; i++) {
		const { bonus } = (await (await c.call("/roll", "POST")).json()) as { bonus: number };
		await c.call("/characters", "POST", { name: `h${i}`, race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: Math.min(bonus, 10), vit: Math.max(0, bonus - 10) }) });
	}
	const roster = ((await (await c.call("")).json()) as { roster: Roster }).roster;
	for (const ch of roster.characters) ids.push(ch.id);
	await c.call("/party", "PUT", { ids });
	return ids;
}
const stepOn = (c: C, id: string, floor: number, x: number, y: number) => c.call("/event", "POST", { dungeonId: id, floor, x, y });
const outcome = async (res: Response) => ((await res.json()) as { outcome: any }).outcome;

describe("cell events", () => {
	it("only applies events that exist in the published floor", async () => {
		await publish("ev1", (d) => put(d, 3, 3, { type: "message", text: "壁に文字が刻まれている" }));
		const c = client();
		expect(await outcome(await stepOn(c, "ev1", 0, 3, 3))).toEqual({ kind: "message", text: "壁に文字が刻まれている" });
		expect(await outcome(await stepOn(c, "ev1", 0, 4, 4))).toEqual({ kind: "none" });
		expect(await outcome(await stepOn(c, "nope", 0, 3, 3))).toEqual({ kind: "none" });
	});

	it("damage floors hurt the party on the server and can kill", async () => {
		await publish("ev2", (d) => { put(d, 2, 2, { type: "damage", amount: 3 }); put(d, 5, 5, { type: "damage", amount: 30 }); });
		const c = client();
		await party(c);
		const hit = await outcome(await stepOn(c, "ev2", 0, 2, 2));
		expect(hit.kind).toBe("damage");
		expect(hit.roster.characters.every((x: any) => x.hp < x.maxHp)).toBe(true);
		const wipe = await outcome(await stepOn(c, "ev2", 0, 5, 5));
		expect(wipe.wipe).toBe(true); // everyone died: carried back to town and revived
		expect(wipe.roster.characters.every((x: any) => x.status === "ok" && x.hp === x.maxHp)).toBe(true);
		expect(wipe.roster.gold).toBeLessThan(200);
	});

	it("teleporters and pits return where to move; pits hurt", async () => {
		await publish("ev3", (d) => {
			put(d, 2, 2, { type: "teleport", to: { floor: 1, x: 7, y: 7 } });
			put(d, 3, 2, { type: "pit", to: { floor: 1, x: 3, y: 2 }, amount: 2 });
		});
		const c = client();
		await party(c);
		const tp = await outcome(await stepOn(c, "ev3", 0, 2, 2));
		expect(tp).toMatchObject({ kind: "move", to: { floor: 1, x: 7, y: 7 } });
		const pit = await outcome(await stepOn(c, "ev3", 0, 3, 2));
		expect(pit).toMatchObject({ kind: "move", to: { floor: 1, x: 3, y: 2 } });
		expect(pit.roster.characters[0].hp).toBeLessThan(pit.roster.characters[0].maxHp);
	});

	it("spinners give a random facing", async () => {
		await publish("ev4", (d) => put(d, 2, 2, { type: "spinner" }));
		const c = client();
		const dirs = new Set<number>();
		for (let i = 0; i < 40; i++) dirs.add((await outcome(await stepOn(c, "ev4", 0, 2, 2))).dir);
		expect(dirs.size).toBeGreaterThan(1);
		for (const d of dirs) expect([0, 1, 2, 3]).toContain(d);
	});

	it("a boss fight starts once, then is remembered after the win", async () => {
		await publish("ev5", (d) => put(d, 4, 4, { type: "boss", monsters: [{ monsterId: "slime", count: 1 }], text: "巨大なスライムだ!" }));
		const c = client();
		await party(c, 4);
		const first = await outcome(await stepOn(c, "ev5", 0, 4, 4));
		expect(first.kind).toBe("boss");
		expect(first.combat.fixed).toBe("0:4,4");
		expect(first.combat.surprise).toBeNull();
		// the fight is persisted: another step returns "none" while it is in progress
		expect((await outcome(await stepOn(c, "ev5", 0, 4, 4))).kind).toBe("none");
		let res: any = { outcome: "ongoing" };
		for (let i = 0; i < 60 && res.outcome === "ongoing"; i++) res = await (await c.call("/combat/round", "POST", { run: false, actions: {} })).json();
		if (res.outcome === "victory") expect((await outcome(await stepOn(c, "ev5", 0, 4, 4))).kind).toBe("none");
		else expect(res.outcome).toBe("wipe"); // (a lost fight may be retried)
	});

	it("ignores events when no fight is possible (dead party) and rejects bad requests", async () => {
		await publish("ev6", (d) => put(d, 4, 4, { type: "boss", monsters: [{ monsterId: "ogre", count: 1 }] }));
		const c = client();
		expect((await outcome(await stepOn(c, "ev6", 0, 4, 4))).kind).toBe("none"); // empty party
		expect((await c.call("/event", "POST", { dungeonId: "../x", floor: 0, x: 1, y: 1 })).status).toBe(400);
		expect((await c.call("/event", "POST", { dungeonId: "ev6", floor: 0, x: -1, y: 1 })).status).toBe(400);
		expect((await c.call("/event", "POST", { dungeonId: "ev6", floor: "0", x: 1, y: 1 })).status).toBe(400);
		expect((await c.call("/event", "POST", [])).status).toBe(400);
		expect((await c.call("/event", "POST", { dungeonId: "ev6", floor: 0, x: 1, y: 1 }, { origin: "https://evil.example" })).status).toBe(403);
		expect((await c.call("/event", "GET")).status).toBe(405);
	});
});

describe("per-floor encounter settings", () => {
	const cfg = (rate: number, ids: string[]): EncounterConfig => ({ rate, table: ids.map((monsterId) => ({ monsterId, weight: 10 })) });
	async function walk(c: C, id: string, steps: number) {
		const seen = new Set<string>();
		let fights = 0;
		for (let i = 0; i < steps; i++) {
			const b = (await (await c.call("/step", "POST", { dungeonId: id, floor: 0 })).json()) as { encounter: boolean; combat: Combat | null };
			if (!b.encounter) continue;
			fights++;
			for (const g of b.combat!.groups) seen.add(g.monsterId);
			// end the fight so the next step can start a new one
			await runInDurableObject(env.PLAYER.getByName(c.pid.slice(4)), async (_i, state) => { state.storage.kv.delete("combat"); });
		}
		return { seen, fights };
	}

	it("uses the floor's table and rate from the published data", async () => {
		await publish("en1", (d) => setEncounter(d, 0, cfg(0.5, ["ogre", "orc"])));
		const c = client();
		await party(c);
		const { seen, fights } = await walk(c, "en1", 120);
		expect(fights).toBeGreaterThan(30);
		expect([...seen].every((m) => m === "ogre" || m === "orc")).toBe(true);
	});

	it("a floor with rate 0 or an empty table has no random fights", async () => {
		await publish("en2", (d) => { setEncounter(d, 0, cfg(0, ["slime"])); setEncounter(d, 1, cfg(0.5, [])); });
		const c = client();
		await party(c);
		expect((await walk(c, "en2", 150)).fights).toBe(0);
		const b = (await (await c.call("/step", "POST", { dungeonId: "en2", floor: 1 })).json()) as { encounter: boolean };
		expect(b.encounter).toBe(false);
	});

	it("falls back to the default table for unknown dungeons", async () => {
		const c = client();
		await party(c);
		expect((await walk(c, "not-published", 300)).fights).toBeGreaterThan(0);
	});
});

describe("recovery codes", () => {
	it("moves a player to another browser and revokes the old code on reissue", async () => {
		const a = client();
		await party(a);
		const issued = (await (await a.call("/recovery/issue", "POST", {})).json()) as { code: string };
		expect(issued.code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);

		const b = client();
		const res = await b.call("/recovery/redeem", "POST", { code: issued.code.toLowerCase().replaceAll("-", " ") });
		expect(res.status).toBe(200);
		const cookie = res.headers.get("set-cookie")!;
		expect(cookie).toContain(`pid=${a.pid.slice(4)}`);
		expect(cookie).toMatch(/HttpOnly.*Secure/);
		const roster = ((await (await SELF.fetch(`${ORIGIN}/api/player`, { headers: { cookie: cookie.split(";")[0]! } })).json()) as { roster: Roster }).roster;
		expect(roster.characters).toHaveLength(2);

		const second = (await (await a.call("/recovery/issue", "POST", {})).json()) as { code: string };
		expect(second.code).not.toBe(issued.code);
		expect((await client().call("/recovery/redeem", "POST", { code: issued.code })).status).toBe(404);
		expect((await client().call("/recovery/redeem", "POST", { code: second.code })).status).toBe(200);
	});

	it("rejects malformed and unknown codes and cross-origin requests", async () => {
		const c = client();
		for (const code of ["", "short", "ILLEGAL!ILLEGAL!", 12, null]) expect((await c.call("/recovery/redeem", "POST", { code })).status).toBe(400);
		expect((await c.call("/recovery/redeem", "POST", { code: "ABCD-EFGH-JKLM-NPQR" })).status).toBe(404);
		expect((await c.call("/recovery/issue", "POST", {}, { origin: "https://evil.example" })).status).toBe(403);
		expect((await c.call("/recovery/redeem", "POST", { code: "ABCD-EFGH-JKLM-NPQR" }, { origin: "https://evil.example" })).status).toBe(403);
		expect((await c.call("/recovery/issue", "GET")).status).toBe(405);
	});
});

describe("expeditions", () => {
	type Records = { latest: any[]; deepest: any[]; richest: any[] };
	// the board is shared by every test player: pick out the caller's own rows
	const mine = async (c: C) => (await records(c)).latest.filter((e) => e.mine);
	const records = async (c: C) => (await (await c.call("/expedition")).json()) as Records;
	const go = (c: C, dungeonId: string) => c.call("/expedition/start", "POST", { dungeonId });

	it("records the party name, deepest floor and balance on return", async () => {
		await publish("ex1", (d) => { setEncounter(d, 0, { rate: 0, table: [] }); setEncounter(d, 1, { rate: 0, table: [] }); });
		const c = client();
		expect((await go(c, "ex1")).status).toBe(400); // no party yet
		await party(c);
		expect((await c.call("/party-name", "POST", { name: "勝手な名前" })).status).toBe(400);
		expect((await c.call("/party-name", "POST", { name: "銀の灯火" })).status).toBe(200);
		expect((await go(c, "missing")).status).toBe(400);
		expect((await go(c, "ex1")).status).toBe(200);
		const res = await c.call("/step", "POST", { dungeonId: "ex1", floor: 1 });
		expect(res.status).toBe(200);
		await c.call("/expedition/return", "POST");
		await c.call("/expedition/return", "POST"); // a second call records nothing
		const own = await mine(c);
		expect(own).toHaveLength(1);
		expect(own[0]).toMatchObject({ partyName: "銀の灯火", dungeonName: "ex1", deepest: 1, balance: 0, debt: 0, wiped: false });
		expect(await mine(c)).toHaveLength(1); // publishing again adds nothing
	});

	it("records a wiped party with its loss", async () => {
		await publish("ex2", (d) => put(d, 5, 5, { type: "damage", amount: 30 }));
		const c = client();
		await party(c);
		await go(c, "ex2");
		await stepOn(c, "ex2", 0, 5, 5);
		expect((await mine(c))[0]).toMatchObject({ partyName: "名もなき一行", wiped: true, balance: -100 });
	});

	it("shows other players' parties with their debt, ranked, without identifying them", async () => {
		await publish("ex3", (d) => { setEncounter(d, 0, { rate: 0, table: [] }); put(d, 5, 5, { type: "damage", amount: 30 }); });
		const rich = client(), other = client();
		await party(rich);
		await rich.call("/loan", "POST", { kind: "borrow", amount: 7000 });
		await go(rich, "ex3");
		// no town business while the party is out
		expect((await rich.call("/loan", "POST", { kind: "borrow", amount: 1 })).status).toBe(400);
		await rich.call("/expedition/return", "POST");
		await records(rich); // loading the board is what publishes
		const seen = (await records(other)).latest.find((e) => e.dungeonName === "ex3");
		expect(seen).toMatchObject({ debt: 7000, balance: 0, mine: false });
		expect(Object.keys(seen).sort()).toEqual(["at", "balance", "debt", "deepest", "dungeonName", "mine", "partyName", "wiped"]);
		const r = await records(other);
		expect(r.richest.map((e) => e.balance)).toEqual(r.richest.map((e) => e.balance).sort((a, b) => b - a));
		expect(r.deepest.map((e) => e.deepest)).toEqual(r.deepest.map((e) => e.deepest).sort((a, b) => b - a));
	});
});
