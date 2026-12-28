/**
 * Phase 2-B: monsters, random encounters and turn-based combat. Pure functions: randomness is
 * injected, inputs are never mutated (resolveRound works on copies), so the Worker, the tests and a
 * balance simulation all see the same results for the same seed.
 *
 * Names and numbers are original to this project.
 */
import {
	CLASSES, FRONT_ROW_SIZE, MAX_LEVEL, expForLevel, isAlive, vitBonus,
	type Character, type ClassId,
} from "./rpg";
import { createRng } from "./rng";
import { armorBonus, equippedWeapon, itemDef } from "./items";
import { giveDrop } from "./services";
import { treasureDef, type Loot } from "./treasure";
import type { EncounterConfig } from "./events";
import { growSlots, spellDef, spellProblem } from "./spells";

export interface Dice {
	n: number;
	d: number;
	plus?: number;
}
export const roll = (dice: Dice, rng: () => number): number => {
	let sum = dice.plus ?? 0;
	for (let i = 0; i < dice.n; i++) sum += 1 + Math.floor(rng() * dice.d);
	return sum;
};
const between = (lo: number, hi: number, rng: () => number) => lo + Math.floor(rng() * (hi - lo + 1));
/** Plain-data deep copy (the shared lib target has no structuredClone). */
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const clamp = (lo: number, hi: number, v: number) => Math.max(lo, Math.min(hi, v));

export interface MonsterDef {
	id: string;
	name: string;
	glyph: string;
	hp: Dice;
	/** Armor class: lower is harder to hit. */
	ac: number;
	level: number;
	agi: number;
	exp: number;
	gold: Dice;
	/** One entry per attack per turn. */
	attacks: Dice[];
	group: [min: number, max: number];
	/** Rolled once per defeated group. */
	drops?: { itemId: string; chance: number }[];
	/** The treasure each defeated monster may leave: at most one per monster, first hit wins. */
	loot?: { itemId: string; chance: number }[];
}

export const MONSTERS: Readonly<Record<string, MonsterDef>> = Object.fromEntries(
	(
		[
			{ id: "slime", name: "スライム", glyph: "🟢", hp: { n: 1, d: 8 }, ac: 9, level: 1, agi: 4, exp: 12, gold: { n: 1, d: 6 }, attacks: [{ n: 1, d: 3 }], group: [2, 5], loot: [{ itemId: "slime_jelly", chance: 0.3 }] },
			{ id: "rat", name: "大ネズミ", glyph: "🐀", hp: { n: 1, d: 6 }, ac: 8, level: 1, agi: 8, exp: 10, gold: { n: 0, d: 1 }, attacks: [{ n: 1, d: 3 }], group: [2, 6], loot: [{ itemId: "beast_fang", chance: 0.25 }] },
			{ id: "kobold", name: "コボルド", glyph: "🦎", hp: { n: 1, d: 8, plus: 2 }, ac: 7, level: 2, agi: 6, exp: 25, gold: { n: 1, d: 10 }, attacks: [{ n: 1, d: 6 }], group: [1, 4], loot: [{ itemId: "silver_ring", chance: 0.04 }, { itemId: "old_coin", chance: 0.3 }] },
			{ id: "goblin", name: "ゴブリン", glyph: "👺", hp: { n: 2, d: 6 }, ac: 7, level: 2, agi: 7, exp: 35, gold: { n: 2, d: 6 }, attacks: [{ n: 1, d: 6 }], group: [2, 4], drops: [{ itemId: "dagger", chance: 0.15 }, { itemId: "cloth_robe", chance: 0.1 }], loot: [{ itemId: "silver_ring", chance: 0.08 }, { itemId: "old_coin", chance: 0.3 }] },
			{ id: "skeleton", name: "骸骨兵", glyph: "💀", hp: { n: 2, d: 8 }, ac: 6, level: 3, agi: 5, exp: 60, gold: { n: 2, d: 8 }, attacks: [{ n: 1, d: 8 }], group: [1, 4], drops: [{ itemId: "short_sword", chance: 0.12 }, { itemId: "wood_shield", chance: 0.1 }], loot: [{ itemId: "carved_idol", chance: 0.06 }, { itemId: "silver_ring", chance: 0.15 }] },
			{ id: "bat", name: "吸血コウモリ", glyph: "🦇", hp: { n: 2, d: 4 }, ac: 5, level: 3, agi: 12, exp: 70, gold: { n: 0, d: 1 }, attacks: [{ n: 1, d: 4 }, { n: 1, d: 4 }], group: [2, 4], loot: [{ itemId: "bat_wing", chance: 0.35 }] },
			{ id: "orc", name: "オーク", glyph: "👹", hp: { n: 3, d: 8, plus: 2 }, ac: 5, level: 4, agi: 6, exp: 110, gold: { n: 3, d: 8 }, attacks: [{ n: 1, d: 10 }], group: [1, 3], drops: [{ itemId: "war_hammer", chance: 0.1 }, { itemId: "chain_mail", chance: 0.06 }], loot: [{ itemId: "amber", chance: 0.1 }, { itemId: "carved_idol", chance: 0.15 }] },
			{ id: "ogre", name: "オーガ", glyph: "🧌", hp: { n: 5, d: 8, plus: 5 }, ac: 4, level: 6, agi: 5, exp: 300, gold: { n: 5, d: 10 }, attacks: [{ n: 2, d: 6 }], group: [1, 2], drops: [{ itemId: "long_sword", chance: 0.12 }, { itemId: "plate_armor", chance: 0.05 }, { itemId: "iron_shield", chance: 0.1 }], loot: [{ itemId: "gold_goblet", chance: 0.08 }, { itemId: "raw_sapphire", chance: 0.2 }] },
		] satisfies MonsterDef[]
	).map((m) => [m.id, m]),
);

// ---- encounters ---------------------------------------------------------------

/** Chance that a step on a normal floor starts a fight. */
export const ENCOUNTER_RATE = 0.07;
export const MAX_GROUPS = 4;

const TABLES: [id: string, weight: number][][] = [
	[["slime", 40], ["rat", 40], ["kobold", 20]],
	[["kobold", 30], ["goblin", 40], ["rat", 15], ["skeleton", 15]],
	[["goblin", 25], ["skeleton", 30], ["bat", 25], ["orc", 20]],
	[["skeleton", 25], ["bat", 15], ["orc", 40], ["ogre", 20]],
];
/** Default encounter table by floor index (editor-defined tables arrive in phase 2-E). */
export const encounterTable = (floor: number) => TABLES[clamp(0, TABLES.length - 1, floor)]!;

export interface MonsterInst {
	hp: number;
	maxHp: number;
	/** Rounds of sleep left; a sleeper skips its turn and wakes when hurt. */
	asleep?: number;
}
export interface MonsterGroup {
	monsterId: string;
	members: MonsterInst[];
}
export interface Combat {
	dungeonId: string;
	floor: number;
	/** Set for a fixed (boss) fight: the flag recorded when it is won. */
	fixed?: string;
	round: number;
	groups: MonsterGroup[];
	/** Armor class reduction granted to the whole party by blessings, for this fight. */
	acBonus?: number;
	/** Who gets no actions in round 1. */
	surprise: "party" | "monsters" | null;
	/** Seed for the next round; advanced after every round so a reload cannot reroll it. */
	seed: number;
}

const pickWeighted = (table: [string, number][], rng: () => number, exclude: Set<string>): string | null => {
	const opts = table.filter(([id]) => !exclude.has(id));
	const total = opts.reduce((n, [, w]) => n + w, 0);
	if (total === 0) return null;
	let r = rng() * total;
	for (const [id, w] of opts) if ((r -= w) < 0) return id;
	return opts[opts.length - 1]![0];
};

export function rollEncounterStep(rng: () => number, rate = ENCOUNTER_RATE): boolean {
	return rng() < rate;
}

/** Weighted table for a floor: the editor's config when present, else the built-in default. */
export function encounterTableFor(floor: number, cfg?: EncounterConfig | null): [string, number][] {
	return cfg ? cfg.table.map((e) => [e.monsterId, e.weight] as [string, number]) : (encounterTable(floor) as [string, number][]);
}

const makeGroup = (monsterId: string, count: number, rng: () => number): MonsterGroup => ({
	monsterId,
	members: Array.from({ length: count }, () => {
		const hp = Math.max(1, roll(MONSTERS[monsterId]!.hp, rng));
		return { hp, maxHp: hp };
	}),
});

/** A set-piece fight (boss). Nobody is surprised, and winning it is remembered under `flag`. */
export function generateFixedEncounter(
	dungeonId: string, floor: number, flag: string, monsters: { monsterId: string; count: number }[], rng: () => number,
): Combat {
	return {
		dungeonId, floor, fixed: flag, round: 0, surprise: null,
		groups: monsters.map((m) => makeGroup(m.monsterId, m.count, rng)),
		seed: Math.floor(rng() * 2 ** 32),
	};
}

export function generateEncounter(dungeonId: string, floor: number, rng: () => number, table?: [string, number][]): Combat {
	const r = rng();
	const nGroups = r < 0.6 ? 1 : r < 0.9 ? 2 : 3;
	const used = new Set<string>();
	const groups: MonsterGroup[] = [];
	for (let i = 0; i < nGroups; i++) {
		const id = pickWeighted(table ?? (encounterTable(floor) as [string, number][]), rng, used);
		if (!id) break;
		used.add(id);
		const def = MONSTERS[id]!;
		groups.push(makeGroup(id, between(def.group[0], def.group[1], rng), rng));
	}
	const s = rng();
	return {
		dungeonId, floor, round: 0, groups,
		surprise: s < 0.08 ? "party" : s < 0.16 ? "monsters" : null,
		seed: Math.floor(rng() * 2 ** 32),
	};
}

// ---- combat -------------------------------------------------------------------

export type Command =
	| { type: "fight"; group: number }
	| { type: "parry" }
	| { type: "spell"; spellId: string; group?: number; ally?: string };
export interface RoundInput {
	run: boolean;
	/** Character id -> command. Missing living members default to attacking the first group. */
	actions: Record<string, Command>;
}

export function parseRoundInput(raw: unknown): RoundInput | string {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "入力が不正です";
	const b = raw as Record<string, unknown>;
	if (b.run !== undefined && typeof b.run !== "boolean") return "入力が不正です";
	const actions: Record<string, Command> = {};
	if (b.actions !== undefined) {
		if (typeof b.actions !== "object" || b.actions === null || Array.isArray(b.actions)) return "入力が不正です";
		for (const [id, c] of Object.entries(b.actions)) {
			if (typeof c !== "object" || c === null) return "入力が不正です";
			const cmd = c as Record<string, unknown>;
			if (cmd.type === "parry") actions[id] = { type: "parry" };
			else if (cmd.type === "fight" && Number.isInteger(cmd.group) && (cmd.group as number) >= 0 && (cmd.group as number) < MAX_GROUPS)
				actions[id] = { type: "fight", group: cmd.group as number };
			else if (cmd.type === "spell" && typeof cmd.spellId === "string" && cmd.spellId.length <= 32) {
				const group = cmd.group;
				if (group !== undefined && !(Number.isInteger(group) && (group as number) >= 0 && (group as number) < MAX_GROUPS)) return "入力が不正です";
				if (cmd.ally !== undefined && (typeof cmd.ally !== "string" || cmd.ally.length > 64)) return "入力が不正です";
				actions[id] = { type: "spell", spellId: cmd.spellId, ...(group !== undefined ? { group: group as number } : {}), ...(cmd.ally !== undefined ? { ally: cmd.ally as string } : {}) };
			} else return "入力が不正です";
		}
	}
	return { run: b.run === true, actions };
}

export type EventKind = "info" | "hit" | "miss" | "kill" | "hurt" | "down" | "fled" | "victory" | "wipe" | "levelup";
export interface CombatEvent {
	kind: EventKind;
	text: string;
}
export type Outcome = "ongoing" | "victory" | "fled" | "wipe";

export interface RoundResult {
	/** null once the fight is over. */
	combat: Combat | null;
	party: Character[];
	outcome: Outcome;
	events: CombatEvent[];
	/** gold is the party total (added to the shared funds by the caller). */
	rewards?: { exp: number; gold: number; loot: Loot };
}

/** Chance that an attack lands. `ac` is the target's armor class (lower = better armor). */
export const hitChance = (toHit: number, ac: number) => clamp(0.05, 0.95, 0.5 + (toHit + ac - 10) / 20);

const strBonus = (str: number) => (str >= 18 ? 3 : str >= 17 ? 2 : str >= 15 ? 1 : str <= 5 ? -1 : 0);
const CLASS_TO_HIT: Record<ClassId, number> = { fighter: 2, thief: 1, priest: 1, mage: 0 };
/** Bare hands, used when nothing is wielded. */
const FISTS: Dice = { n: 1, d: 2 };
export const attacksPerRound = (c: Character) => (c.class === "fighter" ? Math.min(3, 1 + Math.floor(c.level / 5)) : 1);
export const BASE_AC = 10;

/** What a character hits with: used by the fight itself and by the character sheet. */
export function attackProfile(c: Character) {
	const weapon = equippedWeapon(c.items);
	return {
		weapon,
		dmg: weapon?.dmg ?? FISTS,
		/** added to each damage roll */
		bonus: strBonus(c.stats.str),
		toHit: c.level + CLASS_TO_HIT[c.class] + strBonus(c.stats.str) + (weapon?.toHit ?? 0),
		attacks: attacksPerRound(c),
	};
}
/** A character's armor class: lower is better. */
export const armorClass = (c: Character) => BASE_AC - armorBonus(c.items);
const PARRY_AC = 2;
const MONSTER_TO_HIT_BONUS = 2;

const living = (g: MonsterGroup) => g.members.filter((m) => m.hp > 0);
const monstersLeft = (combat: Combat) => combat.groups.some((g) => living(g).length > 0);
const pick = <T>(xs: T[], rng: () => number): T => xs[Math.floor(rng() * xs.length)]!;

/** Level-ups for a character that just gained experience. */
export function applyLevelUps(c: Character, rng: () => number, events: CombatEvent[]) {
	while (c.level < MAX_LEVEL && c.exp >= expForLevel(c.class, c.level + 1)) {
		c.level++;
		growSlots(c, c.level - 1);
		const gain = Math.max(1, roll({ n: 1, d: CLASSES[c.class].hitDie }, rng) + vitBonus(c.stats.vit));
		c.maxHp += gain;
		if (isAlive(c)) c.hp += gain;
		events.push({ kind: "levelup", text: `${c.name}はレベル${c.level}に上がった! (最大HP +${gain})` });
	}
}

type Actor = { side: "p"; char: Character; agi: number } | { side: "m"; group: number; member: number; agi: number };

export function resolveRound(combatIn: Combat, partyIn: Character[], input: RoundInput): RoundResult {
	const combat = copy(combatIn);
	const party = copy(partyIn);
	const rng = createRng(combat.seed);
	const events: CombatEvent[] = [];
	const say = (kind: EventKind, text: string) => events.push({ kind, text });
	const finish = (outcome: Outcome, extra: Partial<RoundResult> = {}): RoundResult => {
		combat.seed = Math.floor(rng() * 2 ** 32);
		return { combat: outcome === "ongoing" ? combat : null, party, outcome, events, ...extra };
	};

	combat.round++;
	const alive = party.filter(isAlive);
	const firstRound = combat.round === 1;
	const partySkips = firstRound && combat.surprise === "party";
	const monstersSkip = firstRound && combat.surprise === "monsters";
	if (partySkips) say("info", "不意を突かれた!");
	if (monstersSkip) say("info", "敵の不意を突いた!");

	let partyActs = !partySkips;
	if (input.run && partyActs && alive.length > 0) {
		const avgAgi = alive.reduce((n, c) => n + c.stats.agi, 0) / alive.length;
		const foes = combat.groups.flatMap((g) => living(g).map(() => MONSTERS[g.monsterId]!.agi));
		const foeAgi = foes.reduce((n, a) => n + a, 0) / Math.max(1, foes.length);
		if (rng() < clamp(0.15, 0.85, 0.5 + (avgAgi - foeAgi) / 40)) {
			say("fled", "うまく逃げ切った!");
			return finish("fled");
		}
		say("info", "逃げられなかった!");
		partyActs = false;
	}

	const parrying = new Set<string>();
	if (partyActs) for (const c of alive) if (input.actions[c.id]?.type === "parry") parrying.add(c.id);

	const actors: Actor[] = [];
	if (partyActs) for (const c of alive) actors.push({ side: "p", char: c, agi: c.stats.agi + rng() * 10 });
	if (!monstersSkip)
		combat.groups.forEach((g, gi) =>
			g.members.forEach((m, mi) => {
				if (m.hp > 0) actors.push({ side: "m", group: gi, member: mi, agi: MONSTERS[g.monsterId]!.agi + rng() * 10 });
			}),
		);
	actors.sort((a, b) => b.agi - a.agi);

	const targetMember = (gi: number): { gi: number; mi: number } | null => {
		let g = combat.groups[gi];
		if (!g || living(g).length === 0) {
			gi = combat.groups.findIndex((x) => living(x).length > 0);
			g = combat.groups[gi];
		}
		if (!g) return null;
		const idx = g.members.map((m, i) => (m.hp > 0 ? i : -1)).filter((i) => i >= 0);
		return { gi, mi: pick(idx, rng) };
	};

	const hurtMonster = (gi: number, mi: number, dmg: number) => {
		const def = MONSTERS[combat.groups[gi]!.monsterId]!;
		const inst = combat.groups[gi]!.members[mi]!;
		inst.hp -= dmg;
		inst.asleep = 0;
		say("hit", `${def.name}に${dmg}のダメージ`);
		if (inst.hp <= 0) say("kill", `${def.name}を倒した`);
	};

	const castSpell = (c: Character, cmd: Extract<Command, { type: "spell" }>) => {
		const spell = spellDef(cmd.spellId);
		const problem = spellProblem(c, spell);
		if (problem || !spell) {
			say("info", `${c.name}は呪文を唱えられなかった`);
			return;
		}
		const fx = spell.effect;
		let ally: Character | undefined;
		if (fx.kind === "heal" || fx.kind === "revive") {
			ally = party.find((p) => p.id === cmd.ally);
			const valid = ally && (fx.kind === "heal" ? isAlive(ally) : ally.status === "dead");
			if (!valid) {
				say("info", `${c.name}の${spell.name}は効果がなかった`);
				return; // not spent: the target was invalid
			}
		}
		if ((fx.kind === "damage" || fx.kind === "sleep") && !monstersLeft(combat)) return;
		c.sp[spell.level - 1] = (c.sp[spell.level - 1] ?? 0) - 1;
		say("info", `${c.name}は${spell.name}を唱えた!`);
		switch (fx.kind) {
			case "damage": {
				const t = targetMember(cmd.group ?? 0);
				if (!t) return;
				if (fx.target === "one") hurtMonster(t.gi, t.mi, Math.max(1, roll(fx.dice, rng)));
				else
					combat.groups[t.gi]!.members.forEach((m, mi) => {
						if (m.hp > 0) hurtMonster(t.gi, mi, Math.max(1, roll(fx.dice, rng)));
					});
				return;
			}
			case "sleep": {
				const t = targetMember(cmd.group ?? 0);
				if (!t) return;
				const g = combat.groups[t.gi]!;
				const def = MONSTERS[g.monsterId]!;
				const chance = clamp(0.2, 0.9, 0.8 - def.level * 0.08);
				let n = 0;
				for (const m of g.members) if (m.hp > 0 && rng() < chance) { m.asleep = 3; n++; }
				say("info", n > 0 ? `${def.name}${n}体が眠りについた` : `${def.name}には効かなかった`);
				return;
			}
			case "heal": {
				const amount = Math.max(1, roll(fx.dice, rng));
				ally!.hp = Math.min(ally!.maxHp, ally!.hp + amount);
				say("info", `${ally!.name}のHPが${amount}回復した`);
				return;
			}
			case "revive":
				if (rng() < 0.65) {
					ally!.status = "ok";
					ally!.hp = Math.max(1, Math.floor(ally!.maxHp / 4));
					say("info", `${ally!.name}は蘇った!`);
				} else say("info", "蘇生に失敗した");
				return;
			case "bless":
				combat.acBonus = Math.min(4, (combat.acBonus ?? 0) + 2);
				say("info", "パーティは加護に包まれた");
				return;
		}
	};

	for (const a of actors) {
		if (!monstersLeft(combat) || !party.some(isAlive)) break;
		if (a.side === "p") {
			const c = a.char;
			if (!isAlive(c)) continue;
			const cmd = input.actions[c.id] ?? { type: "fight" as const, group: 0 };
			if (cmd.type === "parry") {
				say("info", `${c.name}は身を守っている`);
				continue;
			}
			if (cmd.type === "spell") {
				castSpell(c, cmd);
				continue;
			}
			for (let n = 0; n < attacksPerRound(c); n++) {
				const t = targetMember(cmd.group);
				if (!t) break;
				const def = MONSTERS[combat.groups[t.gi]!.monsterId]!;
				const inst = combat.groups[t.gi]!.members[t.mi]!;
				const { toHit, dmg: dice, bonus } = attackProfile(c);
				if (rng() >= hitChance(toHit, def.ac)) {
					say("miss", `${c.name}の攻撃は${def.name}に外れた`);
					continue;
				}
				const dmg = Math.max(1, roll(dice, rng) + bonus);
				inst.hp -= dmg;
				inst.asleep = 0;
				say("hit", `${c.name}は${def.name}に${dmg}のダメージ`);
				if (inst.hp <= 0) say("kill", `${def.name}を倒した`);
			}
		} else {
			const g = combat.groups[a.group]!;
			const self = g.members[a.member]!;
			if (self.hp <= 0) continue;
			if (self.asleep && self.asleep > 0) {
				self.asleep--;
				continue;
			}
			const def = MONSTERS[g.monsterId]!;
			for (const atk of def.attacks) {
				const front = party.filter((c, i) => i < FRONT_ROW_SIZE && isAlive(c));
				const pool = front.length > 0 ? front : party.filter(isAlive);
				if (pool.length === 0) break;
				const target = pick(pool, rng);
				const ac = armorClass(target) - (parrying.has(target.id) ? PARRY_AC : 0) - (combat.acBonus ?? 0);
				if (rng() >= hitChance(def.level + MONSTER_TO_HIT_BONUS, ac)) {
					say("miss", `${def.name}の攻撃は${target.name}に外れた`);
					continue;
				}
				const dmg = Math.max(1, roll(atk, rng));
				target.hp = Math.max(0, target.hp - dmg);
				say("hurt", `${def.name}は${target.name}に${dmg}のダメージ`);
				if (target.hp <= 0) {
					target.status = "dead";
					say("down", `${target.name}は倒れた`);
				}
			}
		}
	}

	if (!party.some(isAlive)) {
		// Wipe: everyone is carried back to town and revived. (The caller halves the party funds.)
		for (const c of party) {
			c.status = "ok";
			c.hp = c.maxHp;
		}
		say("wipe", "パーティは全滅した… 街へ運び戻された");
		return finish("wipe");
	}

	if (!monstersLeft(combat)) {
		let exp = 0;
		let gold = 0;
		for (const g of combat.groups) {
			const def = MONSTERS[g.monsterId]!;
			exp += def.exp * g.members.length;
			for (let i = 0; i < g.members.length; i++) gold += roll(def.gold, rng);
		}
		const winners = party.filter(isAlive);
		const shareExp = Math.max(1, Math.floor(exp / winners.length));
		say("victory", `敵をすべて倒した! 経験値 ${shareExp} と ${gold}G を得た`);
		for (const c of winners) {
			c.exp += shareExp;
			applyLevelUps(c, rng, events);
		}
		for (const g of combat.groups) {
			for (const d of MONSTERS[g.monsterId]!.drops ?? []) {
				if (rng() >= d.chance) continue;
				const who = giveDrop(party, d.itemId, rng);
				const name = itemDef(d.itemId)?.name ?? d.itemId;
				say("info", who ? `${who.name}は${name}を手に入れた` : `${name}を見つけたが、持ちきれなかった`);
				break; // at most one drop per group
			}
		}
		const loot: Loot = {};
		for (const g of combat.groups) {
			const table = MONSTERS[g.monsterId]!.loot ?? [];
			for (let i = 0; i < g.members.length; i++) {
				const hit = table.find((t) => rng() < t.chance);
				if (hit) loot[hit.itemId] = (loot[hit.itemId] ?? 0) + 1;
			}
		}
		for (const [id, n] of Object.entries(loot)) say("info", `${treasureDef(id)!.name}×${n} を手に入れた(換金用)`);
		return finish("victory", { rewards: { exp: shareExp, gold, loot } });
	}

	return finish("ongoing");
}
