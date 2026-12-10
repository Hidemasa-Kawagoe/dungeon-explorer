/**
 * Phase 2-D: spells. Wizardry-style: casting spends one of a limited number of slots per spell
 * level, and slots come back at the inn. Names and numbers are original to this project.
 */
import type { Dice } from "./combat";
import type { Character, ClassId } from "./rpg";

export type School = "arcane" | "divine";
export const MAX_SPELL_LEVEL = 7;
export const SCHOOL_OF: Readonly<Partial<Record<ClassId, School>>> = { mage: "arcane", priest: "divine" };

export type SpellEffect =
	| { kind: "damage"; target: "one" | "group"; dice: Dice }
	| { kind: "sleep" }
	| { kind: "heal"; dice: Dice }
	| { kind: "revive" }
	| { kind: "bless" };

export interface SpellDef {
	id: string;
	name: string;
	school: School;
	level: number;
	effect: SpellEffect;
	/** Can also be cast outside of battle (heals and revival). */
	field?: boolean;
}

export const SPELLS: Readonly<Record<string, SpellDef>> = Object.fromEntries(
	(
		[
			{ id: "spark", name: "火花", school: "arcane", level: 1, effect: { kind: "damage", target: "one", dice: { n: 2, d: 4 } } },
			{ id: "sleep", name: "眠りの霧", school: "arcane", level: 1, effect: { kind: "sleep" } },
			{ id: "fireball", name: "火球", school: "arcane", level: 2, effect: { kind: "damage", target: "group", dice: { n: 2, d: 6 } } },
			{ id: "inferno", name: "爆炎", school: "arcane", level: 3, effect: { kind: "damage", target: "group", dice: { n: 4, d: 6 } } },
			{ id: "heal1", name: "小回復", school: "divine", level: 1, effect: { kind: "heal", dice: { n: 1, d: 8 } }, field: true },
			{ id: "bless", name: "加護", school: "divine", level: 1, effect: { kind: "bless" } },
			{ id: "smite", name: "聖なる光", school: "divine", level: 2, effect: { kind: "damage", target: "one", dice: { n: 3, d: 6 } } },
			{ id: "heal2", name: "回復", school: "divine", level: 2, effect: { kind: "heal", dice: { n: 2, d: 8 } }, field: true },
			{ id: "heal3", name: "大回復", school: "divine", level: 3, effect: { kind: "heal", dice: { n: 4, d: 8 } }, field: true },
			{ id: "revive", name: "蘇生", school: "divine", level: 3, effect: { kind: "revive" }, field: true },
		] satisfies SpellDef[]
	).map((s) => [s.id, s]),
);

export const spellDef = (id: unknown): SpellDef | undefined =>
	typeof id === "string" && Object.hasOwn(SPELLS, id) ? SPELLS[id] : undefined;

/** Character level at which slots (and the spells of that level) become available. */
export const levelNeeded = (spellLevel: number) => 2 * spellLevel - 1;

/** Slots per spell level for a class and character level; empty for non-casters. */
export function maxSlots(cls: ClassId, level: number): number[] {
	const out = new Array<number>(MAX_SPELL_LEVEL).fill(0);
	if (!SCHOOL_OF[cls]) return out;
	for (let n = 1; n <= MAX_SPELL_LEVEL; n++) {
		const start = levelNeeded(n);
		if (level >= start) out[n - 1] = Math.min(9, 2 + Math.floor((level - start) / 2));
	}
	return out;
}

/** Spells a character can cast right now (by school and level), ignoring remaining slots. */
export function knownSpells(c: Pick<Character, "class" | "level">): SpellDef[] {
	const school = SCHOOL_OF[c.class];
	if (!school) return [];
	return Object.values(SPELLS).filter((s) => s.school === school && c.level >= levelNeeded(s.level));
}

export const slotsLeft = (c: Pick<Character, "sp">, spellLevel: number) => c.sp[spellLevel - 1] ?? 0;
export const slotsFull = (c: Pick<Character, "class" | "level" | "sp">) =>
	maxSlots(c.class, c.level).every((m, i) => (c.sp[i] ?? 0) >= m);

/** Give any new slots earned by a level-up (current slots rise by the same amount as the maximum). */
export function growSlots(c: Character, oldLevel: number): void {
	const before = maxSlots(c.class, oldLevel);
	const after = maxSlots(c.class, c.level);
	c.sp = after.map((m, i) => Math.min(m, (c.sp[i] ?? 0) + (m - before[i]!)));
}

export function spellProblem(c: Character, spell: SpellDef | undefined): string | null {
	if (!spell) return "呪文が見つかりません";
	if (!knownSpells(c).some((s) => s.id === spell.id)) return `${c.name}は${spell.name}を使えません`;
	if (c.status !== "ok" || c.hp <= 0) return `${c.name}は動けません`;
	if (slotsLeft(c, spell.level) <= 0) return `${spell.name}の残り回数がありません`;
	return null;
}
