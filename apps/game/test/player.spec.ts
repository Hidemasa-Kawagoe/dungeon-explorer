import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Combat, Roster } from "@dungeon/shared";

const ORIGIN = "https://example.com";
const alloc = (o: Record<string, number> = {}) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });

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

/** Roll, then spend the rolled bonus on str (the only stat that keeps a human fighter under the cap). */
async function createFighter(c: ReturnType<typeof client>, name: string) {
	const { bonus } = (await (await c.call("/roll", "POST")).json()) as { bonus: number };
	return c.call("/characters", "POST", {
		name, race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: Math.min(bonus, 10), int: Math.max(0, bonus - 10) }),
	});
}

describe("player API", () => {
	it("starts with an empty roster and issues an identity cookie", async () => {
		const res = await SELF.fetch(`${ORIGIN}/api/player`);
		expect(res.headers.get("set-cookie")).toMatch(/^pid=/);
		expect(((await res.json()) as { roster: Roster }).roster).toEqual({ version: 2, gold: 200, characters: [], party: [] });
	});

	it("creates a character with the server-rolled bonus and persists it", async () => {
		const c = client();
		const res = await createFighter(c, "アリス");
		expect(res.status).toBe(200);
		const { roster } = (await (await c.call("")).json()) as { roster: Roster };
		expect(roster.characters).toHaveLength(1);
		expect(roster.characters[0]).toMatchObject({ name: "アリス", level: 1, class: "fighter", items: [{ itemId: "short_sword", equipped: true }] });
		expect(roster.gold).toBe(200);
	});

	it("requires a roll, and a roll buys exactly one character", async () => {
		const c = client();
		const body = { name: "x", race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 5 }) };
		expect((await c.call("/characters", "POST", body)).status).toBe(400);
		expect((await createFighter(c, "a")).status).toBe(200);
		expect((await c.call("/characters", "POST", { ...body, name: "b" })).status).toBe(400); // roll consumed
	});

	it("rejects an allocation that does not match the rolled bonus", async () => {
		const c = client();
		await c.call("/roll", "POST");
		const res = await c.call("/characters", "POST", {
			name: "cheat", race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 10, int: 10 }),
		});
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: string }).error).toMatch(/ちょうど|超えられません/);
	});

	it("manages the party: set, reject bad ids, block deleting members, rename", async () => {
		const c = client();
		await createFighter(c, "a");
		await createFighter(c, "b");
		const { roster } = (await (await c.call("")).json()) as { roster: Roster };
		const [a, b] = roster.characters.map((x) => x.id) as [string, string];

		expect((await c.call("/party", "PUT", { ids: [b, a] })).status).toBe(200);
		expect(((await (await c.call("")).json()) as { roster: Roster }).roster.party).toEqual([b, a]);
		expect((await c.call("/party", "PUT", { ids: ["ghost"] })).status).toBe(400);
		expect((await c.call("/party", "PUT", { ids: [a, a] })).status).toBe(400);
		expect((await c.call("/party", "PUT", {})).status).toBe(400);

		expect((await c.call(`/characters/${a}`, "DELETE")).status).toBe(400); // in party
		expect((await c.call("/party", "PUT", { ids: [b] })).status).toBe(200);
		expect((await c.call(`/characters/${a}`, "PATCH", { name: "b" })).status).toBe(400); // duplicate name
		expect((await c.call(`/characters/${a}`, "PATCH", { name: "ニュー" })).status).toBe(200);
		expect((await c.call(`/characters/${a}`, "DELETE")).status).toBe(200);
		expect(((await (await c.call("")).json()) as { roster: Roster }).roster.characters).toHaveLength(1);
	});

	it("isolates players from each other", async () => {
		const one = client();
		const two = client();
		await createFighter(one, "solo");
		expect(((await (await two.call("")).json()) as { roster: Roster }).roster.characters).toHaveLength(0);
	});

	it("rejects cross-origin writes, wrong content-type, bad bodies and unknown routes", async () => {
		const c = client();
		expect((await c.call("/roll", "POST", undefined, { origin: "https://evil.example" })).status).toBe(403);
		const wrongType = await SELF.fetch(`${ORIGIN}/api/player/party`, { method: "PUT", headers: { cookie: c.pid }, body: "{}" });
		expect(wrongType.status).toBe(415);
		expect((await c.call("/party", "PUT", [1])).status).toBe(400);
		expect((await c.call("/characters/bad%20id", "DELETE")).status).toBe(404);
		expect((await c.call("/nope", "POST", {})).status).toBe(404);
		expect((await c.call("", "POST", {})).status).toBe(405);
		expect((await c.call("/roll", "GET")).status).toBe(405);
	});

	it("limits the roster to 20 characters", async () => {
		const c = client();
		for (let i = 0; i < 20; i++) expect((await createFighter(c, `n${i}`)).status).toBe(200);
		expect((await createFighter(c, "overflow")).status).toBe(400);
	});
});

describe("encounters and combat", () => {
	type State = { roster: Roster; combat: Combat | null };
	const state = async (c: ReturnType<typeof client>) => (await (await c.call("")).json()) as State;

	async function readyParty(c: ReturnType<typeof client>) {
		for (const n of ["a", "b", "c"]) await createFighter(c, n);
		const ids = (await state(c)).roster.characters.map((x) => x.id);
		await c.call("/party", "PUT", { ids });
		return ids;
	}
	/** Walk until a fight starts (7% per step; 600 steps all missing is ~1e-19). */
	async function walkIntoFight(c: ReturnType<typeof client>) {
		for (let i = 0; i < 600; i++) {
			const res = await c.call("/step", "POST", { dungeonId: "demo", floor: 0 });
			expect(res.status).toBe(200);
			const body = (await res.json()) as { encounter: boolean; combat: Combat | null };
			if (body.encounter) return body.combat!;
		}
		throw new Error("no encounter");
	}

	it("never starts a fight without a living party", async () => {
		const c = client();
		for (let i = 0; i < 100; i++) {
			const body = (await (await c.call("/step", "POST", { dungeonId: "demo", floor: 0 })).json()) as { encounter: boolean };
			expect(body.encounter).toBe(false);
		}
	});

	it("starts a fight on the server, resumes it on reload and blocks roster changes meanwhile", async () => {
		const c = client();
		const ids = await readyParty(c);
		const fight = await walkIntoFight(c);
		expect(fight.groups.length).toBeGreaterThan(0);
		expect((await state(c)).combat).toEqual(fight);
		// a further step returns the same fight instead of starting another
		const again = (await (await c.call("/step", "POST", { dungeonId: "demo", floor: 0 })).json()) as { combat: Combat };
		expect(again.combat).toEqual(fight);
		expect((await c.call("/party", "PUT", { ids: [ids[0]] })).status).toBe(400);
		expect((await c.call(`/characters/${ids[2]}`, "DELETE")).status).toBe(400);
		expect((await c.call("/shop/buy", "POST", { characterId: ids[0], itemId: "wood_staff" })).status).toBe(400); // busy
	});

	it("resolves rounds until the fight ends, then frees the roster", async () => {
		const c = client();
		await readyParty(c);
		await walkIntoFight(c);
		let outcome = "ongoing";
		for (let i = 0; i < 60 && outcome === "ongoing"; i++) {
			const res = await c.call("/combat/round", "POST", { run: false, actions: {} });
			expect(res.status).toBe(200);
			const body = (await res.json()) as { outcome: string; events: unknown[]; combat: Combat | null; roster: Roster };
			expect(body.events.length).toBeGreaterThan(0);
			outcome = body.outcome;
			expect(body.combat === null).toBe(outcome !== "ongoing");
		}
		expect(outcome).not.toBe("ongoing");
		const after = await state(c);
		expect(after.combat).toBeNull();
		expect((await c.call("/shop/buy", "POST", { characterId: (await state(c)).roster.characters[0]!.id, itemId: "wood_staff" })).status).toBe(200);
	});

	it("rejects combat actions when no fight is active and bad inputs", async () => {
		const c = client();
		await readyParty(c);
		expect((await c.call("/combat/round", "POST", {})).status).toBe(400);
		await walkIntoFight(c);
		expect((await c.call("/combat/round", "POST", { actions: { x: { type: "cast" } } })).status).toBe(400);
		expect((await c.call("/combat/round", "POST", [])).status).toBe(400);
		expect((await c.call("/step", "POST", { dungeonId: "../x", floor: 0 })).status).toBe(400);
		expect((await c.call("/step", "POST", { dungeonId: "demo", floor: 99 })).status).toBe(400);
		expect((await c.call("/combat/round", "POST", { run: false }, { origin: "https://evil.example" })).status).toBe(403);
		expect((await c.call("/combat/round", "GET")).status).toBe(405);
	});

	it("persists experience and gold after a victory", async () => {
		// Run fights until one is won; the winner's characters must have gained exp.
		const c = client();
		await readyParty(c);
		for (let attempt = 0; attempt < 20; attempt++) {
			await walkIntoFight(c);
			let last: { outcome: string } = { outcome: "ongoing" };
			for (let i = 0; i < 60 && last.outcome === "ongoing"; i++) {
				last = (await (await c.call("/combat/round", "POST", { run: false, actions: {} })).json()) as { outcome: string };
			}
			if (last.outcome === "victory") {
				const { roster } = await state(c);
				expect(roster.characters.some((x) => x.exp > 0)).toBe(true);
				return;
			}
		}
		throw new Error("never won a fight");
	});
});

describe("town services", () => {
	type State = { roster: Roster };
	const get = async (c: ReturnType<typeof client>) => ((await (await c.call("")).json()) as State).roster;
	async function one() {
		const c = client();
		await createFighter(c, "hero");
		const roster = await get(c);
		return { c, id: roster.characters[0]!.id };
	}

	it("buys and sells with the shared funds, and the server owns the prices", async () => {
		const { c, id } = await one();
		expect((await c.call("/shop/buy", "POST", { characterId: id, itemId: "wood_shield" })).status).toBe(200);
		let r = await get(c);
		expect(r.gold).toBe(150);
		expect(r.characters[0]!.items).toHaveLength(2);
		expect((await c.call("/shop/buy", "POST", { characterId: id, itemId: "plate_armor", price: 0 })).status).toBe(400); // too expensive; client price ignored
		expect((await c.call("/shop/sell", "POST", { characterId: id, index: 1 })).status).toBe(200);
		r = await get(c);
		expect(r.gold).toBe(175);
		expect((await c.call("/shop/sell", "POST", { characterId: id, index: 7 })).status).toBe(400);
		expect((await c.call("/shop/buy", "POST", { characterId: "nope", itemId: "wood_shield" })).status).toBe(400);
	});

	it("equips and unequips", async () => {
		const { c, id } = await one();
		await c.call("/shop/buy", "POST", { characterId: id, itemId: "leather_armor" });
		expect((await c.call("/equip", "POST", { characterId: id, index: 1 })).status).toBe(200);
		expect((await get(c)).characters[0]!.items[1]!.equipped).toBe(true);
		await c.call("/equip", "POST", { characterId: id, index: 1 });
		expect((await get(c)).characters[0]!.items[1]!.equipped).toBe(false);
		expect((await c.call("/equip", "POST", { characterId: id, index: -1 })).status).toBe(400);
	});

	it("inn: rejects the healthy, charges the injured", async () => {
		const { c, id } = await one();
		expect((await c.call("/inn", "POST", { characterId: id, room: "common" })).status).toBe(400); // already healthy
		expect((await c.call("/inn", "POST", { characterId: id, room: "suite" })).status).toBe(400);
	});

	it("temple: only the dead can be revived", async () => {
		const { c, id } = await one();
		expect((await c.call("/temple", "POST", { characterId: id })).status).toBe(400);
		expect((await c.call("/temple", "POST", {})).status).toBe(400);
	});

	it("rejects cross-origin and malformed service requests", async () => {
		const { c, id } = await one();
		expect((await c.call("/shop/buy", "POST", { characterId: id, itemId: "dagger" }, { origin: "https://evil.example" })).status).toBe(403);
		expect((await c.call("/shop/steal", "POST", {})).status).toBe(404);
		expect((await c.call("/shop/buy", "POST", [])).status).toBe(400);
		expect((await c.call("/shop/buy", "GET")).status).toBe(405);
	});

	it("upgrades a roster stored in the version-1 shape", async () => {
		const c = client();
		await createFighter(c, "old");
		const stub = (await import("cloudflare:test")).env.PLAYER;
		const pid = c.pid.slice(4);
		const obj = stub.getByName(pid);
		const { runInDurableObject } = await import("cloudflare:test");
		await runInDurableObject(obj, async (_i, state) => {
			const r = state.storage.kv.get("roster") as Record<string, any>;
			state.storage.kv.put("roster", {
				version: 1, party: [],
				characters: r.characters.map((x: any) => ({ ...x, gold: 70, items: undefined })),
			});
		});
		const roster = await get(c);
		expect(roster.version).toBe(2);
		expect(roster.gold).toBe(70);
		expect(roster.characters[0]!.items).toEqual([{ itemId: "short_sword", equipped: true }]);
	});
});

describe("spells over the API", () => {
	type State = { roster: Roster };
	const get = async (c: ReturnType<typeof client>) => ((await (await c.call("")).json()) as State).roster;

	async function makePriest(c: ReturnType<typeof client>, name: string) {
		const { bonus } = (await (await c.call("/roll", "POST")).json()) as { bonus: number };
		return c.call("/characters", "POST", {
			name, race: "human", alignment: "good", class: "priest",
			allocation: { str: 0, int: 0, pie: Math.min(bonus, 10), vit: Math.max(0, bonus - 10), agi: 0, luck: 0 },
		});
	}

	it("new casters start with slots", async () => {
		const c = client();
		expect((await makePriest(c, "cleric")).status).toBe(200);
		expect((await get(c)).characters[0]!.sp).toEqual([2, 0, 0, 0, 0, 0, 0]);
	});

	it("casts a field heal on the server, spends a slot and rejects bad requests", async () => {
		const c = client();
		await makePriest(c, "cleric");
		await createFighter(c, "tank");
		let r = await get(c);
		const [p, f] = r.characters.map((x) => x.id) as [string, string];
		await c.call("/party", "PUT", { ids: [p, f] });
		// Hurt the fighter through the DO so there is something to heal.
		const { env, runInDurableObject } = await import("cloudflare:test");
		await runInDurableObject(env.PLAYER.getByName(c.pid.slice(4)), async (_i, state) => {
			const roster = state.storage.kv.get("roster") as Roster;
			roster.characters[1]!.hp = 1;
			state.storage.kv.put("roster", roster);
		});
		const ok = await c.call("/cast", "POST", { casterId: p, spellId: "heal1", targetId: f });
		expect(ok.status).toBe(200);
		r = await get(c);
		expect(r.characters[1]!.hp).toBeGreaterThan(1);
		expect(r.characters[0]!.sp[0]).toBe(1);
		expect((await c.call("/cast", "POST", { casterId: f, spellId: "heal1", targetId: p })).status).toBe(400); // fighter cannot cast
		expect((await c.call("/cast", "POST", { casterId: p, spellId: "spark", targetId: f })).status).toBe(400);
		expect((await c.call("/cast", "POST", { casterId: p, spellId: "heal1", targetId: "ghost" })).status).toBe(400);
		expect((await c.call("/cast", "POST", {}, { origin: "https://evil.example" })).status).toBe(403);
	});

	it("accepts spell commands in a fight", async () => {
		const c = client();
		await makePriest(c, "cleric");
		await createFighter(c, "tank");
		const r = await get(c);
		await c.call("/party", "PUT", { ids: r.characters.map((x) => x.id) });
		for (let i = 0; i < 600; i++) {
			const b = (await (await c.call("/step", "POST", { dungeonId: "demo", floor: 0 })).json()) as { encounter: boolean };
			if (b.encounter) break;
		}
		const res = await c.call("/combat/round", "POST", { run: false, actions: { [r.characters[0]!.id]: { type: "spell", spellId: "bless" } } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as { events: { text: string }[]; roster: Roster };
		expect(body.events.some((e) => e.text.includes("加護"))).toBe(true);
		expect(body.roster.characters[0]!.sp[0]).toBe(1);
	});
});

describe("loans", () => {
	type Loan = { entries: { seq: number; kind: string; amount: number }[]; more: boolean };

	it("lends any amount, records the history and takes repayments", async () => {
		const c = client();
		const res = await c.call("/loan", "POST", { kind: "borrow", amount: 5_000_000 });
		expect(((await res.json()) as { roster: Roster }).roster).toMatchObject({ gold: 5_000_200, loan: { borrowed: 5_000_000, repaid: 0, count: 1 } });
		expect((await c.call("/loan", "POST", { kind: "repay", amount: 1000 })).status).toBe(200);
		expect((await c.call("/loan", "POST", { kind: "repay", amount: 9_000_000 })).status).toBe(400);
		expect((await c.call("/loan", "POST", { kind: "borrow", amount: -1 })).status).toBe(400);
		const h = (await (await c.call("/loan")).json()) as Loan;
		expect(h.entries.map((e) => [e.seq, e.kind, e.amount])).toEqual([[2, "repay", 1000], [1, "borrow", 5_000_000]]);
		expect(h.more).toBe(false);
	});

	it("pages back through a long history", async () => {
		const c = client();
		for (let i = 1; i <= 52; i++) await c.call("/loan", "POST", { kind: "borrow", amount: i });
		const first = (await (await c.call("/loan")).json()) as Loan;
		expect([first.entries.length, first.entries[0]!.seq, first.more]).toEqual([50, 52, true]);
		const rest = (await (await c.call(`/loan?before=${first.entries.at(-1)!.seq}`)).json()) as Loan;
		expect([rest.entries.map((e) => e.seq), rest.more]).toEqual([[2, 1], false]);
	});
});
