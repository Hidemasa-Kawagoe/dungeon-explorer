import { describe, expect, it } from "vitest";
import {
	canStart, createDungeon, memoryEnv, parseExpr, parseScenario, runChoice, runScene, setEvent, evalExpr,
	validateDungeon, validateDungeonShape, validateScenario, SCN_LIMITS, type Dungeon,
} from "../src";

const SAMPLE = `
# 例
@scene intro
@once
@when !flag.met_old_man
msg   暗い通路に冷たい風が吹き抜けた。
say   老人|angry: 戻れ、まだ早い!   # 話者と表情
mono  (この声……どこかで)
set   met_old_man
add   visits 1
choice 老人に話しかけますか?
  | 話しかける -> talk
  | 無視する   -> end
@end

@scene talk
say 老人: 鍵を探せ。
set knows_key
if flag.knows_key & !flag.has_key
  msg 鍵はまだ見つかっていない。
else
  msg 鍵を持っている。
end
@end
`;

describe("expressions", () => {
	const env = (f: Record<string, number>, sys: Record<string, number> = {}) => memoryEnv(f, sys);
	const ev = (src: string, f: Record<string, number> = {}, sys: Record<string, number> = {}) => {
		const e = parseExpr(src);
		if (typeof e === "string") throw new Error(e);
		return evalExpr(e, env(f, sys));
	};
	it("handles flags, not, and, or, precedence and parentheses", () => {
		expect(ev("flag.a", { a: 1 })).toBe(true);
		expect(ev("flag.a")).toBe(false);
		expect(ev("!flag.a")).toBe(true);
		expect(ev("flag.a & flag.b", { a: 1 })).toBe(false);
		expect(ev("flag.a | flag.b", { b: 1 })).toBe(true);
		expect(ev("flag.a | flag.b & flag.c", { a: 1 })).toBe(true); // & binds tighter
		expect(ev("(flag.a | flag.b) & flag.c", { a: 1 })).toBe(false);
		expect(ev("!(flag.a | flag.b)")).toBe(true);
	});
	it("compares numbers", () => {
		expect(ev("flag.n >= 3", { n: 3 })).toBe(true);
		expect(ev("flag.n > 3", { n: 3 })).toBe(false);
		expect(ev("flag.n == 0")).toBe(true);
		expect(ev("flag.n != 2", { n: 2 })).toBe(false);
		expect(ev("flag.n < -1", { n: -5 })).toBe(true);
	});
	it("reads boss-cleared system values", () => {
		expect(ev("sys.boss.0_4_4", {}, { "sys.boss.0_4_4": 1 })).toBe(true);
		expect(ev("sys.boss.0_4_4")).toBe(false);
	});
	it("rejects malformed expressions", () => {
		for (const bad of ["", "flag.", "flag.A", "x", "flag.a &", "(flag.a", "flag.a)", "flag.a flag.b", "flag.n >=", "sys.visited.1", "sys.boss.1 > 2", "((((flag.a))))", "flag.a $ flag.b"]) {
			expect(typeof parseExpr(bad), bad).toBe("string");
		}
	});
});

describe("parser", () => {
	it("parses the sample without errors", () => {
		const { scenario, errors } = parseScenario(SAMPLE);
		expect(errors).toEqual([]);
		expect(Object.keys(scenario.scenes)).toEqual(["intro", "talk"]);
		const intro = scenario.scenes.intro!;
		expect(intro.once).toBe(true);
		expect(intro.when).not.toBeNull();
		expect(intro.body.map((n) => n.t)).toEqual(["msg", "say", "mono", "flag", "num", "choice"]);
		expect(intro.body[1]).toMatchObject({ t: "say", who: "老人", face: "angry", text: "戻れ、まだ早い!" });
	});
	it("handles comments, escapes, full-width colon and CRLF", () => {
		const { scenario, errors } = parseScenario("@scene a\r\nmsg 一行目\\n二行目 # コメント\r\nmsg 番号 \\#1\r\nsay 村人：こんにちは\r\n@end\r\n");
		expect(errors).toEqual([]);
		const b = scenario.scenes.a!.body;
		expect(b[0]).toMatchObject({ text: "一行目\n二行目" });
		expect(b[1]).toMatchObject({ text: "番号 #1" });
		expect(b[2]).toMatchObject({ who: "村人", text: "こんにちは" });
	});
	it("reports errors with line numbers", () => {
		const cases: [string, RegExp][] = [
			["msg x", /シーンの外/],
			["@scene a\nfoo bar\n@end", /2行目.*未知の命令/],
			["@scene a\nmsg x", /@end がありません/],
			["@scene a\n@end\n@scene a\n@end", /重複/],
			["@scene End\n@end", /シーンID/],
			["@scene end\n@end", /シーンID/],
			["@scene a\nif flag.x\nmsg x\n@end", /end で閉じられていません/],
			["@scene a\nelse\n@end", /else に対応/],
			["@scene a\nend\n@end", /end に対応/],
			["@scene a\nsay 名前なし\n@end", /say は/],
			["@scene a\nsay あいうえおかきくけこさしす: x\n@end", /話者名/],
			["@scene a\nmsg " + "あ".repeat(121) + "\n@end", /120 文字/],
			["@scene a\nset Bad\n@end", /フラグ名/],
			["@scene a\nadd n x\n@end", /add は/],
			["@scene a\nadd n 9999999\n@end", /数値は/],
			["@scene a\nwait 0\n@end", /wait は/],
			["@scene a\nwait 99\n@end", /wait は/],
			["@scene a\nchoice q\n| a -> end\n@end", /2〜4/],
			["@scene a\nchoice q\n| a -> end\n| b -> end\n| c -> end\n| d -> end\n| e -> end\n@end", /4 個まで/],
			["@scene a\n| a -> end\n@end", /choice の直後/],
			["@scene a\nchoice q\n| a end\n@end", /選択肢は「/],
			["@scene a\ngoto END\n@end", /飛び先/],
			["@scene a\nif flag.x\nif flag.x\nif flag.x\nif flag.x\nif flag.x\nend\nend\nend\nend\nend\n@end", /ネスト/],
			["@scene a\nif flag.x\n@once\nend\n@end", /@once は if の外/],
			["@scene a\n@when flag.\n@end", /フラグ名/],
		];
		for (const [src, re] of cases) expect(parseScenario(src).errors.join("\n"), src).toMatch(re);
	});
	it("enforces size limits", () => {
		expect(parseScenario("# " + "a".repeat(SCN_LIMITS.bytes)).errors[0]).toMatch(/大きすぎ/);
		const many = Array.from({ length: SCN_LIMITS.scenes + 1 }, (_, i) => `@scene s${"x".repeat(1)}${String.fromCharCode(97 + (i % 26))}${Math.floor(i / 26)}\n@end`).join("\n");
		expect(parseScenario(many).errors.join()).toMatch(/シーンは 100 個まで/);
		const longScene = "@scene a\n" + "msg x\n".repeat(SCN_LIMITS.nodesPerScene + 1) + "@end";
		expect(parseScenario(longScene).errors.join()).toMatch(/1シーンの命令は 200/);
	});
	it("counts speaker and text length in characters, not bytes", () => {
		expect(parseScenario("@scene a\nsay " + "あ".repeat(12) + ": " + "い".repeat(120) + "\n@end").errors).toEqual([]);
	});
});

describe("validation", () => {
	it("flags missing goto targets, unused scenes and never-set flags", () => {
		const r = validateScenario("@scene a\nif flag.ghost\nmsg x\nend\ngoto nowhere\n@end\n@scene lonely\nmsg y\n@end", ["a"]);
		expect(r.errors.join()).toMatch(/nowhere/);
		expect(r.warnings.join()).toMatch(/lonely/);
		expect(r.warnings.join()).toMatch(/ghost/);
	});
	it("rejects missing choice targets", () => {
		expect(validateScenario("@scene a\nchoice q\n| x -> zzz\n| y -> end\n@end", ["a"]).errors.join()).toMatch(/zzz/);
	});
	it("rejects silent goto loops but allows loops that show text", () => {
		expect(validateScenario("@scene a\ngoto b\n@end\n@scene b\ngoto a\n@end", ["a"]).errors.join()).toMatch(/循環/);
		expect(validateScenario("@scene a\ngoto a\n@end", ["a"]).errors.join()).toMatch(/循環/);
		expect(validateScenario("@scene a\nmsg loop\ngoto a\n@end", ["a"]).errors).toEqual([]);
	});
	it("accepts the sample", () => {
		expect(validateScenario(SAMPLE, ["intro"]).errors).toEqual([]);
	});
});

describe("running", () => {
	const sc = parseScenario(SAMPLE).scenario;
	it("emits steps, applies flags, and stops at a choice", () => {
		const env = memoryEnv();
		const r = runScene(sc, "intro", env);
		expect(r.steps.map((s) => s.t)).toEqual(["msg", "say", "mono"]);
		expect(env.flags).toEqual({ met_old_man: 1, visits: 1 });
		expect(r.pending!.options.map((o) => o.goto)).toEqual(["talk", "end"]);
	});
	it("continues into the chosen scene and branches on flags", () => {
		const env = memoryEnv();
		const r = runScene(sc, "intro", env);
		const next = runChoice(sc, r.pending!, 0, env)!;
		expect(next.steps.map((s) => s.t)).toEqual(["say", "msg"]);
		expect((next.steps[1] as { text: string }).text).toContain("まだ見つかっていない");
		const env2 = memoryEnv({ has_key: 1 });
		expect(((runChoice(sc, r.pending!, 0, env2)!.steps[1]) as { text: string }).text).toContain("持っている");
		expect(runChoice(sc, r.pending!, 1, env)!.steps).toEqual([]); // "end"
		expect(runChoice(sc, r.pending!, 5, env)).toBeNull();
	});
	it("honours @once and @when", () => {
		const intro = sc.scenes.intro!;
		expect(canStart(intro, memoryEnv(), false)).toBe(true);
		expect(canStart(intro, memoryEnv(), true)).toBe(false);
		expect(canStart(intro, memoryEnv({ met_old_man: 1 }), false)).toBe(false);
	});
	it("does arithmetic with clamping and stays inside the budget", () => {
		const s = parseScenario("@scene a\nlet n 5\nadd n 3\nsub n 10\nadd big 999999\nadd big 999999\n@end").scenario;
		const env = memoryEnv();
		runScene(s, "a", env);
		expect(env.flags.n).toBe(-2);
		expect(env.flags.big).toBe(SCN_LIMITS.number);
		const loop = parseScenario("@scene a\ngoto a\n@end").scenario; // would spin without the budget
		expect(runScene(loop, "a", memoryEnv()).truncated).toBe(true);
	});
	it("clears a flag by setting it to zero", () => {
		const s = parseScenario("@scene a\nset x\nclear x\n@end").scenario;
		const env = memoryEnv({ x: 1 });
		runScene(s, "a", env);
		expect(env.flags).toEqual({});
	});
	it("returns nothing for an unknown scene", () => {
		expect(runScene(sc, "nope", memoryEnv())).toEqual({ steps: [], pending: null, truncated: false });
	});
});

describe("dungeon integration", () => {
	const dungeon = (): Dungeon => createDungeon({ id: "d", name: "d", width: 10, height: 10, floors: 2 });
	it("checks scenario references from events and onEnter", () => {
		const d = dungeon();
		setEvent(d, 0, 3, 3, { type: "scenario", scene: "intro" });
		expect(validateDungeon(d).join()).toMatch(/no scenario/);
		d.scenario = SAMPLE;
		expect(validateDungeon(d)).toEqual([]);
		d.floors[1]!.onEnter = "missing";
		expect(validateDungeon(d).join()).toMatch(/missing.*does not exist/);
		d.floors[1]!.onEnter = "talk";
		expect(validateDungeon(d)).toEqual([]);
		d.scenario = "@scene intro\nbogus\n@end";
		expect(validateDungeon(d).join()).toMatch(/scenario: 2行目/);
	});
	it("shape-checks the scenario and onEnter on untrusted input", () => {
		const base = JSON.parse(JSON.stringify(dungeon()));
		base.scenario = 5;
		expect(validateDungeonShape(base).join()).toMatch(/scenario must be a string/);
		base.scenario = "あ".repeat(30000);
		expect(validateDungeonShape(base).join()).toMatch(/64KB/);
		base.scenario = "";
		base.floors[0].onEnter = "Bad Id";
		expect(validateDungeonShape(base).join()).toMatch(/onEnter/);
		base.floors[0].onEnter = undefined;
		base.floors[0].events = { "1,1": { type: "scenario", scene: "x y" } };
		expect(validateDungeonShape(base).join()).toMatch(/scene id/);
	});
});
