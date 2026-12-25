/**
 * The dungeon's way in and out: one cell on the outer wall of the first floor. The player arrives
 * there facing inward, and walking forward through the outer side behind them leads back to town.
 * It is stored as `startPoint` (floor 0, `dir` = facing inward), so no extra data field is needed.
 */
import { canMove, inBounds, isPassableCell } from "./floor";
import type { Dir, Dungeon, Floor, PlayerState } from "./types";

const opposite = (d: Dir) => ((d + 2) % 4) as Dir;

/** Sides of a cell that lie on the floor's outer wall (0=N,1=E,2=S,3=W). */
export function outerSides(f: Floor, x: number, y: number): Dir[] {
	const out: Dir[] = [];
	if (!inBounds(f, x, y)) return out;
	if (y === 0) out.push(0);
	if (x === f.width - 1) out.push(1);
	if (y === f.height - 1) out.push(2);
	if (x === 0) out.push(3);
	return out;
}

/** The inward facing for a door on this cell: keep `prefer` if possible, else one that is not walled off. */
function inwardDir(f: Floor, x: number, y: number, prefer: Dir): Dir | null {
	const dirs = outerSides(f, x, y).map(opposite);
	if (dirs.includes(prefer)) return prefer;
	return dirs.find((d) => canMove(f, x, y, d)) ?? dirs[0] ?? null;
}

/**
 * The entrance implied by `start`. A start point that is not on the outer wall of floor 0 (old data)
 * maps to the nearest passable outer cell. Null only if floor 0 has no passable outer cell.
 */
export function entranceOf(floor0: Floor, start: PlayerState): PlayerState | null {
	const origin = start.floor === 0 ? start : { x: 0, y: 0, dir: 1 as Dir };
	let best: { x: number; y: number } | null = null;
	let bestDist = Infinity;
	for (let y = 0; y < floor0.height; y++)
		for (let x = 0; x < floor0.width; x++) {
			if (!isPassableCell(floor0, x, y) || outerSides(floor0, x, y).length === 0) continue;
			const dist = Math.abs(x - origin.x) + Math.abs(y - origin.y);
			if (dist < bestDist) { best = { x, y }; bestDist = dist; }
		}
	if (!best) return null;
	return { floor: 0, x: best.x, y: best.y, dir: inwardDir(floor0, best.x, best.y, origin.dir)! };
}

/** True when the player stands in the entrance facing out, so that "forward" leaves the dungeon. */
export function isAtExit(entrance: PlayerState, p: PlayerState): boolean {
	return p.floor === entrance.floor && p.x === entrance.x && p.y === entrance.y && p.dir === opposite(entrance.dir);
}

/** Editor operation: put the entrance on an outer cell of floor 0. Clicking it again turns it at corners. */
export function setEntrance(d: Dungeon, fi: number, x: number, y: number): string | null {
	if (fi !== 0) return "出入り口は1階にだけ置けます";
	const f = d.floors[0];
	if (!f || !isPassableCell(f, x, y)) return "床のあるセルを選んでください";
	const dirs = outerSides(f, x, y).map(opposite);
	if (dirs.length === 0) return "出入り口は最外周のセルに置いてください";
	const cur = d.startPoint;
	const same = cur.floor === 0 && cur.x === x && cur.y === y;
	const dir = same ? dirs[(dirs.indexOf(cur.dir) + 1) % dirs.length]! : (dirs.find((v) => canMove(f, x, y, v)) ?? dirs[0]!);
	d.startPoint = { floor: 0, x, y, dir };
	return null;
}
