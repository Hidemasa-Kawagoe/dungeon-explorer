/**
 * Phase 2-A: characters, party and the roster rules. Pure functions only, so the same code runs in
 * the Worker (authoritative), the browser (previews) and the tests.
 *
 * Names and numbers here are original to this project (see docs/wizardry-proposal.md).
 */
import { starterKit, type ItemEntry } from "./items";
import { maxSlots } from "./spells";

export type Alignment = "good" | "neutral" | "evil";
export type RaceId = "human" | "elf" | "dwarf" | "halfling";
export type ClassId = "fighter" | "thief" | "priest" | "mage";

export const STAT_KEYS = ["str", "int", "pie", "vit", "agi", "luck"] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type Stats = Record<StatKey, number>;

export const MAX_STAT = 18;
export const MAX_ROSTER = 20;
export const MAX_PARTY = 6;
export const FRONT_ROW_SIZE = 3;
export const NAME_MAX = 12;
export const START_GOLD = 200;

export interface RaceDef {
	id: RaceId;
	name: string;
	base: Stats;
}
export interface ClassDef {
	id: ClassId;
	name: string;
	/** Minimum stats needed to become this class. */
	require: Partial<Stats>;
	/** Alignments this class accepts. */
	alignments: readonly Alignment[];
	hitDie: number;
	/** Experience needed for level 2; later levels double the gap. */
	expBase: number;
}

export const RACES: Readonly<Record<RaceId, RaceDef>> = {
	human: { id: "human", name: "人間", base: { str: 8, int: 8, pie: 8, vit: 8, agi: 8, luck: 8 } },
	elf: { id: "elf", name: "エルフ", base: { str: 7, int: 10, pie: 8, vit: 6, agi: 9, luck: 7 } },
	dwarf: { id: "dwarf", name: "ドワーフ", base: { str: 10, int: 6, pie: 8, vit: 10, agi: 5, luck: 7 } },
	halfling: { id: "halfling", name: "小人", base: { str: 5, int: 7, pie: 7, vit: 6, agi: 10, luck: 12 } },
};

export const CLASSES: Readonly<Record<ClassId, ClassDef>> = {
	fighter: { id: "fighter", name: "戦士", require: { str: 11 }, alignments: ["good", "neutral", "evil"], hitDie: 10, expBase: 1000 },
	thief: { id: "thief", name: "盗賊", require: { agi: 11 }, alignments: ["neutral", "evil"], hitDie: 6, expBase: 900 },
	priest: { id: "priest", name: "僧侶", require: { pie: 11 }, alignments: ["good", "evil"], hitDie: 8, expBase: 950 },
	mage: { id: "mage", name: "魔術師", require: { int: 11 }, alignments: ["good", "neutral", "evil"], hitDie: 4, expBase: 1100 },
};

export const ALIGNMENT_NAMES: Readonly<Record<Alignment, string>> = { good: "善", neutral: "中立", evil: "悪" };
export const STAT_NAMES: Readonly<Record<StatKey, string>> = {
	str: "力", int: "知恵", pie: "信仰", vit: "体力", agi: "敏捷", luck: "運",
};

export const isRaceId = (v: unknown): v is RaceId => typeof v === "string" && Object.hasOwn(RACES, v);
export const isClassId = (v: unknown): v is ClassId => typeof v === "string" && Object.hasOwn(CLASSES, v);
export const isAlignment = (v: unknown): v is Alignment => v === "good" || v === "neutral" || v === "evil";

export type CharacterStatus = "ok" | "dead" | "ashes";

export interface Character {
	id: string;
	name: string;
	race: RaceId;
	class: ClassId;
	alignment: Alignment;
	level: number;
	exp: number;
	stats: Stats;
	hp: number;
	maxHp: number;
	items: ItemEntry[];
	/** Remaining spell slots per spell level (1..7). All zeros for non-casters. */
	sp: number[];
	status: CharacterStatus;
}

/** Everything the player owns outside a dungeon run. */
export interface Roster {
	version: 2;
	/** Party funds, shared by everyone. */
	gold: number;
	characters: Character[];
	/** Character ids in formation order: the first FRONT_ROW_SIZE are the front row. */
	party: string[];
	/** One of PARTY_NAMES; absent until chosen. */
	partyName?: string;
	/** Treasures waiting to be sold (item id -> count), shared by the party. */
	loot?: Record<string, number>;
	/** Running totals of the town loans; absent until the first one. */
	loan?: { borrowed: number; repaid: number; count: number };
}

export const emptyRoster = (): Roster => ({ version: 2, gold: START_GOLD, characters: [], party: [] });

// ---- derived values ---------------------------------------------------------

/** Constitution bonus applied to hit points. */
export function vitBonus(vit: number): number {
	if (vit >= 17) return 2;
	if (vit >= 15) return 1;
	if (vit <= 5) return -1;
	return 0;
}

export function startingHp(cls: ClassId, vit: number): number {
	return Math.max(1, CLASSES[cls].hitDie + vitBonus(vit));
}

/** Total experience needed to reach `level` (level 1 needs 0). */
export function expForLevel(cls: ClassId, level: number): number {
	if (level <= 1) return 0;
	return CLASSES[cls].expBase * (2 ** (level - 1) - 1);
}

/** Classes this stat block and alignment qualify for. */
export function eligibleClasses(stats: Stats, alignment: Alignment): ClassId[] {
	return (Object.keys(CLASSES) as ClassId[]).filter((id) => classProblem(id, stats, alignment) === null);
}

function classProblem(cls: ClassId, stats: Stats, alignment: Alignment): string | null {
	const def = CLASSES[cls];
	if (!def.alignments.includes(alignment)) return `${def.name}は${ALIGNMENT_NAMES[alignment]}の属性にはなれません`;
	for (const k of STAT_KEYS) {
		const need = def.require[k];
		if (need !== undefined && stats[k] < need) return `${def.name}には${STAT_NAMES[k]} ${need} 以上が必要です`;
	}
	return null;
}

// ---- character creation -------------------------------------------------------

/** Bonus points to distribute: usually 5-10, occasionally 15-20. `rng` is a 0..1 source. */
export function rollBonus(rng: () => number): number {
	const base = 5 + Math.floor(rng() * 6);
	return rng() < 0.1 ? base + 10 : base;
}

export function validateName(raw: unknown): string | null {
	if (typeof raw !== "string") return "名前が不正です";
	const name = raw.trim();
	if (name.length === 0) return "名前を入力してください";
	if ([...name].length > NAME_MAX) return `名前は ${NAME_MAX} 文字までです`;
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f<>]/.test(name)) return "名前に使えない文字が含まれています";
	return null;
}

export const normalizeName = (raw: string) => raw.trim();

export interface CreateInput {
	id: string;
	name: unknown;
	race: unknown;
	alignment: unknown;
	class: unknown;
	/** Points added to each stat on top of the race base; must sum to the rolled bonus. */
	allocation: unknown;
}

/** Final stats for a race plus an allocation, or an error message. */
export function applyAllocation(race: RaceId, allocation: unknown, bonus: number): Stats | string {
	if (typeof allocation !== "object" || allocation === null) return "能力値の割り振りが不正です";
	const a = allocation as Record<string, unknown>;
	const stats = { ...RACES[race].base };
	let spent = 0;
	for (const k of STAT_KEYS) {
		const v = a[k];
		if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return "能力値の割り振りが不正です";
		stats[k] += v;
		spent += v;
		if (stats[k] > MAX_STAT) return `${STAT_NAMES[k]}は ${MAX_STAT} を超えられません`;
	}
	if (spent !== bonus) return `ボーナスポイントをちょうど ${bonus} 使い切ってください`;
	return stats;
}

/** Create a level-1 character. `bonus` is the server-held roll, never client-supplied. */
export function createCharacter(input: CreateInput, bonus: number): Character | string {
	const nameErr = validateName(input.name);
	if (nameErr) return nameErr;
	if (!isRaceId(input.race)) return "種族が不正です";
	if (!isAlignment(input.alignment)) return "属性が不正です";
	if (!isClassId(input.class)) return "職業が不正です";
	const stats = applyAllocation(input.race, input.allocation, bonus);
	if (typeof stats === "string") return stats;
	const problem = classProblem(input.class, stats, input.alignment);
	if (problem) return problem;
	const hp = startingHp(input.class, stats.vit);
	return {
		id: input.id,
		name: normalizeName(input.name as string),
		race: input.race,
		class: input.class,
		alignment: input.alignment,
		level: 1,
		exp: 0,
		stats,
		hp,
		maxHp: hp,
		items: starterKit(input.class),
		sp: maxSlots(input.class, 1),
		status: "ok",
	};
}

// ---- roster / party rules -------------------------------------------------------

export function addCharacter(roster: Roster, c: Character): string | null {
	if (roster.characters.length >= MAX_ROSTER) return `登録できるのは ${MAX_ROSTER} 人までです`;
	if (roster.characters.some((x) => x.name === c.name)) return "同じ名前のキャラクターがいます";
	roster.characters.push(c);
	return null;
}

export function deleteCharacter(roster: Roster, id: string): string | null {
	if (!roster.characters.some((c) => c.id === id)) return "キャラクターが見つかりません";
	if (roster.party.includes(id)) return "パーティに入っているキャラクターは削除できません";
	roster.characters = roster.characters.filter((c) => c.id !== id);
	return null;
}

export function renameCharacter(roster: Roster, id: string, rawName: unknown): string | null {
	const err = validateName(rawName);
	if (err) return err;
	const name = normalizeName(rawName as string);
	const c = roster.characters.find((x) => x.id === id);
	if (!c) return "キャラクターが見つかりません";
	if (roster.characters.some((x) => x.id !== id && x.name === name)) return "同じ名前のキャラクターがいます";
	c.name = name;
	return null;
}

/** Replace the party with `ids` (in formation order) after validating it against the roster. */
export function setParty(roster: Roster, ids: unknown): string | null {
	if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string")) return "パーティの指定が不正です";
	if (ids.length > MAX_PARTY) return `パーティは ${MAX_PARTY} 人までです`;
	if (new Set(ids).size !== ids.length) return "同じキャラクターを重複して入れられません";
	for (const id of ids) {
		const c = roster.characters.find((x) => x.id === id);
		if (!c) return "ロスターにいないキャラクターが含まれています";
		if (c.status !== "ok") return `${c.name}は参加できません`;
	}
	roster.party = [...ids];
	return null;
}

export const canEnterDungeon = (roster: Roster) => roster.party.length >= 1;

export function formation(roster: Roster): { front: Character[]; back: Character[] } {
	const members = roster.party
		.map((id) => roster.characters.find((c) => c.id === id))
		.filter((c): c is Character => c !== undefined);
	return { front: members.slice(0, FRONT_ROW_SIZE), back: members.slice(FRONT_ROW_SIZE) };
}

/**
 * Read a stored roster, upgrading older shapes: version 1 had per-character gold and no items.
 * Returns null for anything that is not a roster at all.
 */
export function normalizeRoster(v: unknown): Roster | null {
	if (typeof v !== "object" || v === null) return null;
	const r = v as Record<string, unknown>;
	if (!Array.isArray(r.characters) || !Array.isArray(r.party)) return null;
	if (r.version === 2) {
		// Characters saved before spells existed have no slots yet.
		for (const c of r.characters as Character[]) if (!Array.isArray(c.sp)) c.sp = maxSlots(c.class, c.level);
		return v as Roster;
	}
	if (r.version !== 1) return null;
	let gold = 0;
	const characters = (r.characters as Record<string, unknown>[]).map((c) => {
		if (typeof c.gold === "number") gold += c.gold;
		const { gold: _old, ...rest } = c;
		const cls = rest.class as ClassId;
		return {
			...rest,
			items: Array.isArray(rest.items) ? rest.items : isClassId(cls) ? starterKit(cls) : [],
			sp: isClassId(cls) ? maxSlots(cls, Number(rest.level) || 1) : [],
		} as unknown as Character;
	});
	return { version: 2, gold, characters, party: r.party as string[] };
}

export const MAX_LEVEL = 20;
export const isAlive = (c: Character) => c.status === "ok" && c.hp > 0;

