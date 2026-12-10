import { describe, expect, it } from "vitest";
import {
	MAX_ITEMS, ITEMS, addCharacter, buyItem, createCharacter, emptyRoster, innCost, reviveAtTemple, reviveChance, reviveCost,
	sellItem, stayAtInn, toggleEquip, setParty, giveDrop, sellPrice, armorBonus, createRng, type Character, type Roster,
} from "../src";

const alloc = (o: Record<string, number>) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });
function setup(gold = 1000): { r: Roster; f: Character; m: Character } {
	const r = emptyRoster();
	r.gold = gold;
	const f = createCharacter({ id: "f", name: "f", race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 5, vit: 5 }) }, 10) as Character;
	const m = createCharacter({ id: "m", name: "m", race: "elf", alignment: "good", class: "mage", allocation: alloc({ int: 5, vit: 5 }) }, 10) as Character;
	addCharacter(r, f);
	addCharacter(r, m);
	return { r, f: r.characters[0]!, m: r.characters[1]! };
}

describe("inn", () => {
	it("charges by level and heals by room grade", () => {
		const { r, f } = setup();
		f.level = 3;
		f.hp = 1;
		f.maxHp = 20;
		expect(innCost(f, "common")).toBe(15);
		expect(stayAtInn(r, "f", "common")).toBeNull();
		expect(f.hp).toBe(11);
		expect(r.gold).toBe(985);
		expect(stayAtInn(r, "f", "private")).toBeNull();
		expect(f.hp).toBe(20);
		expect(r.gold).toBe(940);
	});
	it("refuses when poor, healthy, dead or the room is unknown, without charging", () => {
		const { r, f } = setup(3);
		f.hp = 1;
		expect(stayAtInn(r, "f", "common")).toMatch(/足りません/);
		expect(r.gold).toBe(3);
		expect(stayAtInn(r, "f", "suite")).toMatch(/不正/);
		expect(stayAtInn(r, "ghost", "common")).toMatch(/見つかりません/);
		r.gold = 100;
		f.status = "dead";
		expect(stayAtInn(r, "f", "common")).toMatch(/寺院/);
		f.status = "ok";
		f.hp = f.maxHp;
		expect(stayAtInn(r, "f", "common")).toMatch(/必要がありません/);
		expect(r.gold).toBe(100);
	});
});

describe("temple", () => {
	it("revives, turns failures into ashes and finally loses the character", () => {
		const { r, f } = setup();
		f.status = "dead";
		expect(reviveCost(f)).toBe(50);
		const always = () => 0; // always succeeds
		const never = () => 0.999;
		expect(reviveAtTemple(r, "f", never)).toMatchObject({ ok: true, outcome: "ashes" });
		expect(f.status).toBe("ashes");
		expect(reviveCost(f)).toBe(100);
		expect(r.gold).toBe(1000 - 50 - 100 + 100); // second charge not yet taken
		const before = r.gold;
		expect(reviveAtTemple(r, "f", always)).toMatchObject({ ok: true, outcome: "revived" });
		expect(f.status).toBe("ok");
		expect(f.hp).toBe(Math.max(1, Math.floor(f.maxHp / 2)));
		expect(r.gold).toBe(before - 100);

		f.status = "ashes";
		setParty(r, ["f"]);
		expect(reviveAtTemple(r, "f", never)).toMatchObject({ ok: true, outcome: "lost" });
		expect(r.characters.map((c) => c.id)).toEqual(["m"]);
		expect(r.party).toEqual([]);
	});
	it("refuses the living and the broke without charging; ashes are harder", () => {
		const { r, f } = setup(10);
		expect(reviveAtTemple(r, "f", () => 0)).toMatchObject({ ok: false });
		f.status = "dead";
		expect(reviveAtTemple(r, "f", () => 0)).toMatchObject({ ok: false });
		expect(r.gold).toBe(10);
		const ashes = { ...f, status: "ashes" as const };
		expect(reviveChance(ashes)).toBeLessThan(reviveChance({ ...f, status: "dead" }));
		expect(reviveChance({ ...f, stats: { ...f.stats, vit: 18 } })).toBeLessThanOrEqual(0.9);
	});
});

describe("shop", () => {
	it("buys with party funds, sells for half and enforces the carry limit", () => {
		const { r, f } = setup(500);
		expect(buyItem(r, "f", "long_sword")).toBeNull();
		expect(r.gold).toBe(100);
		expect(f.items.at(-1)).toEqual({ itemId: "long_sword", equipped: false });
		expect(buyItem(r, "f", "plate_armor")).toMatch(/足りません/);
		expect(buyItem(r, "f", "nothing")).toMatch(/見つかりません/);
		expect(buyItem(r, "f", { toString: "x" })).toMatch(/見つかりません/);
		expect(buyItem(r, "f", "__proto__")).toMatch(/見つかりません/);
		expect(sellItem(r, "f", 1)).toBeNull();
		expect(r.gold).toBe(100 + sellPrice(ITEMS.long_sword!));
		expect(sellItem(r, "f", 9)).toMatch(/見つかりません/);
		expect(sellItem(r, "f", "0")).toMatch(/見つかりません/);
		r.gold = 10_000;
		while (f.items.length < MAX_ITEMS) expect(buyItem(r, "f", "wood_staff")).toBeNull();
		expect(buyItem(r, "f", "wood_staff")).toMatch(/いっぱい/);
	});
	it("equips one item per slot, restricts by class and unequips on toggle", () => {
		const { r, f, m } = setup(2000);
		buyItem(r, "f", "long_sword");
		buyItem(r, "f", "plate_armor");
		buyItem(r, "f", "iron_shield");
		expect(toggleEquip(r, "f", 1)).toBeNull(); // long sword replaces the short sword
		expect(f.items.filter((i) => i.equipped && ITEMS[i.itemId]!.slot === "weapon").map((i) => i.itemId)).toEqual(["long_sword"]);
		expect(toggleEquip(r, "f", 2)).toBeNull();
		expect(toggleEquip(r, "f", 3)).toBeNull();
		expect(armorBonus(f.items)).toBe(8);
		expect(toggleEquip(r, "f", 2)).toBeNull(); // take it off
		expect(armorBonus(f.items)).toBe(2);
		r.gold = 5000;
		buyItem(r, "m", "plate_armor");
		expect(toggleEquip(r, "m", 1)).toMatch(/装備できません/);
		expect(m.items[1]!.equipped).toBe(false);
		expect(toggleEquip(r, "m", 7)).toMatch(/見つかりません/);
	});
	it("gives drops only to living members with space", () => {
		const { f, m } = setup();
		const rng = createRng(1);
		expect(giveDrop([f, m], "dagger", rng)).not.toBeNull();
		f.status = "dead";
		m.items = Array.from({ length: MAX_ITEMS }, () => ({ itemId: "wood_staff", equipped: false }));
		expect(giveDrop([f, m], "dagger", rng)).toBeNull();
	});
});
