/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import {
	bossFlag, canStart, createCharacter, createDungeon, createRng, generateFixedEncounter, memoryEnv, parseScenario,
	resolveRound, runChoice, runScene, validateDungeon, validateScenario, type Character, type Combat,
} from "../src";
import { FLOORS, SIZE, build } from "../../../samples/bellkeeper/dungeon.mjs";
import text from "../../../samples/bellkeeper/scenario.scn?raw";

const dungeon = build(createDungeon({ id: "bell", name: "bell", width: SIZE, height: SIZE, floors: FLOORS.length }));
dungeon.scenario = text;
const sc = parseScenario(text).scenario;

/** Scenes in the order a thorough player meets them; `memories` false walks past the side paths. */
function play(memories: boolean, ending: number) {
	const sys: Record<string, number> = {};
	const env = memoryEnv({}, sys);
	const seen = new Set<string>();
	const lines: string[] = [];
	const run = (id: string, picks: number[] = []) => {
		const scene = sc.scenes[id]!;
		if (!canStart(scene, env, seen.has(id))) return;
		seen.add(id);
		let r = runScene(sc, id, env);
		for (;;) {
			for (const s of r.steps) if ("text" in s) lines.push(s.text);
			if (!r.pending) return;
			r = runChoice(sc, r.pending, picks.shift() ?? 0, env)!;
		}
	};
	const side = (id: string) => memories && run(id);
	run("gate"); run("meet"); run("mural"); side("ribbon");
	run("library"); side("diary"); sys["sys.boss.1_5_3"] = 1; run("archive_after");
	run("foundry"); run("girl_talk"); side("smith");
	run("silence"); run("ord_voice"); sys["sys.boss.3_4_2"] = 1; run("corridor_after"); side("letter");
	run("confront"); sys["sys.boss.4_3_4"] = 1; run("bell", [ending]);
	return { env, lines: lines.join("\n"), run };
}

describe("sample: the bellkeeper's light", () => {
	it("is a publishable five-floor dungeon whose scenario has no errors or warnings", () => {
		expect(dungeon.floors).toHaveLength(5);
		expect(validateDungeon(dungeon, { forPublish: true })).toEqual([]);
		const used = dungeon.floors.flatMap((f) => [f.onEnter, ...Object.values(f.events ?? {}).map((e) => (e.type === "scenario" ? e.scene : undefined))]);
		const report = validateScenario(text, used.filter((s): s is string => !!s));
		expect(report.errors).toEqual([]);
		expect(report.warnings).toEqual([]);
	});

	it("names the boss flags after the cells the bosses are on", () => {
		const bosses = dungeon.floors.flatMap((f) => Object.entries(f.events ?? {}).filter(([, e]) => e.type === "boss").map(([k]) => {
			const [x, y] = k.split(",").map(Number);
			return "sys.boss." + bossFlag(f.index, x!, y!).replace(/[:,]/g, "_");
		}));
		expect(bosses).toEqual(["sys.boss.1_5_3", "sys.boss.3_4_2", "sys.boss.4_3_4"]);
		for (const b of bosses) expect(text).toContain(b);
	});

	it("reaches every ending", () => {
		expect(play(true, 0).lines).toContain("分かち合う鐘");
		expect(play(true, 1).lines).toContain("呼びつづける声");
		expect(play(false, 0).lines).toContain("名もなき鐘守り");
		const left = play(true, 2);
		expect(left.env.flags.finished).toBeUndefined();
		expect(canStart(sc.scenes.bell!, left.env, false)).toBe(true); // can be decided again
	});

	it("is easy: an untrained party of four beats every boss", () => {
		const alloc = (o: Record<string, number>) => ({ str: 0, int: 0, pie: 0, vit: 0, agi: 0, luck: 0, ...o });
		const party = Array.from({ length: 4 }, (_, i) => createCharacter({ id: `h${i}`, name: `h${i}`, race: "human", alignment: "good", class: "fighter", allocation: alloc({ str: 5, vit: 5 }) }, 10) as Character);
		for (const f of dungeon.floors)
			for (const ev of Object.values(f.events ?? {})) {
				if (ev.type !== "boss") continue;
				let wins = 0;
				for (let seed = 1; seed <= 200; seed++) {
					let combat: Combat | null = generateFixedEncounter("bell", f.index, "x", ev.monsters, createRng(seed));
					let p = party;
					for (let round = 0; round < 40 && combat; round++) {
						const r = resolveRound(combat, p, { run: false, actions: Object.fromEntries(p.map((c) => [c.id, { type: "fight" as const, group: 0 }])) });
						p = r.party;
						combat = r.combat;
						if (r.outcome === "victory") wins++;
					}
				}
				expect(wins, `floor ${f.index}`).toBeGreaterThanOrEqual(196);
			}
	});
});
