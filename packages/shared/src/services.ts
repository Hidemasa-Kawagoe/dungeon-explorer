/**
 * Phase 2-C: town services (inn, temple, shop) and equipment. Pure functions over a Roster; each
 * returns an error message (string) or null, and only mutates the roster on success.
 */
import {
	MAX_ITEMS, itemDef, sellPrice, type ItemEntry,
} from "./items";
import { isAlive, type Character, type Roster } from "./rpg";
import { maxSlots, slotsFull, spellDef, spellProblem } from "./spells";

const find = (roster: Roster, id: unknown): Character | undefined =>
	typeof id === "string" ? roster.characters.find((c) => c.id === id) : undefined;

// ---- inn ----------------------------------------------------------------------

export type Room = "common" | "private";
export const ROOMS: Readonly<Record<Room, { name: string; perLevel: number; heal: number }>> = {
	common: { name: "相部屋", perLevel: 5, heal: 0.5 },
	private: { name: "個室", perLevel: 15, heal: 1 },
};
export const isRoom = (v: unknown): v is Room => v === "common" || v === "private";
export const innCost = (c: Character, room: Room) => ROOMS[room].perLevel * c.level;

export function stayAtInn(roster: Roster, charId: unknown, room: unknown): string | null {
	const c = find(roster, charId);
	if (!c) return "キャラクターが見つかりません";
	if (!isRoom(room)) return "部屋が不正です";
	if (c.status !== "ok") return `${c.name}は宿屋では休めません(寺院へ)`;
	if (c.hp >= c.maxHp && slotsFull(c)) return `${c.name}は休む必要がありません`;
	const cost = innCost(c, room);
	if (roster.gold < cost) return `お金が足りません(${cost}G 必要)`;
	roster.gold -= cost;
	c.hp = Math.min(c.maxHp, c.hp + Math.ceil(c.maxHp * ROOMS[room].heal));
	c.sp = maxSlots(c.class, c.level); // a night's sleep restores every spell slot
	return null;
}

// ---- spells outside of battle -------------------------------------------------

export type CastResult = { ok: true; message: string } | { ok: false; error: string };

/** Cast a heal or revive spell from the party menu. Dice are rolled by `rng`. */
export function castField(roster: Roster, casterId: unknown, spellId: unknown, targetId: unknown, rng: () => number): CastResult {
	const caster = find(roster, casterId);
	if (!caster) return { ok: false, error: "キャラクターが見つかりません" };
	const spell = spellDef(spellId);
	if (spell && !spell.field) return { ok: false, error: `${spell.name}は戦闘中にしか使えません` };
	const problem = spellProblem(caster, spell);
	if (problem || !spell) return { ok: false, error: problem ?? "呪文が見つかりません" };
	const target = find(roster, targetId);
	if (!target || !roster.party.includes(target.id)) return { ok: false, error: "対象が不正です" };
	const fx = spell.effect;
	if (fx.kind === "heal") {
		if (!isAlive(target)) return { ok: false, error: `${target.name}は動けません` };
		if (target.hp >= target.maxHp) return { ok: false, error: `${target.name}は元気です` };
		let sum = fx.dice.plus ?? 0;
		for (let i = 0; i < fx.dice.n; i++) sum += 1 + Math.floor(rng() * fx.dice.d);
		caster.sp[spell.level - 1]!--;
		target.hp = Math.min(target.maxHp, target.hp + Math.max(1, sum));
		return { ok: true, message: `${target.name}のHPが回復した` };
	}
	if (fx.kind === "revive") {
		if (target.status !== "dead") return { ok: false, error: `${target.name}は蘇生の必要がありません` };
		caster.sp[spell.level - 1]!--;
		if (rng() < 0.65) {
			target.status = "ok";
			target.hp = Math.max(1, Math.floor(target.maxHp / 4));
			return { ok: true, message: `${target.name}は蘇った!` };
		}
		return { ok: true, message: "蘇生に失敗した" };
	}
	return { ok: false, error: "この呪文は使えません" };
}

// ---- temple -------------------------------------------------------------------

export const reviveCost = (c: Character) => (c.status === "ashes" ? 100 : 50) * c.level;
/** Chance a revival succeeds. Failure turns the dead into ashes; failing on ashes loses the character. */
export function reviveChance(c: Character): number {
	const base = c.status === "ashes" ? 0.45 : 0.6;
	return Math.min(0.9, base + c.stats.vit * 0.015);
}

export type ReviveResult = { ok: true; outcome: "revived" | "ashes" | "lost"; message: string } | { ok: false; error: string };

export function reviveAtTemple(roster: Roster, charId: unknown, rng: () => number): ReviveResult {
	const c = find(roster, charId);
	if (!c) return { ok: false, error: "キャラクターが見つかりません" };
	if (c.status === "ok") return { ok: false, error: `${c.name}は生きています` };
	const cost = reviveCost(c);
	if (roster.gold < cost) return { ok: false, error: `お金が足りません(${cost}G 必要)` };
	roster.gold -= cost;
	if (rng() < reviveChance(c)) {
		c.status = "ok";
		c.hp = Math.max(1, Math.floor(c.maxHp / 2));
		return { ok: true, outcome: "revived", message: `${c.name}は蘇った!` };
	}
	if (c.status === "dead") {
		c.status = "ashes";
		return { ok: true, outcome: "ashes", message: `蘇生に失敗した… ${c.name}は灰になった` };
	}
	// Failed on ashes: the character is lost for good.
	roster.characters = roster.characters.filter((x) => x.id !== c.id);
	roster.party = roster.party.filter((id) => id !== c.id);
	return { ok: true, outcome: "lost", message: `蘇生に失敗した… ${c.name}は永遠に失われた` };
}

// ---- shop & equipment -----------------------------------------------------------

export function canUse(c: Character, itemId: string): boolean {
	const d = itemDef(itemId);
	return !!d && d.classes.includes(c.class);
}

export function buyItem(roster: Roster, charId: unknown, itemId: unknown): string | null {
	const c = find(roster, charId);
	if (!c) return "キャラクターが見つかりません";
	const d = typeof itemId === "string" ? itemDef(itemId) : undefined;
	if (!d) return "商品が見つかりません";
	if (c.items.length >= MAX_ITEMS) return `持ち物がいっぱいです(${MAX_ITEMS}個まで)`;
	if (roster.gold < d.price) return "お金が足りません";
	roster.gold -= d.price;
	c.items.push({ itemId: d.id, equipped: false });
	return null;
}

export function sellItem(roster: Roster, charId: unknown, index: unknown): string | null {
	const c = find(roster, charId);
	if (!c) return "キャラクターが見つかりません";
	const e = Number.isInteger(index) ? c.items[index as number] : undefined;
	if (!e) return "アイテムが見つかりません";
	const d = itemDef(e.itemId);
	roster.gold += d ? sellPrice(d) : 0;
	c.items.splice(index as number, 1);
	return null;
}

/** Equip the item at `index` (unequipping what the slot already holds), or unequip it if worn. */
export function toggleEquip(roster: Roster, charId: unknown, index: unknown): string | null {
	const c = find(roster, charId);
	if (!c) return "キャラクターが見つかりません";
	const e: ItemEntry | undefined = Number.isInteger(index) ? c.items[index as number] : undefined;
	if (!e) return "アイテムが見つかりません";
	const d = itemDef(e.itemId);
	if (!d) return "アイテムが不正です";
	if (e.equipped) {
		e.equipped = false;
		return null;
	}
	if (!d.classes.includes(c.class)) return `${d.name}は装備できません`;
	for (const other of c.items) if (other.equipped && itemDef(other.itemId)?.slot === d.slot) other.equipped = false;
	e.equipped = true;
	return null;
}

/** Hand an item that dropped in a fight to a random living member with room to carry it. */
export function giveDrop(party: Character[], itemId: string, rng: () => number): Character | null {
	const open = party.filter((c) => isAlive(c) && c.items.length < MAX_ITEMS);
	if (open.length === 0) return null;
	const to = open[Math.floor(rng() * open.length)]!;
	to.items.push({ itemId, equipped: false });
	return to;
}
