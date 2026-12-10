import { describe, expect, it } from "vitest";
import {
	addCharacter, applyAllocation, canEnterDungeon, createCharacter, createRng, deleteCharacter, eligibleClasses,
	emptyRoster, expForLevel, formation, renameCharacter, rollBonus, setParty, startingHp, validateName,
	MAX_PARTY, MAX_ROSTER, normalizeRoster, type Character, type CreateInput,
} from "../src";

const alloc = (o: Partial<Record<string, number>> = {}) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });
const input = (o: Partial<CreateInput> = {}): CreateInput => ({
	id: "c1", name: "アリス", race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 5 }), ...o,
});
const make = (id: string, name = id): Character => {
	const c = createCharacter(input({ id, name }), 5);
	if (typeof c === "string") throw new Error(c);
	return c;
};

describe("bonus rolls", () => {
	it("stays within 5-10 or 15-20 and is deterministic for a seed", () => {
		for (let seed = 0; seed < 200; seed++) {
			const b = rollBonus(createRng(seed));
			expect((b >= 5 && b <= 10) || (b >= 15 && b <= 20)).toBe(true);
			expect(rollBonus(createRng(seed))).toBe(b);
		}
	});
});

describe("allocation", () => {
	it("requires spending exactly the bonus", () => {
		expect(applyAllocation("human", alloc({ str: 4 }), 5)).toMatch(/ちょうど 5/);
		expect(applyAllocation("human", alloc({ str: 6 }), 5)).toMatch(/ちょうど 5/);
		expect(applyAllocation("human", alloc({ str: 5 }), 5)).toMatchObject({ str: 13 });
	});
	it("rejects negatives, fractions, caps and junk", () => {
		expect(typeof applyAllocation("human", alloc({ str: -1, int: 6 }), 5)).toBe("string");
		expect(typeof applyAllocation("human", alloc({ str: 2.5, int: 2.5 }), 5)).toBe("string");
		expect(typeof applyAllocation("human", alloc({ str: 11 }), 11)).toBe("string"); // 8 + 11 > 18
		expect(typeof applyAllocation("human", null, 5)).toBe("string");
		expect(typeof applyAllocation("human", { ...alloc({ str: 5 }), str2: 1 } as any, 5)).toBe("object");
		expect(typeof applyAllocation("human", { str: "5" } as any, 5)).toBe("string");
	});
});

describe("character creation", () => {
	it("makes a level-1 character with derived hp and gold", () => {
		const c = createCharacter(input(), 5) as Character;
		expect(c).toMatchObject({ level: 1, exp: 0, hp: 10, maxHp: 10, status: "ok", name: "アリス" });
		expect(c.items).toEqual([{ itemId: "short_sword", equipped: true }]);
		expect(c.stats.str).toBe(13);
	});
	it("applies the vitality bonus to hit points", () => {
		expect(startingHp("fighter", 17)).toBe(12);
		expect(startingHp("mage", 5)).toBe(3);
	});
	it("enforces class stat requirements and alignment", () => {
		expect(createCharacter(input({ class: "mage" }), 5)).toMatch(/知恵 11/);
		expect(createCharacter(input({ class: "thief", allocation: alloc({ agi: 5 }) }), 5)).toMatch(/善/);
		expect(createCharacter(input({ class: "priest", alignment: "neutral", allocation: alloc({ pie: 5 }) }), 5)).toMatch(/中立/);
		expect(typeof createCharacter(input({ class: "thief", alignment: "evil", allocation: alloc({ agi: 5 }) }), 5)).toBe("object");
	});
	it("lists eligible classes", () => {
		const stats = applyAllocation("elf", alloc({ int: 3, agi: 2 }), 5) as any;
		expect(eligibleClasses(stats, "neutral").sort()).toEqual(["mage", "thief"]);
	});
	it("rejects unknown race/class/alignment values (including prototype keys)", () => {
		expect(createCharacter(input({ race: "constructor" }), 5)).toMatch(/種族/);
		expect(createCharacter(input({ class: "__proto__" }), 5)).toMatch(/職業/);
		expect(createCharacter(input({ alignment: "lawful" }), 5)).toMatch(/属性/);
	});
});

describe("names", () => {
	it("validates length and characters", () => {
		expect(validateName("  ")).not.toBeNull();
		expect(validateName("あ".repeat(12))).toBeNull();
		expect(validateName("あ".repeat(13))).not.toBeNull();
		expect(validateName("a<b")).not.toBeNull();
		expect(validateName("a\nb")).not.toBeNull();
		expect(validateName(5)).not.toBeNull();
	});
	it("trims names on creation", () => {
		expect((createCharacter(input({ name: "  ボブ " }), 5) as Character).name).toBe("ボブ");
	});
});

describe("roster and party", () => {
	it("limits the roster size and rejects duplicate names", () => {
		const r = emptyRoster();
		expect(addCharacter(r, make("a", "x"))).toBeNull();
		expect(addCharacter(r, make("b", "x"))).toMatch(/同じ名前/);
		for (let i = 0; i < MAX_ROSTER - 1; i++) expect(addCharacter(r, make(`n${i}`))).toBeNull();
		expect(addCharacter(r, make("over"))).toMatch(/20/);
	});
	it("validates party membership, size and order", () => {
		const r = emptyRoster();
		for (const id of ["a", "b", "c", "d", "e", "f", "g"]) addCharacter(r, make(id));
		expect(setParty(r, ["a", "a"])).toMatch(/重複/);
		expect(setParty(r, ["zzz"])).toMatch(/ロスター/);
		expect(setParty(r, ["a", "b", "c", "d", "e", "f", "g"])).toMatch(String(MAX_PARTY));
		expect(setParty(r, "a")).not.toBeNull();
		expect(setParty(r, [1, 2])).not.toBeNull();
		expect(canEnterDungeon(r)).toBe(false);
		expect(setParty(r, ["d", "a", "b", "c"])).toBeNull();
		expect(canEnterDungeon(r)).toBe(true);
		const f = formation(r);
		expect(f.front.map((c) => c.id)).toEqual(["d", "a", "b"]);
		expect(f.back.map((c) => c.id)).toEqual(["c"]);
	});
	it("does not mutate the party on a rejected change", () => {
		const r = emptyRoster();
		addCharacter(r, make("a"));
		setParty(r, ["a"]);
		expect(setParty(r, ["a", "ghost"])).not.toBeNull();
		expect(r.party).toEqual(["a"]);
	});
	it("refuses to delete party members; deletes others", () => {
		const r = emptyRoster();
		addCharacter(r, make("a"));
		addCharacter(r, make("b"));
		setParty(r, ["a"]);
		expect(deleteCharacter(r, "a")).toMatch(/パーティ/);
		expect(deleteCharacter(r, "b")).toBeNull();
		expect(deleteCharacter(r, "b")).toMatch(/見つかりません/);
		expect(r.characters.map((c) => c.id)).toEqual(["a"]);
	});
	it("renames with the same validation and uniqueness", () => {
		const r = emptyRoster();
		addCharacter(r, make("a", "x"));
		addCharacter(r, make("b", "y"));
		expect(renameCharacter(r, "a", "y")).toMatch(/同じ名前/);
		expect(renameCharacter(r, "a", "x")).toBeNull(); // own name is fine
		expect(renameCharacter(r, "a", " z ")).toBeNull();
		expect(r.characters[0]!.name).toBe("z");
		expect(renameCharacter(r, "nope", "q")).toMatch(/見つかりません/);
	});
});

describe("experience table", () => {
	it("doubles the gap each level", () => {
		expect(expForLevel("fighter", 1)).toBe(0);
		expect(expForLevel("fighter", 2)).toBe(1000);
		expect(expForLevel("fighter", 3)).toBe(3000);
		expect(expForLevel("fighter", 4)).toBe(7000);
	});
});

describe("roster migration", () => {
	it("upgrades a version-1 roster: pooled gold, starter items, no per-character gold", () => {
		const old = {
			version: 1, party: ["a"],
			characters: [
				{ ...make("a"), gold: 100, items: undefined },
				{ ...make("b"), gold: 40, items: undefined },
			],
		};
		const r = normalizeRoster(JSON.parse(JSON.stringify(old)))!;
		expect(r.version).toBe(2);
		expect(r.gold).toBe(140);
		expect(r.characters.every((c) => !("gold" in c))).toBe(true);
		expect(r.characters[0]!.items).toEqual([{ itemId: "short_sword", equipped: true }]);
		expect(r.party).toEqual(["a"]);
	});
	it("passes version 2 through and rejects junk", () => {
		const r = emptyRoster();
		expect(normalizeRoster(r)).toBe(r);
		expect(normalizeRoster(null)).toBeNull();
		expect(normalizeRoster({ version: 9, characters: [], party: [] })).toBeNull();
		expect(normalizeRoster({ version: 2 })).toBeNull();
	});
});
