import { describe, expect, it } from "vitest";
import {
	MONSTERS, TREASURES, addLoot, chestTreasure, createRng, emptyRoster, lootValue, normalizeRoster, sellLoot,
} from "../src";

describe("treasures", () => {
	it("stacks in the party bag and ignores unknown ids", () => {
		const r = emptyRoster();
		addLoot(r, { old_coin: 2, nothing: 5 });
		addLoot(r, { old_coin: 1, amber: 1 });
		expect(r.loot).toEqual({ old_coin: 3, amber: 1 });
		expect(lootValue(r)).toBe(3 * 12 + 250);
		expect(normalizeRoster(JSON.parse(JSON.stringify(r)))?.loot).toEqual(r.loot);
	});

	it("sells some of one kind, then everything", () => {
		const r = emptyRoster();
		addLoot(r, { old_coin: 3, amber: 1 });
		expect(sellLoot(r, "old_coin", 2)).toBeNull();
		expect(r.gold).toBe(200 + 24);
		expect(r.loot).toEqual({ old_coin: 1, amber: 1 });
		expect(sellLoot(r)).toBeNull();
		expect(r.gold).toBe(200 + 24 + 12 + 250);
		expect(r.loot).toEqual({});
	});

	it("refuses bad sales without changing anything", () => {
		const r = emptyRoster();
		expect(sellLoot(r)).not.toBeNull();
		addLoot(r, { old_coin: 1 });
		for (const [id, n] of [["old_coin", 2], ["old_coin", 0], ["old_coin", -1], ["old_coin", 0.5], ["amber", 1], ["__proto__", 1]] as const) {
			expect(sellLoot(r, id, n)).not.toBeNull();
		}
		expect(r).toMatchObject({ gold: 200, loot: { old_coin: 1 } });
	});

	it("honours a chest's fixed contents and otherwise rolls on the floor's table", () => {
		const rng = createRng(1);
		expect(chestTreasure(0, "royal_crest", rng).id).toBe("royal_crest");
		for (let i = 0; i < 200; i++) {
			expect(chestTreasure(0, undefined, rng).value).toBeLessThanOrEqual(250);
			expect(chestTreasure(19, "not_an_item", rng).value).toBeGreaterThanOrEqual(250);
		}
	});

	it("every monster drop refers to a real treasure", () => {
		for (const m of Object.values(MONSTERS)) for (const d of m.loot ?? []) expect(TREASURES[d.itemId]).toBeDefined();
	});
});
