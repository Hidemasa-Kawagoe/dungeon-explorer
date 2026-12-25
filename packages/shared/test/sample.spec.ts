/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import { canStart, memoryEnv, parseScenario, runChoice, runScene, validateScenario } from "../src";
import text from "../../../samples/watchtower/scenario.scn?raw";

describe("sample scenario: the forgotten watchtower", () => {
	it("is valid without warnings about the scenes the map uses", () => {
		const report = validateScenario(text, ["intro", "guard", "crest", "stone", "beacon"]);
		expect(report.errors).toEqual([]);
		expect(report.warnings).toEqual([]);
	});

	it("can be played through to the end", () => {
		const sc = parseScenario(text).scenario;
		const sys: Record<string, number> = {};
		const env = memoryEnv({}, sys);
		const play = (id: string) => {
			expect(canStart(sc.scenes[id]!, env, false)).toBe(true);
			return runScene(sc, id, env);
		};
		const said = (r: ReturnType<typeof runScene>) => r.steps.map((s) => ("text" in s ? s.text : "")).join("\n");

		play("intro");
		const ask = play("guard");
		expect(ask.pending?.options).toHaveLength(2);
		runChoice(sc, ask.pending!, 1, env); // refuse
		const again = play("guard");
		expect(said(again)).toContain("また来たか");
		runChoice(sc, again.pending!, 0, env); // accept
		expect(env.flags.quest_accepted).toBe(1);

		expect(said(play("beacon"))).toContain("守り手の気配");
		play("crest");
		expect(canStart(sc.scenes.crest!, env, false)).toBe(false);
		sys["sys.boss.0_3_1"] = 1;
		play("beacon");
		expect(env.flags.beacon_lit).toBe(1);
		expect(said(play("guard"))).toContain("灯が見えたぞ");
		expect(canStart(sc.scenes.guard!, env, false)).toBe(false);
	});
});
