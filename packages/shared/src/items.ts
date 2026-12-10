/** Phase 2-C: equipment. Names and numbers are original to this project. */
import type { ClassId } from "./rpg";
import type { Dice } from "./combat";

export type Slot = "weapon" | "armor" | "shield";
export const SLOT_NAMES: Readonly<Record<Slot, string>> = { weapon: "武器", armor: "鎧", shield: "盾" };

export interface ItemDef {
	id: string;
	name: string;
	slot: Slot;
	price: number;
	classes: readonly ClassId[];
	/** Weapons: damage dice, and an attack bonus. */
	dmg?: Dice;
	toHit?: number;
	/** Armor and shields: how much they lower the wearer's armor class. */
	ac?: number;
}

const ALL: readonly ClassId[] = ["fighter", "thief", "priest", "mage"];
const FIGHTING: readonly ClassId[] = ["fighter", "thief", "priest"];

export const ITEMS: Readonly<Record<string, ItemDef>> = Object.fromEntries(
	(
		[
			{ id: "wood_staff", name: "木の杖", slot: "weapon", price: 20, classes: ALL, dmg: { n: 1, d: 4 } },
			{ id: "dagger", name: "ダガー", slot: "weapon", price: 40, classes: ["fighter", "thief", "mage"], dmg: { n: 1, d: 6 } },
			{ id: "mace", name: "メイス", slot: "weapon", price: 60, classes: ["fighter", "priest"], dmg: { n: 1, d: 6 } },
			{ id: "short_sword", name: "ショートソード", slot: "weapon", price: 90, classes: ["fighter", "thief"], dmg: { n: 1, d: 8 } },
			{ id: "war_hammer", name: "ウォーハンマー", slot: "weapon", price: 250, classes: ["fighter", "priest"], dmg: { n: 1, d: 8, plus: 1 } },
			{ id: "long_sword", name: "ロングソード", slot: "weapon", price: 400, classes: ["fighter"], dmg: { n: 1, d: 10 }, toHit: 1 },
			{ id: "cloth_robe", name: "布の服", slot: "armor", price: 30, classes: ALL, ac: 1 },
			{ id: "leather_armor", name: "革の鎧", slot: "armor", price: 80, classes: FIGHTING, ac: 2 },
			{ id: "chain_mail", name: "鎖かたびら", slot: "armor", price: 300, classes: ["fighter", "priest"], ac: 4 },
			{ id: "plate_armor", name: "板金鎧", slot: "armor", price: 900, classes: ["fighter"], ac: 6 },
			{ id: "wood_shield", name: "木の盾", slot: "shield", price: 50, classes: FIGHTING, ac: 1 },
			{ id: "iron_shield", name: "鉄の盾", slot: "shield", price: 200, classes: ["fighter", "priest"], ac: 2 },
		] satisfies ItemDef[]
	).map((i) => [i.id, i]),
);

export const itemDef = (id: string): ItemDef | undefined => (Object.hasOwn(ITEMS, id) ? ITEMS[id] : undefined);

/** What a character wears or wields. `equipped` is per item entry, at most one per slot. */
export interface ItemEntry {
	itemId: string;
	equipped: boolean;
}

export const MAX_ITEMS = 8;
export const sellPrice = (def: ItemDef) => Math.floor(def.price / 2);

/** What a new character starts with: a basic weapon matching the old per-class damage dice. */
export const STARTER_WEAPON: Readonly<Record<ClassId, string>> = {
	fighter: "short_sword", thief: "dagger", priest: "mace", mage: "wood_staff",
};
export const starterKit = (cls: ClassId): ItemEntry[] => [{ itemId: STARTER_WEAPON[cls], equipped: true }];

/** Sum of armor class reductions from everything equipped. */
export function armorBonus(items: readonly ItemEntry[]): number {
	let n = 0;
	for (const e of items) if (e.equipped) n += itemDef(e.itemId)?.ac ?? 0;
	return n;
}

export function equippedWeapon(items: readonly ItemEntry[]): ItemDef | undefined {
	for (const e of items) {
		const d = e.equipped ? itemDef(e.itemId) : undefined;
		if (d?.slot === "weapon") return d;
	}
	return undefined;
}
