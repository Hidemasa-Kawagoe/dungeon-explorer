/**
 * Phase 2-E: cell events (traps, teleporters, bosses, messages) and per-floor encounter settings.
 * Both live on the Floor as optional fields, so floors published before this phase stay valid.
 */
import { MONSTERS } from "./combat";
import { isSceneId } from "./scenario";
import { getCell, inBounds } from "./floor";
import { CellType, type Dungeon, type Floor } from "./types";

export const MAX_EVENT_TEXT = 120;
export const MAX_EVENTS_PER_FLOOR = 200;
export const MAX_TABLE_ENTRIES = 8;
export const MAX_ENCOUNTER_RATE = 0.5;
export const MAX_BOSS_GROUPS = 3;
export const MAX_BOSS_COUNT = 9;
export const MAX_TRAP_DAMAGE = 30;

export interface Destination {
	floor: number;
	x: number;
	y: number;
}

export type CellEvent =
	| { type: "message"; text: string }
	/** Every living party member loses `amount` HP (it can kill). */
	| { type: "damage"; amount: number }
	| { type: "teleport"; to: Destination }
	/** Falling: like a teleport that also hurts everyone. */
	| { type: "pit"; to: Destination; amount: number }
	| { type: "spinner" }
	/** A fixed fight that happens once per player. */
	/** Plays a scene of the dungeon's scenario (see scenario.ts). */
	| { type: "scenario"; scene: string }
	| { type: "boss"; monsters: { monsterId: string; count: number }[]; text?: string };

export const EVENT_TYPES = ["message", "damage", "teleport", "pit", "spinner", "scenario", "boss"] as const;
export const EVENT_NAMES: Readonly<Record<CellEvent["type"], string>> = {
	message: "メッセージ", damage: "ダメージ床", teleport: "テレポーター", pit: "落とし穴", spinner: "回転床", scenario: "シナリオ", boss: "ボス戦",
};

export interface EncounterEntry {
	monsterId: string;
	weight: number;
}
/** `rate` is the chance per step; an empty table (or rate 0) means no random fights on this floor. */
export interface EncounterConfig {
	rate: number;
	table: EncounterEntry[];
}

export const eventKey = (x: number, y: number) => `${x},${y}`;
/** Identifier used to remember that a boss was beaten. */
export const bossFlag = (floor: number, x: number, y: number) => `${floor}:${x},${y}`;

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function destinationProblem(v: unknown): string | null {
	if (!isObj(v) || !isInt(v.floor) || !isInt(v.x) || !isInt(v.y)) return "destination must be {floor,x,y}";
	if (v.floor < 0 || v.floor > 19 || v.x < 0 || v.x > 63 || v.y < 0 || v.y > 63) return "destination out of range";
	return null;
}

/** Defensive check of untrusted event data (types and ranges only). Returns a message or null. */
export function eventProblem(v: unknown): string | null {
	if (!isObj(v)) return "event must be an object";
	switch (v.type) {
		case "message":
			if (typeof v.text !== "string" || v.text.trim() === "" || [...v.text].length > MAX_EVENT_TEXT) return `message text must be 1..${MAX_EVENT_TEXT} characters`;
			return null;
		case "damage":
			return isInt(v.amount) && v.amount >= 1 && v.amount <= MAX_TRAP_DAMAGE ? null : `damage amount must be 1..${MAX_TRAP_DAMAGE}`;
		case "teleport":
			return destinationProblem(v.to);
		case "pit":
			if (!isInt(v.amount) || v.amount < 0 || v.amount > MAX_TRAP_DAMAGE) return `pit damage must be 0..${MAX_TRAP_DAMAGE}`;
			return destinationProblem(v.to);
		case "spinner":
			return null;
		case "scenario":
			return typeof v.scene === "string" && isSceneId(v.scene) ? null : "scenario event needs a valid scene id";
		case "boss": {
			if (!Array.isArray(v.monsters) || v.monsters.length < 1 || v.monsters.length > MAX_BOSS_GROUPS) return `boss needs 1..${MAX_BOSS_GROUPS} monster groups`;
			for (const m of v.monsters) {
				if (!isObj(m) || typeof m.monsterId !== "string" || !Object.hasOwn(MONSTERS, m.monsterId)) return "boss monster is unknown";
				if (!isInt(m.count) || m.count < 1 || m.count > MAX_BOSS_COUNT) return `boss monster count must be 1..${MAX_BOSS_COUNT}`;
			}
			if (new Set((v.monsters as { monsterId: string }[]).map((m) => m.monsterId)).size !== v.monsters.length) return "boss groups must be different monsters";
			if (v.text !== undefined && (typeof v.text !== "string" || [...v.text].length > MAX_EVENT_TEXT)) return "boss text too long";
			return null;
		}
		default:
			return "unknown event type";
	}
}

export function encounterProblem(v: unknown): string | null {
	if (!isObj(v)) return "encounter must be an object";
	if (typeof v.rate !== "number" || !(v.rate >= 0 && v.rate <= MAX_ENCOUNTER_RATE)) return `encounter rate must be 0..${MAX_ENCOUNTER_RATE}`;
	if (!Array.isArray(v.table) || v.table.length > MAX_TABLE_ENTRIES) return `encounter table has at most ${MAX_TABLE_ENTRIES} entries`;
	const seen = new Set<string>();
	for (const e of v.table) {
		if (!isObj(e) || typeof e.monsterId !== "string" || !Object.hasOwn(MONSTERS, e.monsterId)) return "encounter monster is unknown";
		if (!isInt(e.weight) || e.weight < 1 || e.weight > 100) return "encounter weight must be 1..100";
		if (seen.has(e.monsterId)) return "encounter table lists a monster twice";
		seen.add(e.monsterId);
	}
	return null;
}

/** Shape check used on untrusted floors (before validateDungeon). */
export function floorExtrasShape(f: Record<string, unknown>): string[] {
	const out: string[] = [];
	if (f.events !== undefined) {
		if (!isObj(f.events)) out.push("events must be an object");
		else {
			const keys = Object.keys(f.events);
			if (keys.length > MAX_EVENTS_PER_FLOOR) out.push("too many events");
			for (const k of keys) {
				if (!/^\d{1,2},\d{1,2}$/.test(k)) out.push(`event key "${k}" is malformed`);
				const p = eventProblem(f.events[k]);
				if (p) out.push(`event ${k}: ${p}`);
			}
		}
	}
	if (f.encounter !== undefined) {
		const p = encounterProblem(f.encounter);
		if (p) out.push(p);
	}
	if (f.onEnter !== undefined && (typeof f.onEnter !== "string" || !isSceneId(f.onEnter))) out.push("onEnter must be a scene id");
	return out;
}

/** Game-rule checks for a floor's events (assumes the shape is already valid). */
export function validateFloorEvents(f: Floor, label: string): string[] {
	const e: string[] = [];
	for (const [k, ev] of Object.entries(f.events ?? {})) {
		const [x, y] = k.split(",").map(Number) as [number, number];
		if (!inBounds(f, x, y) || getCell(f, x, y) !== CellType.FLOOR) e.push(`${label}: event at (${k}) must be on a plain floor cell`);
		const p = eventProblem(ev);
		if (p) e.push(`${label}: event at (${k}): ${p}`);
	}
	if (f.encounter) {
		const p = encounterProblem(f.encounter);
		if (p) e.push(`${label}: ${p}`);
	}
	return e;
}

/** Teleport/pit destinations must land on a floor that exists, on a plain floor cell. */
export function validateEventTargets(d: Dungeon): string[] {
	const e: string[] = [];
	for (const f of d.floors)
		for (const [k, ev] of Object.entries(f.events ?? {})) {
			if (ev.type !== "teleport" && ev.type !== "pit") continue;
			const t = d.floors[ev.to.floor];
			if (!t) e.push(`floor ${f.index}: ${EVENT_NAMES[ev.type]} at (${k}) points to floor ${ev.to.floor}, which does not exist`);
			else if (!inBounds(t, ev.to.x, ev.to.y) || getCell(t, ev.to.x, ev.to.y) !== CellType.FLOOR)
				e.push(`floor ${f.index}: ${EVENT_NAMES[ev.type]} at (${k}) lands on a cell that is not a plain floor`);
		}
	return e;
}

// ---- editing --------------------------------------------------------------------

/** Place (or replace) an event. Returns an error message, or null on success. */
export function setEvent(d: Dungeon, fi: number, x: number, y: number, ev: CellEvent): string | null {
	const f = d.floors[fi];
	if (!f || !inBounds(f, x, y)) return "セルが範囲外です";
	if (getCell(f, x, y) !== CellType.FLOOR) return "イベントは通常の床にだけ置けます";
	const p = eventProblem(ev);
	if (p) return p;
	f.events ??= {};
	if (!f.events[eventKey(x, y)] && Object.keys(f.events).length >= MAX_EVENTS_PER_FLOOR) return "この階のイベントが多すぎます";
	f.events[eventKey(x, y)] = JSON.parse(JSON.stringify(ev)) as CellEvent;
	return null;
}

export function clearEvent(d: Dungeon, fi: number, x: number, y: number): boolean {
	const f = d.floors[fi];
	if (!f?.events || !f.events[eventKey(x, y)]) return false;
	delete f.events[eventKey(x, y)];
	if (Object.keys(f.events).length === 0) delete f.events;
	return true;
}

export function setEncounter(d: Dungeon, fi: number, cfg: EncounterConfig | null): string | null {
	const f = d.floors[fi];
	if (!f) return "階がありません";
	if (cfg === null) {
		delete f.encounter;
		return null;
	}
	const p = encounterProblem(cfg);
	if (p) return p;
	f.encounter = JSON.parse(JSON.stringify(cfg)) as EncounterConfig;
	return null;
}

/** Drop events that no longer sit on a plain floor cell, and unusable destinations. Run by sanitizeDungeon. */
export function sanitizeEvents(d: Dungeon): void {
	for (const f of d.floors) {
		if (!f.events) continue;
		for (const [k, ev] of Object.entries(f.events)) {
			const [x, y] = k.split(",").map(Number) as [number, number];
			let drop = !inBounds(f, x, y) || getCell(f, x, y) !== CellType.FLOOR;
			if (!drop && (ev.type === "teleport" || ev.type === "pit")) {
				const t = d.floors[ev.to.floor];
				drop = !t || !inBounds(t, ev.to.x, ev.to.y) || getCell(t, ev.to.x, ev.to.y) !== CellType.FLOOR;
			}
			if (drop) delete f.events[k];
		}
		if (Object.keys(f.events).length === 0) delete f.events;
	}
}
