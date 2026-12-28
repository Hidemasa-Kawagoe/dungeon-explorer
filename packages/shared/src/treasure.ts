/**
 * Treasures: items whose only use is to be sold in town. They go into one bag shared by the party
 * (Roster.loot, id -> count), so they never compete with equipment for a character's item slots.
 * Names and values are original to this project.
 */
import type { Roster } from "./rpg";

export interface TreasureDef {
	id: string;
	name: string;
	/** What the shop pays for one. */
	value: number;
}

export const TREASURES: Readonly<Record<string, TreasureDef>> = Object.fromEntries(
	(
		[
			{ id: "slime_jelly", name: "粘液の小瓶", value: 8 },
			{ id: "old_coin", name: "古びた銅貨", value: 12 },
			{ id: "beast_fang", name: "獣の牙", value: 15 },
			{ id: "bat_wing", name: "コウモリの羽", value: 30 },
			{ id: "silver_ring", name: "銀の指輪", value: 80 },
			{ id: "carved_idol", name: "彫刻の小像", value: 150 },
			{ id: "amber", name: "琥珀の塊", value: 250 },
			{ id: "raw_sapphire", name: "青玉の原石", value: 500 },
			{ id: "gold_goblet", name: "黄金の杯", value: 900 },
			{ id: "royal_crest", name: "古王の冠飾り", value: 2500 },
		] satisfies TreasureDef[]
	).map((t) => [t.id, t]),
);

export const treasureDef = (id: unknown): TreasureDef | undefined =>
	typeof id === "string" && Object.hasOwn(TREASURES, id) ? TREASURES[id] : undefined;

/** Item id -> how many. */
export type Loot = Record<string, number>;

export function addLoot(roster: Roster, loot: Loot) {
	const bag = (roster.loot ??= {});
	for (const [id, n] of Object.entries(loot)) if (treasureDef(id) && n > 0) bag[id] = (bag[id] ?? 0) + n;
}

/** The bag as rows, cheapest first (the order of TREASURES). */
export function lootRows(roster: Roster): { def: TreasureDef; count: number }[] {
	return Object.values(TREASURES)
		.map((def) => ({ def, count: roster.loot?.[def.id] ?? 0 }))
		.filter((r) => r.count > 0);
}

export const lootValue = (roster: Roster) => lootRows(roster).reduce((sum, r) => sum + r.def.value * r.count, 0);

/** Sell `count` of one treasure; without an id, sell the whole bag. */
export function sellLoot(roster: Roster, itemId?: unknown, count?: unknown): string | null {
	if (itemId === undefined) {
		const total = lootValue(roster);
		if (total === 0) return "換金できるアイテムがありません";
		roster.gold += total;
		roster.loot = {};
		return null;
	}
	const def = treasureDef(itemId);
	const have = def ? (roster.loot?.[def.id] ?? 0) : 0;
	if (!def || have === 0) return "そのアイテムは持っていません";
	if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > have) return "個数が不正です";
	roster.gold += def.value * (count as number);
	const left = have - (count as number);
	if (left > 0) roster.loot![def.id] = left;
	else delete roster.loot![def.id];
	return null;
}

/** What a chest may hold, by floor (0 = 1F): [item, weight]. The last table also covers deeper floors. */
const CHEST_TABLES: readonly (readonly [string, number])[][] = [
	[["old_coin", 40], ["silver_ring", 35], ["carved_idol", 18], ["amber", 7]],
	[["silver_ring", 35], ["carved_idol", 30], ["amber", 25], ["raw_sapphire", 10]],
	[["carved_idol", 25], ["amber", 35], ["raw_sapphire", 28], ["gold_goblet", 12]],
	[["amber", 20], ["raw_sapphire", 40], ["gold_goblet", 32], ["royal_crest", 8]],
];

/** The treasure found in a chest: the one set in the floor data, or else a roll on the floor's table. */
export function chestTreasure(floor: number, contents: string | undefined, rng: () => number): TreasureDef {
	const fixed = treasureDef(contents);
	if (fixed) return fixed;
	const table = CHEST_TABLES[Math.max(0, Math.min(floor, CHEST_TABLES.length - 1))]!;
	let pick = rng() * table.reduce((sum, [, w]) => sum + w, 0);
	for (const [id, w] of table) {
		pick -= w;
		if (pick < 0) return TREASURES[id]!;
	}
	return TREASURES[table.at(-1)![0]]!;
}
