import { describe, expect, it } from "vitest";
import {
	SPELLS, addCharacter, applyLevelUps, castField, createCharacter, createRng, emptyRoster, expForLevel, knownSpells,
	levelNeeded, maxSlots, normalizeRoster, parseRoundInput, resolveRound, setParty, slotsFull, spellProblem, stayAtInn,
	type Character, type Combat, type Roster,
} from "../src";

const alloc = (o: Record<string, number>) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });
const mage = (id = "mage", level = 1): Character => {
	const c = createCharacter({ id, name: id, race: "elf", alignment: "good", class: "mage", allocation: alloc({ int: 5, vit: 5 }) }, 10) as Character;
	c.level = level;
	c.sp = maxSlots("mage", level);
	c.maxHp = c.hp = 30;
	return c;
};
const priest = (id = "priest", level = 1): Character => {
	const c = createCharacter({ id, name: id, race: "human", alignment: "good", class: "priest", allocation: alloc({ pie: 5, vit: 5 }) }, 10) as Character;
	c.level = level;
	c.sp = maxSlots("priest", level);
	c.maxHp = 30;
	c.hp = 30;
	return c;
};
const fighter = (id = "fighter"): Character =>
	createCharacter({ id, name: id, race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 5, vit: 5 }) }, 10) as Character;
const fight = (groups: Combat["groups"], over: Partial<Combat> = {}): Combat => ({ dungeonId: "d", floor: 0, round: 0, surprise: null, seed: 7, groups, ...over });
const slimes = (n: number, hp = 50) => ({ monsterId: "slime", members: Array.from({ length: n }, () => ({ hp, maxHp: hp })) });
const cast = (who: string, spellId: string, extra: Record<string, unknown> = {}) => ({ run: false, actions: { [who]: { type: "spell" as const, spellId, ...extra } } });

describe("spell slots", () => {
	it("follow the class and level tables", () => {
		expect(maxSlots("fighter", 10)).toEqual([0, 0, 0, 0, 0, 0, 0]);
		expect(maxSlots("mage", 1)).toEqual([2, 0, 0, 0, 0, 0, 0]);
		expect(maxSlots("mage", 3)).toEqual([3, 2, 0, 0, 0, 0, 0]);
		expect(maxSlots("priest", 5)).toEqual([4, 3, 2, 0, 0, 0, 0]);
		expect(Math.max(...maxSlots("mage", 20))).toBeLessThanOrEqual(9);
		expect(levelNeeded(3)).toBe(5);
	});
	it("a new caster starts full; fighters start with none", () => {
		expect(mage().sp).toEqual([2, 0, 0, 0, 0, 0, 0]);
		expect(fighter().sp).toEqual([0, 0, 0, 0, 0, 0, 0]);
	});
	it("spells unlock with level and belong to one school", () => {
		expect(knownSpells(mage("a", 1)).map((s) => s.id).sort()).toEqual(["sleep", "spark"]);
		expect(knownSpells(mage("a", 5)).map((s) => s.id)).toContain("inferno");
		expect(knownSpells(mage("a", 20)).every((s) => s.school === "arcane")).toBe(true);
		expect(knownSpells(fighter())).toEqual([]);
		expect(knownSpells(priest("p", 5)).map((s) => s.id)).toContain("revive");
	});
	it("level-ups grant new slots without refilling spent ones", () => {
		const m = mage("m", 1);
		m.sp = [0, 0, 0, 0, 0, 0, 0]; // all spent
		m.exp = expForLevel("mage", 3);
		applyLevelUps(m, createRng(1), []);
		expect(m.level).toBe(3);
		expect(m.sp).toEqual([1, 2, 0, 0, 0, 0, 0]); // 3-2 new level-1 slot, 2 new level-2 slots
	});
});

describe("spellProblem", () => {
	it("rejects unknown, foreign-school, empty and incapacitated casters", () => {
		expect(spellProblem(mage(), undefined)).toMatch(/見つかりません/);
		expect(spellProblem(mage(), SPELLS.heal1)).toMatch(/使えません/);
		expect(spellProblem(mage(), SPELLS.inferno)).toMatch(/使えません/);
		const m = mage();
		m.sp = [0, 0, 0, 0, 0, 0, 0];
		expect(spellProblem(m, SPELLS.spark)).toMatch(/残り回数/);
		const d = mage();
		d.status = "dead";
		expect(spellProblem(d, SPELLS.spark)).toMatch(/動けません/);
		expect(spellProblem(mage(), SPELLS.spark)).toBeNull();
	});
});

describe("round input parsing", () => {
	it("accepts spell commands and rejects malformed ones", () => {
		expect(parseRoundInput({ actions: { a: { type: "spell", spellId: "spark", group: 1 } } })).toEqual({
			run: false, actions: { a: { type: "spell", spellId: "spark", group: 1 } },
		});
		expect(parseRoundInput({ actions: { a: { type: "spell", spellId: "heal1", ally: "b" } } })).toMatchObject({ actions: { a: { ally: "b" } } });
		for (const bad of [{ type: "spell" }, { type: "spell", spellId: 5 }, { type: "spell", spellId: "x", group: 9 }, { type: "spell", spellId: "x", ally: 3 }, { type: "spell", spellId: "x".repeat(40) }])
			expect(typeof parseRoundInput({ actions: { a: bad } })).toBe("string");
	});
});

describe("spells in combat", () => {
	it("damage spells spend a slot and hurt the chosen target", () => {
		const m = mage();
		const r = resolveRound(fight([slimes(3)]), [m], cast("mage", "spark", { group: 0 }));
		expect(r.party[0]!.sp[0]).toBe(1);
		expect(r.events.some((e) => e.text.includes("火花を唱えた"))).toBe(true);
		const hurt = r.combat!.groups[0]!.members.filter((x) => x.hp < 50);
		expect(hurt).toHaveLength(1);
		expect(m.sp[0]).toBe(2); // input untouched
	});
	it("group damage hits every living member", () => {
		const r = resolveRound(fight([slimes(4)]), [mage("m", 3)], cast("m", "fireball", { group: 0 }));
		expect(r.combat!.groups[0]!.members.every((x) => x.hp < 50)).toBe(true);
		expect(r.party[0]!.sp[1]).toBe(1);
	});
	it("can wipe a group and win", () => {
		const r = resolveRound(fight([slimes(3, 1)]), [mage("m", 3)], cast("m", "fireball", { group: 0 }));
		expect(r.outcome).toBe("victory");
	});
	it("sleep makes monsters skip turns and damage wakes them", () => {
		const slept = (seed: number) => resolveRound(fight([slimes(5)], { seed }), [mage("m", 1), fighter("f")], { run: false, actions: { m: { type: "spell", spellId: "sleep", group: 0 }, f: { type: "parry" } } });
		let withSleepers = 0;
		for (let seed = 1; seed <= 40; seed++) {
			const r = slept(seed);
			if (r.combat!.groups[0]!.members.some((x) => (x.asleep ?? 0) > 0)) withSleepers++;
		}
		expect(withSleepers).toBeGreaterThan(30);

		const r = slept(3);
		const sleepers = r.combat!.groups[0]!.members.filter((x) => (x.asleep ?? 0) > 0).length;
		// a round later the sleepers have not attacked (3 rounds of sleep, minus one counted by the wake-timer)
		const next = resolveRound(r.combat!, r.party, { run: false, actions: { f: { type: "parry" } } });
		const attackers = next.events.filter((e) => e.text.startsWith("スライム")).length;
		expect(attackers).toBeLessThanOrEqual(5 - sleepers);
	});
	it("heals the targeted ally and never beyond max hp", () => {
		const p = priest("p", 1);
		const f = fighter("f");
		f.maxHp = 60;
		f.hp = 10;
		const r = resolveRound(fight([slimes(1)]), [p, f], cast("p", "heal1", { ally: "f" }));
		expect(r.events.some((e) => e.text.includes("回復した"))).toBe(true);
		expect(r.party[1]!.hp).toBeLessThanOrEqual(60);
		f.hp = 59;
		const full = resolveRound(fight([slimes(1, 999)], { seed: 11 }), [p, { ...f, hp: 59 }], cast("p", "heal3", { ally: "f" }));
		expect(full.party[1]!.hp).toBeLessThanOrEqual(60);
	});
	it("an invalid target costs nothing", () => {
		const p = priest("p", 1);
		const r = resolveRound(fight([slimes(1)]), [p], cast("p", "heal1", { ally: "ghost" }));
		expect(r.party[0]!.sp[0]).toBe(2);
		expect(r.events.some((e) => e.text.includes("効果がなかった"))).toBe(true);
	});
	it("revive only works on the dead, sometimes", () => {
		const outcomes = new Set<string>();
		for (let seed = 1; seed <= 60; seed++) {
			const p = priest("p", 5);
			const f = fighter("f");
			f.status = "dead";
			f.hp = 0;
			const r = resolveRound(fight([slimes(1)], { seed }), [p, f], cast("p", "revive", { ally: "f" }));
			outcomes.add(r.party[1]!.status);
			if (r.party[1]!.status === "ok") expect(r.party[1]!.hp).toBeGreaterThanOrEqual(1);
		}
		expect(outcomes).toEqual(new Set(["ok", "dead"]));
	});
	it("bless lowers armor class for the rest of the fight and is capped", () => {
		let c = fight([slimes(1)]);
		let party = [priest("p", 9), fighter("f")];
		for (let i = 0; i < 4; i++) {
			const r = resolveRound(c, party, { run: false, actions: { p: { type: "spell", spellId: "bless" } } });
			c = r.combat!;
			party = r.party;
		}
		expect(c.acBonus).toBe(4);
	});
	it("refuses spells the caster does not know or cannot afford", () => {
		const f = fighter("f");
		const r1 = resolveRound(fight([slimes(1)]), [f], cast("f", "spark"));
		expect(r1.events.some((e) => e.text.includes("唱えられなかった"))).toBe(true);
		const m = mage();
		m.sp = [0, 0, 0, 0, 0, 0, 0];
		const r2 = resolveRound(fight([slimes(1)]), [m], cast("mage", "spark", { group: 0 }));
		expect(r2.combat!.groups[0]!.members[0]!.hp).toBe(50);
		const r3 = resolveRound(fight([slimes(1)]), [mage()], cast("mage", "nonsense", { group: 0 }));
		expect(r3.events.some((e) => e.text.includes("唱えられなかった"))).toBe(true);
	});
});

describe("spells outside of battle", () => {
	function party(): Roster {
		const r = emptyRoster();
		addCharacter(r, priest("p", 5));
		addCharacter(r, fighter("f"));
		setParty(r, ["p", "f"]);
		return r;
	}
	it("heals a hurt ally and spends a slot", () => {
		const r = party();
		r.characters[1]!.hp = 1;
		const res = castField(r, "p", "heal2", "f", createRng(1));
		expect(res.ok).toBe(true);
		expect(r.characters[1]!.hp).toBeGreaterThan(1);
		expect(r.characters[0]!.sp[1]).toBe(2);
	});
	it("refuses combat-only spells, healthy targets, strangers and empty casters without spending", () => {
		const r = party();
		expect(castField(r, "p", "smite", "f", createRng(1))).toMatchObject({ ok: false });
		expect(castField(r, "p", "heal1", "f", createRng(1))).toMatchObject({ ok: false, error: expect.stringContaining("元気") });
		expect(castField(r, "p", "heal1", "ghost", createRng(1))).toMatchObject({ ok: false });
		expect(castField(r, "f", "heal1", "f", createRng(1))).toMatchObject({ ok: false });
		expect(castField(r, "p", "nonsense", "f", createRng(1))).toMatchObject({ ok: false });
		expect(r.characters[0]!.sp).toEqual(maxSlots("priest", 5));
		r.characters[1]!.hp = 1;
		r.characters[0]!.sp = [0, 0, 0, 0, 0, 0, 0];
		expect(castField(r, "p", "heal1", "f", createRng(1))).toMatchObject({ ok: false });
	});
	it("revives the dead; may fail but only on the dead", () => {
		const r = party();
		const f = r.characters[1]!;
		expect(castField(r, "p", "revive", "f", () => 0)).toMatchObject({ ok: false }); // alive
		f.status = "dead";
		f.hp = 0;
		expect(castField(r, "p", "revive", "f", () => 0.99)).toMatchObject({ ok: true, message: expect.stringContaining("失敗") });
		expect(f.status).toBe("dead");
		expect(castField(r, "p", "revive", "f", () => 0)).toMatchObject({ ok: true }); // second of two level-3 slots
	});
});

describe("inn restores spell slots", () => {
	it("a caster at full hp but empty slots may rest, a full one may not", () => {
		const r = emptyRoster();
		r.gold = 500;
		const m = mage("m", 3);
		addCharacter(r, m);
		expect(stayAtInn(r, "m", "common")).toMatch(/必要がありません/);
		r.characters[0]!.sp = [0, 0, 0, 0, 0, 0, 0];
		expect(slotsFull(r.characters[0]!)).toBe(false);
		expect(stayAtInn(r, "m", "common")).toBeNull();
		expect(r.characters[0]!.sp).toEqual(maxSlots("mage", 3));
	});
});

describe("roster migration for spells", () => {
	it("gives pre-spell characters their slots", () => {
		const r = emptyRoster();
		const c = mage("m", 3) as Partial<Character>;
		delete c.sp;
		r.characters.push(c as Character);
		const n = normalizeRoster(JSON.parse(JSON.stringify(r)))!;
		expect(n.characters[0]!.sp).toEqual(maxSlots("mage", 3));
	});
});
