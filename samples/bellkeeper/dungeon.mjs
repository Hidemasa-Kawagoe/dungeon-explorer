// 「鐘守りの灯」の地図。apply.mjs とテストの両方がここから階データを作る。
export const NAME = "鐘守りの灯";
export const SIZE = 8;

const scene = (id) => ({ type: "scenario", scene: id });
const boss = (text, ...monsters) => ({ type: "boss", text, monsters: monsters.map(([monsterId, count]) => ({ monsterId, count })) });
const table = (rate, ...entries) => ({ rate, table: entries.map(([monsterId, weight]) => ({ monsterId, weight })) });

/** `paths`: walks through open passages ("x,y"); every edge not walked stays a wall. */
export const FLOORS = [
	{
		onEnter: "gate",
		paths: [
			"3,7 3,6 3,5 3,4 3,3 3,2 3,1 2,1 1,1 1,0",
			"3,5 4,5 5,5 6,5",
			"5,5 5,6 6,6",
			"3,3 2,3 1,3",
		],
		events: { "3,4": scene("meet"), "1,3": scene("mural"), "6,5": scene("ribbon") },
		chests: { "6,6": "silver_ring" },
		down: "1,0",
		encounter: table(0.025, ["slime", 60], ["rat", 40]),
	},
	{
		onEnter: "library",
		paths: [
			"1,0 1,1 1,2 2,2 3,2 4,2 5,2 5,3 5,4 5,5 6,5",
			"3,2 3,3 3,4 2,4",
			"4,2 4,1 4,0",
		],
		events: { "5,3": boss("書庫の番人が、水底から身を起こした!", ["kobold", 1]), "5,4": scene("archive_after"), "2,4": scene("diary") },
		chests: { "4,0": "carved_idol" },
		down: "6,5",
		encounter: table(0.025, ["slime", 50], ["rat", 50]),
	},
	{
		onEnter: "foundry",
		paths: [
			"6,5 6,4 6,3 5,3 4,3 3,3 2,3 1,3 1,4 1,5 1,6",
			"3,3 3,2 3,1 2,1",
			"3,3 3,4 3,5 4,5",
		],
		events: { "4,3": scene("girl_talk"), "2,1": scene("smith") },
		chests: { "4,5": "amber" },
		down: "1,6",
		encounter: table(0.03, ["slime", 40], ["rat", 40], ["kobold", 20]),
	},
	{
		onEnter: "silence",
		paths: [
			"1,6 2,6 3,6 4,6 4,5 4,4 4,3 4,2 5,2 6,2 6,1",
			"4,5 5,5 6,5 6,6",
			"3,6 3,5 2,5 2,4",
		],
		events: {
			"4,4": scene("ord_voice"),
			"4,2": boss("沈黙の番兵が、音もなく刃を抜いた!", ["goblin", 1]),
			"5,2": scene("corridor_after"),
			"6,6": scene("letter"),
		},
		chests: { "2,4": "raw_sapphire" },
		down: "6,1",
		encounter: table(0.03, ["rat", 40], ["kobold", 40], ["slime", 20]),
	},
	{
		paths: [
			"6,1 6,2 5,2 4,2 3,2 3,3 3,4 3,5 3,6",
			"4,2 4,1 4,0",
		],
		events: {
			"3,3": scene("confront"),
			"3,4": boss("オルドの後悔が、骸の姿となって立ちはだかる!", ["skeleton", 1], ["kobold", 1]),
			"3,6": scene("bell"),
		},
		chests: { "4,0": "royal_crest" },
		encounter: table(0.02, ["kobold", 50], ["slime", 50]),
	},
];

export const START = { floor: 0, x: 3, y: 7, dir: 0 };

const xy = (k) => k.split(",").map(Number);

/** Overwrite the floors, start point of `dungeon` (which must already have 5 floors of SIZE x SIZE). */
export function build(dungeon) {
	const w = SIZE;
	FLOORS.forEach((spec, fi) => {
		const f = dungeon.floors[fi];
		f.cells.fill(0);
		f.hEdges.fill(1);
		f.vEdges.fill(1);
		for (const walk of spec.paths) {
			const keys = walk.split(" ");
			keys.forEach((key, i) => {
				const [x, y] = xy(key);
				f.cells[y * w + x] = 1;
				if (i === 0) return;
				const [px, py] = xy(keys[i - 1]);
				if (Math.abs(x - px) + Math.abs(y - py) !== 1) throw new Error(`floor ${fi}: ${keys[i - 1]} -> ${key} is not one step`);
				if (px === x) f.hEdges[Math.max(y, py) * w + x] = 0;
				else f.vEdges[y * (w + 1) + Math.max(x, px)] = 0;
			});
		}
		f.chests = {};
		for (const [key, contents] of Object.entries(spec.chests)) {
			const [x, y] = xy(key);
			f.cells[y * w + x] = 2;
			f.chests[key] = { id: `bell-${fi}-${x}-${y}`, contents };
		}
		f.links = [];
		f.events = structuredClone(spec.events);
		f.encounter = structuredClone(spec.encounter);
		if (spec.onEnter) f.onEnter = spec.onEnter;
		else delete f.onEnter;
	});
	// stairs sit at the same spot on both floors; arrive facing the way on
	const facing = (f, x, y) => [f.hEdges[y * w + x], f.vEdges[y * (w + 1) + x + 1], f.hEdges[(y + 1) * w + x], f.vEdges[y * (w + 1) + x]].indexOf(0);
	FLOORS.forEach((spec, fi) => {
		if (!spec.down) return;
		const [x, y] = xy(spec.down);
		const a = dungeon.floors[fi], b = dungeon.floors[fi + 1];
		a.cells[y * w + x] = 3;
		b.cells[y * w + x] = 4;
		a.links.push({ from: { x, y }, to: { floor: fi + 1, x, y, dir: facing(b, x, y) } });
		b.links.push({ from: { x, y }, to: { floor: fi, x, y, dir: facing(a, x, y) } });
	});
	dungeon.startPoint = { ...START };
	return dungeon;
}
