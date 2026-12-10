import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { Roster } from "@dungeon/shared";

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
