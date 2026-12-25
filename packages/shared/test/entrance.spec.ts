import { describe, expect, it } from "vitest";
import {
	CellType, canMove, createDungeon, entranceOf, isAtExit, outerSides, paintCell, resizeDungeonFloor, sanitizeDungeon,
	setEntrance, turnAround, validateDungeon, type Dir, type Dungeon,
} from "../src";

const make = (generate = false, seed = 1): Dungeon => createDungeon({ id: "d", name: "d", width: 10, height: 10, floors: 2, generate, seed });
const onOuterWall = (d: Dungeon) => {
	const s = d.startPoint;
	return s.floor === 0 && outerSides(d.floors[0]!, s.x, s.y).includes(((s.dir + 2) % 4) as Dir);
};

describe("entrance", () => {
	it("new dungeons, blank or generated, start at a door in the outer wall of 1F", () => {
		expect(onOuterWall(make())).toBe(true);
		for (let seed = 1; seed <= 30; seed++) {
			const d = make(true, seed);
			expect(onOuterWall(d), `seed ${seed}`).toBe(true);
			expect(validateDungeon(d, { forPublish: true })).toEqual([]);
		}
	});
	it("lets the player leave only by facing out from the entrance", () => {
		const d = make();
		const e = d.startPoint;
		expect(isAtExit(e, e)).toBe(false); // arrives facing inward
		expect(isAtExit(e, turnAround(e))).toBe(true);
		expect(isAtExit(e, { ...turnAround(e), x: e.x + 1 })).toBe(false);
		expect(isAtExit(e, { ...turnAround(e), floor: 1 })).toBe(false);
	});
	it("maps an interior start (old data) to the nearest outer cell", () => {
		const f = make().floors[0]!;
		const e = entranceOf(f, { floor: 0, x: 2, y: 4, dir: 1 })!;
		expect(e).toMatchObject({ floor: 0, x: 0, y: 4, dir: 1 });
		expect(canMove(f, e.x, e.y, e.dir)).toBe(true);
	});
	it("refuses to publish an interior start and repairs it on sanitize", () => {
		const d = make();
		d.startPoint = { floor: 0, x: 5, y: 5, dir: 0 };
		expect(validateDungeon(d, { forPublish: true }).join()).toContain("最外周");
		sanitizeDungeon(d);
		expect(onOuterWall(d)).toBe(true);
	});
	it("stays on the outer wall when the floor grows or the cell is erased", () => {
		const d = make();
		setEntrance(d, 0, 9, 4);
		resizeDungeonFloor(d, 0, 14, 14);
		expect(onOuterWall(d)).toBe(true);
		const s = d.startPoint;
		paintCell(d, 0, s.x, s.y, CellType.VOID);
		sanitizeDungeon(d);
		expect(onOuterWall(d)).toBe(true);
	});
	it("places only on outer cells of 1F and turns the door at a corner", () => {
		const d = make();
		expect(setEntrance(d, 1, 0, 0)).toContain("1階");
		expect(setEntrance(d, 0, 4, 4)).toContain("最外周");
		expect(setEntrance(d, 0, 9, 0)).toBeNull();
		const first = d.startPoint.dir;
		expect(setEntrance(d, 0, 9, 0)).toBeNull();
		expect(d.startPoint.dir).not.toBe(first);
		expect(onOuterWall(d)).toBe(true);
	});
});
