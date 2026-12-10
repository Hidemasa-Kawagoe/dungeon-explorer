import { describe, expect, it } from "vitest";
import {
	CellType, createDungeon, encounterProblem, eventProblem, generateEncounter, generateFixedEncounter, createRng,
	paintCell, regenerateFloor, resizeDungeonFloor, sanitizeDungeon, setEncounter, setEvent, clearEvent,
	validateDungeon, validateDungeonShape, encounterTableFor, MAX_EVENTS_PER_FLOOR,
	type CellEvent, type Dungeon,
} from "../src";

const dungeon = (floors = 2): Dungeon => createDungeon({ id: "d", name: "d", width: 10, height: 10, floors });
const msg: CellEvent = { type: "message", text: "こんにちは" };

describe("event validation", () => {
	it("accepts every event type in its valid form", () => {
		for (const ev of [
			msg,
			{ type: "damage", amount: 5 },
			{ type: "teleport", to: { floor: 0, x: 1, y: 1 } },
			{ type: "pit", to: { floor: 1, x: 1, y: 1 }, amount: 0 },
			{ type: "spinner" },
			{ type: "boss", monsters: [{ monsterId: "orc", count: 2 }, { monsterId: "slime", count: 3 }], text: "見参!" },
		]) expect(eventProblem(ev)).toBeNull();
	});
	it("rejects malformed and out-of-range events", () => {
		const bad: unknown[] = [
			null, [], "x", {}, { type: "nope" },
			{ type: "message", text: "" }, { type: "message", text: "あ".repeat(121) }, { type: "message", text: 5 },
			{ type: "damage", amount: 0 }, { type: "damage", amount: 31 }, { type: "damage", amount: 1.5 },
			{ type: "teleport" }, { type: "teleport", to: { floor: 0, x: -1, y: 0 } }, { type: "teleport", to: { floor: 99, x: 0, y: 0 } },
			{ type: "pit", to: { floor: 0, x: 0, y: 0 }, amount: 99 },
			{ type: "boss", monsters: [] }, { type: "boss", monsters: [{ monsterId: "dragon", count: 1 }] },
			{ type: "boss", monsters: [{ monsterId: "orc", count: 0 }] }, { type: "boss", monsters: [{ monsterId: "orc", count: 10 }] },
			{ type: "boss", monsters: [{ monsterId: "orc", count: 1 }, { monsterId: "orc", count: 1 }] },
			{ type: "boss", monsters: [{ monsterId: "a" }, { monsterId: "b" }, { monsterId: "c" }, { monsterId: "d" }] },
			{ type: "boss", monsters: [{ monsterId: "__proto__", count: 1 }] },
		];
		for (const ev of bad) expect(eventProblem(ev), JSON.stringify(ev)).not.toBeNull();
	});
	it("validates encounter settings", () => {
		expect(encounterProblem({ rate: 0.1, table: [{ monsterId: "slime", weight: 5 }] })).toBeNull();
		expect(encounterProblem({ rate: 0, table: [] })).toBeNull();
		for (const bad of [
			null, { rate: 0.6, table: [] }, { rate: -1, table: [] }, { rate: "x", table: [] }, { rate: 0.1 },
			{ rate: 0.1, table: [{ monsterId: "dragon", weight: 1 }] }, { rate: 0.1, table: [{ monsterId: "slime", weight: 0 }] },
			{ rate: 0.1, table: [{ monsterId: "slime", weight: 1 }, { monsterId: "slime", weight: 1 }] },
			{ rate: 0.1, table: Array.from({ length: 9 }, () => ({ monsterId: "slime", weight: 1 })) },
		]) expect(encounterProblem(bad), JSON.stringify(bad)).not.toBeNull();
	});
});

describe("placing events", () => {
	it("places on plain floor cells only and replaces in place", () => {
		const d = dungeon();
		expect(setEvent(d, 0, 3, 3, msg)).toBeNull();
		expect(setEvent(d, 0, 3, 3, { type: "spinner" })).toBeNull();
		expect(d.floors[0]!.events).toEqual({ "3,3": { type: "spinner" } });
		paintCell(d, 0, 4, 4, CellType.CHEST);
		expect(setEvent(d, 0, 4, 4, msg)).toMatch(/床/);
		paintCell(d, 0, 5, 5, CellType.VOID);
		expect(setEvent(d, 0, 5, 5, msg)).toMatch(/床/);
		expect(setEvent(d, 0, 99, 0, msg)).toMatch(/範囲外/);
		expect(setEvent(d, 9, 1, 1, msg)).toMatch(/範囲外/);
		expect(setEvent(d, 0, 1, 1, { type: "damage", amount: 0 })).not.toBeNull();
	});
	it("copies the event so later edits to the argument do not leak in", () => {
		const d = dungeon();
		const ev = { type: "message" as const, text: "a" };
		setEvent(d, 0, 1, 1, ev);
		ev.text = "b";
		expect((d.floors[0]!.events!["1,1"] as { text: string }).text).toBe("a");
	});
	it("clears events and drops the empty map", () => {
		const d = dungeon();
		setEvent(d, 0, 1, 1, msg);
		expect(clearEvent(d, 0, 1, 1)).toBe(true);
		expect(d.floors[0]!.events).toBeUndefined();
		expect(clearEvent(d, 0, 1, 1)).toBe(false);
	});
	it("caps the number of events per floor", () => {
		const d = createDungeon({ id: "d", name: "d", width: 64, height: 64, floors: 1 });
		let n = 0;
		for (let y = 0; y < 64 && n < MAX_EVENTS_PER_FLOOR; y++) for (let x = 0; x < 64 && n < MAX_EVENTS_PER_FLOOR; x++, n++) expect(setEvent(d, 0, x, y, msg)).toBeNull();
		expect(setEvent(d, 0, 63, 63, msg)).toMatch(/多すぎ/);
		expect(setEvent(d, 0, 0, 0, { type: "spinner" })).toBeNull(); // replacing is still fine
	});
});

describe("keeping events consistent", () => {
	it("drops events whose cell stops being a plain floor", () => {
		const d = dungeon();
		setEvent(d, 0, 3, 3, msg);
		setEvent(d, 0, 4, 4, msg);
		paintCell(d, 0, 3, 3, CellType.CHEST);
		paintCell(d, 0, 4, 4, CellType.VOID);
		sanitizeDungeon(d);
		expect(d.floors[0]!.events).toBeUndefined();
	});
	it("drops teleporters whose destination disappears", () => {
		const d = dungeon();
		setEvent(d, 0, 2, 2, { type: "teleport", to: { floor: 1, x: 5, y: 5 } });
		setEvent(d, 0, 3, 3, { type: "teleport", to: { floor: 1, x: 6, y: 6 } });
		paintCell(d, 1, 5, 5, CellType.VOID);
		sanitizeDungeon(d);
		expect(Object.keys(d.floors[0]!.events!)).toEqual(["3,3"]);
	});
	it("keeps events inside the area when resizing, drops the rest", () => {
		const d = dungeon();
		setEvent(d, 0, 2, 2, msg);
		setEvent(d, 0, 8, 8, msg);
		resizeDungeonFloor(d, 0, 6, 6);
		expect(Object.keys(d.floors[0]!.events!)).toEqual(["2,2"]);
	});
	it("regenerating a floor clears its events but keeps its encounter settings", () => {
		const d = dungeon();
		setEvent(d, 0, 2, 2, msg);
		setEncounter(d, 0, { rate: 0.2, table: [{ monsterId: "rat", weight: 3 }] });
		regenerateFloor(d, 0, 5, false);
		expect(d.floors[0]!.events).toBeUndefined();
		expect(d.floors[0]!.encounter).toEqual({ rate: 0.2, table: [{ monsterId: "rat", weight: 3 }] });
	});
	it("removing a floor re-validates teleporter targets", () => {
		const d = dungeon(3);
		setEvent(d, 0, 2, 2, { type: "teleport", to: { floor: 2, x: 5, y: 5 } });
		expect(validateDungeon(d)).toEqual([]);
		d.floors.pop();
		expect(validateDungeon(d).join()).toMatch(/does not exist/);
		sanitizeDungeon(d);
		expect(validateDungeon(d)).toEqual([]);
	});
});

describe("dungeon validation with extras", () => {
	it("flags events on non-floor cells and bad targets", () => {
		const d = dungeon();
		d.floors[0]!.events = { "4,4": msg };
		paintCell(d, 0, 4, 4, CellType.CHEST);
		expect(validateDungeon(d).join()).toMatch(/plain floor/);
		const e = dungeon();
		e.floors[0]!.events = { "1,1": { type: "teleport", to: { floor: 0, x: 99, y: 0 } } as CellEvent };
		expect(validateDungeon(e).length).toBeGreaterThan(0);
	});
	it("the shape check rejects malformed extras before the game-rule checks run", () => {
		const base = JSON.parse(JSON.stringify(dungeon()));
		expect(validateDungeonShape(base)).toEqual([]);
		base.floors[0].events = { "1,1": { type: "nope" } };
		expect(validateDungeonShape(base).join()).toMatch(/event 1,1/);
		base.floors[0].events = { bad: msg };
		expect(validateDungeonShape(base).join()).toMatch(/malformed/);
		base.floors[0].events = [];
		expect(validateDungeonShape(base).join()).toMatch(/events must be an object/);
		base.floors[0].events = undefined;
		base.floors[0].encounter = { rate: 5, table: [] };
		expect(validateDungeonShape(base).join()).toMatch(/rate/);
	});
	it("old floors without events or encounter settings stay valid", () => {
		const d = dungeon();
		for (const f of d.floors) { delete f.events; delete f.encounter; }
		expect(validateDungeon(d, { forPublish: true })).toEqual([]);
	});
});

describe("encounter generation with tables", () => {
	it("draws only from the given table", () => {
		const cfg = { rate: 0.1, table: [{ monsterId: "ogre", weight: 1 }, { monsterId: "orc", weight: 1 }] };
		for (let s = 0; s < 80; s++) {
			const c = generateEncounter("d", 0, createRng(s), encounterTableFor(0, cfg));
			for (const g of c.groups) expect(["ogre", "orc"]).toContain(g.monsterId);
		}
	});
	it("falls back to the floor default without a config", () => {
		expect(encounterTableFor(0, null).map(([id]) => id)).toContain("slime");
		expect(encounterTableFor(0, { rate: 0.1, table: [] })).toEqual([]);
	});
	it("builds a fixed fight with the exact monsters, no surprise, and the flag", () => {
		const c = generateFixedEncounter("d", 2, "2:4,4", [{ monsterId: "orc", count: 2 }, { monsterId: "ogre", count: 1 }], createRng(3));
		expect(c.fixed).toBe("2:4,4");
		expect(c.surprise).toBeNull();
		expect(c.groups.map((g) => [g.monsterId, g.members.length])).toEqual([["orc", 2], ["ogre", 1]]);
	});
});
