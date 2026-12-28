import { describe, expect, it } from "vitest";
import {
	MONSTERS, createCharacter, createRng, encounterTable, generateEncounter, hitChance, parseRoundInput, resolveRound,
	roll, armorClass, expForLevel, applyLevelUps,
	type Character, type Combat, type CombatEvent,
} from "../src";

const alloc = (o: Record<string, number>) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });
function hero(id: string, cls: "fighter" | "mage" = "fighter"): Character {
	const c = createCharacter(
		cls === "fighter"
			? { id, name: id, race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 5, vit: 5 }) }
			: { id, name: id, race: "elf", alignment: "good", class: "mage", allocation: alloc({ int: 5, vit: 5 }) },
		10,
	);
	if (typeof c === "string") throw new Error(c);
	return c;
}
const party = (n = 4) => Array.from({ length: n }, (_, i) => hero(`h${i}`));
const combat = (over: Partial<Combat> = {}): Combat => ({
	dungeonId: "d", floor: 0, round: 0, surprise: null, seed: 1,
	groups: [{ monsterId: "slime", members: [{ hp: 4, maxHp: 4 }, { hp: 4, maxHp: 4 }] }],
	...over,
});
const fightAll = { run: false, actions: {} };

describe("dice and hit chance", () => {
	it("rolls within bounds", () => {
		const rng = createRng(3);
		for (let i = 0; i < 500; i++) {
			const v = roll({ n: 2, d: 6, plus: 1 }, rng);
			expect(v).toBeGreaterThanOrEqual(3);
			expect(v).toBeLessThanOrEqual(13);
		}
		expect(roll({ n: 0, d: 1 }, rng)).toBe(0);
	});
	it("clamps and orders hit chances", () => {
		expect(hitChance(100, 10)).toBe(0.95);
		expect(hitChance(-100, 0)).toBe(0.05);
		expect(hitChance(3, 10)).toBeGreaterThan(hitChance(3, 2)); // worse armor is easier to hit
	});
});

describe("encounters", () => {
	it("are deterministic per seed and respect group limits and the table", () => {
		for (let seed = 0; seed < 100; seed++) {
			const a = generateEncounter("d", 0, createRng(seed));
			expect(a).toEqual(generateEncounter("d", 0, createRng(seed)));
			expect(a.groups.length).toBeGreaterThanOrEqual(1);
			expect(a.groups.length).toBeLessThanOrEqual(3);
			expect(new Set(a.groups.map((g) => g.monsterId)).size).toBe(a.groups.length);
			const allowed = encounterTable(0).map(([id]) => id);
			for (const g of a.groups) {
				const def = MONSTERS[g.monsterId]!;
				expect(allowed).toContain(g.monsterId);
				expect(g.members.length).toBeGreaterThanOrEqual(def.group[0]);
				expect(g.members.length).toBeLessThanOrEqual(def.group[1]);
				for (const m of g.members) expect(m.hp).toBe(m.maxHp);
			}
		}
	});
	it("uses deeper tables for deeper floors (clamped)", () => {
		expect(encounterTable(99)).toBe(encounterTable(3));
		expect(encounterTable(0)).not.toBe(encounterTable(2));
	});
	it("only references defined monsters", () => {
		for (let f = 0; f < 5; f++) for (const [id] of encounterTable(f)) expect(MONSTERS[id]).toBeDefined();
	});
});

describe("round input", () => {
	it("accepts valid input and rejects junk", () => {
		expect(parseRoundInput({ run: true, actions: { a: { type: "parry" }, b: { type: "fight", group: 1 } } })).toEqual({
			run: true, actions: { a: { type: "parry" }, b: { type: "fight", group: 1 } },
		});
		expect(parseRoundInput({})).toEqual({ run: false, actions: {} });
		for (const bad of [null, [], "x", { run: "yes" }, { actions: [] }, { actions: { a: { type: "cast" } } }, { actions: { a: { type: "fight", group: 9 } } }, { actions: { a: { type: "fight", group: 1.5 } } }])
			expect(typeof parseRoundInput(bad)).toBe("string");
	});
});

describe("resolveRound", () => {
	it("does not mutate its inputs and is deterministic", () => {
		const c = combat();
		const p = party();
		const before = JSON.stringify([c, p]);
		const a = resolveRound(c, p, fightAll);
		expect(JSON.stringify([c, p])).toBe(before);
		expect(JSON.stringify(resolveRound(c, p, fightAll))).toBe(JSON.stringify(a));
	});
	it("advances the seed so a reload cannot reroll a round", () => {
		const r = resolveRound(combat(), party(), fightAll);
		expect(r.combat!.seed).not.toBe(1);
		expect(r.combat!.round).toBe(1);
	});
	it("wins when all monsters die, awarding shared exp and gold", () => {
		const c = combat({ groups: [{ monsterId: "slime", members: [{ hp: 1, maxHp: 1 }] }] });
		let r = resolveRound(c, party(), fightAll);
		for (let i = 0; i < 30 && r.outcome === "ongoing"; i++) r = resolveRound(r.combat!, r.party, fightAll);
		expect(r.outcome).toBe("victory");
		expect(r.combat).toBeNull();
		expect(r.rewards!.exp).toBe(3); // 12 exp / 4 winners
		expect(r.party.every((p) => p.exp === 3)).toBe(true);
		expect(r.rewards!.gold).toBeGreaterThanOrEqual(1); // party total, not per head
		expect(r.events.some((e) => e.kind === "victory")).toBe(true);
	});
	it("wipes the party: revive, halve gold, end the fight", () => {
		const weak = party(2).map((p) => ({ ...p, hp: 1 }));
		const c = combat({ groups: [{ monsterId: "ogre", members: Array.from({ length: 3 }, () => ({ hp: 999, maxHp: 999 })) }] });
		let r = resolveRound(c, weak, fightAll);
		for (let i = 0; i < 20 && r.outcome === "ongoing"; i++) r = resolveRound(r.combat!, r.party, fightAll);
		expect(r.outcome).toBe("wipe");
		expect(r.combat).toBeNull();
		for (const p of r.party) {
			expect(p.status).toBe("ok");
			expect(p.hp).toBe(p.maxHp);
		}
	});
	it("marks fallen characters dead and keeps them out of later rounds", () => {
		const p = party(3).map((x, i) => (i === 0 ? { ...x, hp: 1 } : x));
		const c = combat({ groups: [{ monsterId: "ogre", members: Array.from({ length: 2 }, () => ({ hp: 999, maxHp: 999 })) }] });
		let r = resolveRound(c, p, fightAll);
		for (let i = 0; i < 4 && r.outcome === "ongoing" && r.party[0]!.status !== "dead"; i++) r = resolveRound(r.combat!, r.party, fightAll);
		expect(r.party[0]!.status).toBe("dead");
		expect(r.party[0]!.hp).toBe(0);
		const hpBefore = r.party[0]!.hp;
		if (r.combat) {
			const next = resolveRound(r.combat, r.party, fightAll);
			expect(next.party[0]!.hp).toBe(hpBefore);
			expect(next.events.some((e) => e.text.startsWith(`${p[0]!.name}は`) && e.kind === "hit")).toBe(false);
		}
	});
	it("lets the party flee sometimes and report it", () => {
		const outcomes = new Set<string>();
		for (let seed = 1; seed < 60; seed++) outcomes.add(resolveRound(combat({ seed }), party(), { run: true, actions: {} }).outcome);
		expect(outcomes.has("fled")).toBe(true);
		expect(outcomes.has("ongoing")).toBe(true);
	});
	it("denies the party any action in a surprise round", () => {
		const c = combat({ surprise: "party" });
		const r = resolveRound(c, party(), fightAll);
		expect(r.events.some((e) => e.kind === "hit" && !e.text.includes("のダメージ".repeat(2)) && /^h\d/.test(e.text))).toBe(false);
		expect(r.events[0]!.text).toContain("不意を突かれた");
	});
	it("denies monsters any action when ambushed", () => {
		const r = resolveRound(combat({ surprise: "monsters" }), party(), fightAll);
		expect(r.events.some((e) => e.kind === "hurt")).toBe(false);
	});
	it("shields a parrying character", () => {
		let parried = 0;
		let open = 0;
		const target = hero("only");
		const mk = (seed: number) => combat({ seed, groups: [{ monsterId: "goblin", members: Array.from({ length: 4 }, () => ({ hp: 999, maxHp: 999 })) }] });
		for (let seed = 1; seed <= 300; seed++) {
			parried += resolveRound(mk(seed), [{ ...target, maxHp: 9999, hp: 9999 }], { run: false, actions: { only: { type: "parry" } } }).events.filter((e) => e.kind === "hurt").length;
			open += resolveRound(mk(seed), [{ ...target, maxHp: 9999, hp: 9999 }], fightAll).events.filter((e) => e.kind === "hurt").length;
		}
		expect(parried).toBeLessThan(open);
	});
	it("targets the back row only when the front row is down", () => {
		const p = party(4).map((x, i) => (i < 3 ? { ...x, hp: 9999, maxHp: 9999 } : { ...x, hp: 9999, maxHp: 9999 }));
		for (let seed = 1; seed <= 100; seed++) {
			const r = resolveRound(combat({ seed, groups: [{ monsterId: "goblin", members: [{ hp: 999, maxHp: 999 }, { hp: 999, maxHp: 999 }] }] }), p, { run: false, actions: { h0: { type: "parry" }, h1: { type: "parry" }, h2: { type: "parry" }, h3: { type: "parry" } } });
			expect(r.events.some((e) => e.kind === "hurt" && e.text.includes("h3に"))).toBe(false);
		}
	});
	it("retargets to a living group when the chosen one is dead", () => {
		const c = combat({
			groups: [
				{ monsterId: "slime", members: [{ hp: 0, maxHp: 4 }] },
				{ monsterId: "rat", members: [{ hp: 999, maxHp: 999 }] },
			],
		});
		const r = resolveRound(c, party(1), { run: false, actions: { h0: { type: "fight", group: 0 } } });
		expect(r.events.some((e) => e.text.includes("スライム"))).toBe(false);
	});
});

describe("level ups", () => {
	it("levels up through several thresholds and grows max hp", () => {
		const c = hero("a");
		c.exp = expForLevel("fighter", 3);
		const events: CombatEvent[] = [];
		applyLevelUps(c, createRng(5), events);
		expect(c.level).toBe(3);
		expect(c.maxHp).toBeGreaterThan(12);
		expect(events.filter((e) => e.kind === "levelup")).toHaveLength(2);
	});
	it("does not exceed the level cap", () => {
		const c = hero("a");
		c.exp = 1e12;
		applyLevelUps(c, createRng(5), []);
		expect(c.level).toBe(20);
	});
});

/** Balance guard (the proposal's F4): a fresh 4-person party should usually survive the first floor. */
describe("balance simulation", () => {
	function fight(seed: number, floor: number, members: Character[]) {
		const rng = createRng(seed);
		let c: Combat | null = generateEncounter("d", floor, rng);
		let p = members;
		let out = "ongoing";
		while (c) {
			const r = resolveRound(c, p, fightAll);
			c = r.combat;
			p = r.party;
			out = r.outcome;
		}
		return { out, p };
	}
	it("a level-1 party of four wins most floor-1 fights", () => {
		let wins = 0;
		const N = 300;
		for (let s = 0; s < N; s++) {
			const members = [hero("a"), hero("b"), hero("c"), hero("d")];
			const { out } = fight(s + 1, 0, members);
			if (out === "victory" || out === "fled") wins++;
		}
		expect(wins / N).toBeGreaterThan(0.6);
		expect(wins / N).toBeLessThan(1); // not trivial either
	});
	it("a fresh party is badly outmatched on deep floors", () => {
		let wipes = 0;
		const N = 200;
		for (let s = 0; s < N; s++) {
			if (fight(s + 1, 3, [hero("a"), hero("b"), hero("c"), hero("d")]).out === "wipe") wipes++;
		}
		expect(wipes / N).toBeGreaterThan(0.4);
	});
});

describe("equipment in combat", () => {
	it("armor lowers armor class and the chance to be hit", () => {
		const bare = hero("a");
		const armored = { ...hero("a"), items: [...bare.items, { itemId: "plate_armor", equipped: true }, { itemId: "iron_shield", equipped: true }] };
		expect(armorClass(bare)).toBe(10);
		expect(armorClass(armored)).toBe(2);
		const unequipped = { ...bare, items: [...bare.items, { itemId: "plate_armor", equipped: false }] };
		expect(armorClass(unequipped)).toBe(10);
		let hitsBare = 0;
		let hitsArmored = 0;
		const mk = (seed: number) => combat({ seed, groups: [{ monsterId: "orc", members: Array.from({ length: 3 }, () => ({ hp: 999, maxHp: 999 })) }] });
		for (let seed = 1; seed <= 300; seed++) {
			const tank = (c: Character) => ({ ...c, hp: 9999, maxHp: 9999 });
			hitsBare += resolveRound(mk(seed), [tank(bare)], fightAll).events.filter((e) => e.kind === "hurt").length;
			hitsArmored += resolveRound(mk(seed), [tank(armored)], fightAll).events.filter((e) => e.kind === "hurt").length;
		}
		expect(hitsArmored).toBeLessThan(hitsBare * 0.6);
	});
	it("a better weapon deals more damage than bare hands", () => {
		const dmg = (c: Character) => {
			let total = 0;
			for (let seed = 1; seed <= 200; seed++) {
				const r = resolveRound(combat({ seed, groups: [{ monsterId: "ogre", members: [{ hp: 9999, maxHp: 9999 }] }] }), [c], fightAll);
				for (const e of r.events) {
					const m = /(\d+)のダメージ/.exec(e.text);
					if (e.kind === "hit" && m) total += Number(m[1]);
				}
			}
			return total;
		};
		const armed = hero("a");
		const unarmed = { ...armed, items: [] };
		const sword = { ...armed, items: [{ itemId: "long_sword", equipped: true }] };
		expect(dmg(sword)).toBeGreaterThan(dmg(armed));
		expect(dmg(armed)).toBeGreaterThan(dmg(unarmed));
	});
	it("hands out drops to a living member with room", () => {
		let dropped = 0;
		for (let seed = 1; seed <= 400; seed++) {
			const c = combat({ seed, groups: [{ monsterId: "goblin", members: [{ hp: 1, maxHp: 1 }] }] });
			const r = resolveRound(c, party(2), { run: false, actions: {} });
			if (r.outcome === "victory" && r.party.some((p) => p.items.length > 1)) dropped++;
		}
		expect(dropped).toBeGreaterThan(0);
	});
});

describe("treasure drops", () => {
	it("victories leave treasures, counted in the rewards and announced", () => {
		let total = 0;
		for (let seed = 1; seed <= 20; seed++) {
			let c = combat({ seed, groups: [{ monsterId: "slime", members: [{ hp: 1, maxHp: 1 }, { hp: 1, maxHp: 1 }] }] });
			let p = party();
			for (let round = 0; round < 20; round++) {
				const r = resolveRound(c, p, fightAll);
				p = r.party;
				if (r.outcome === "victory") {
					const n = r.rewards!.loot.slime_jelly ?? 0;
					expect(n).toBeLessThanOrEqual(2);
					expect(r.events.some((e) => e.text.startsWith("粘液の小瓶"))).toBe(n > 0);
					total += n;
					break;
				}
				c = r.combat!;
			}
		}
		expect(total).toBeGreaterThan(0);
	});
});
