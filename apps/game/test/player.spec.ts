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
		expect(((await res.json()) as { roster: Roster }).roster).toEqual({ version: 1, characters: [], party: [] });
	});

	it("creates a character with the server-rolled bonus and persists it", async () => {
		const c = client();
		const res = await createFighter(c, "アリス");
		expect(res.status).toBe(200);
		const { roster } = (await (await c.call("")).json()) as { roster: Roster };
		expect(roster.characters).toHaveLength(1);
		expect(roster.characters[0]).toMatchObject({ name: "アリス", level: 1, class: "fighter", gold: 100 });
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
		expect((await c.call("/rest", "POST", {})).status).toBe(400);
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
		expect((await c.call("/rest", "POST", {})).status).toBe(200);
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
			await c.call("/rest", "POST", {});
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
