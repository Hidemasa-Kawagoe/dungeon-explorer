/**
 * Scenario text format (.scn): messages, speaker dialogue, monologue, flags and branching.
 * Everything here is pure: the parser, the validator and the runner take their state as arguments.
 * See docs/scenario-design.md for the format.
 */

export const SCN_LIMITS = {
	bytes: 64 * 1024, scenes: 100, nodesPerScene: 200, flags: 200, text: 120, speaker: 12, nest: 4, parens: 3,
	number: 1_000_000, runBudget: 500, waitMin: 0.1, waitMax: 5,
} as const;

export type CmpOp = "==" | "!=" | "<" | "<=" | ">" | ">=";
/** `var` names are flag names ("met_old_man") or system values ("sys.boss.0_4_4"). */
export type Expr =
	| { k: "var"; name: string }
	| { k: "cmp"; name: string; op: CmpOp; n: number }
	| { k: "not"; e: Expr }
	| { k: "and"; a: Expr; b: Expr }
	| { k: "or"; a: Expr; b: Expr };

export interface ChoiceOption {
	label: string;
	/** a scene id, or "end" */
	goto: string;
}

interface At {
	line: number;
}
export type Node = At &
	(
		| { t: "msg" | "mono"; text: string }
		| { t: "say"; who: string; face?: string; text: string }
		| { t: "flag"; name: string; value: boolean }
		| { t: "num"; op: "add" | "sub" | "let"; name: string; n: number }
		| { t: "if"; cond: Expr; then: Node[]; else: Node[] }
		| { t: "choice"; prompt: string; options: ChoiceOption[] }
		| { t: "goto"; scene: string }
		| { t: "wait"; sec: number }
	);

export interface Scene {
	id: string;
	once: boolean;
	when: Expr | null;
	body: Node[];
	line: number;
}
export interface Scenario {
	scenes: Record<string, Scene>;
}

const ID = /^[a-z][a-z0-9_]{0,39}$/;
const SYS = /^sys\.boss\.\d{1,2}_\d{1,2}_\d{1,2}$/;
/** UTF-8 size without relying on TextEncoder (not in the shared TS lib). */
export function utf8Length(s: string): number {
	let n = 0;
	for (const ch of s) {
		const c = ch.codePointAt(0)!;
		n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
	}
	return n;
}
export const isSceneId = (s: string) => ID.test(s) && s !== "end";

// ---- expressions --------------------------------------------------------------------

type Tok = { k: "(" | ")" | "!" | "&" | "|" } | { k: "op"; v: CmpOp } | { k: "num"; v: number } | { k: "id"; v: string };

function tokenize(src: string): Tok[] | string {
	const out: Tok[] = [];
	const re = /\s*(?:(\()|(\))|(==|!=|>=|<=|>|<)|(!)|(&)|(\|)|(-?\d+)|([a-z][a-z0-9_.]*))/y;
	let pos = 0;
	while (pos < src.length) {
		if (/^\s*$/.test(src.slice(pos))) break;
		re.lastIndex = pos;
		const m = re.exec(src);
		if (!m) return `条件式に解釈できない文字があります: ${src.slice(pos).trim().slice(0, 12)}`;
		pos = re.lastIndex;
		if (m[1]) out.push({ k: "(" });
		else if (m[2]) out.push({ k: ")" });
		else if (m[3]) out.push({ k: "op", v: m[3] as CmpOp });
		else if (m[4]) out.push({ k: "!" });
		else if (m[5]) out.push({ k: "&" });
		else if (m[6]) out.push({ k: "|" });
		else if (m[7]) out.push({ k: "num", v: Number(m[7]) });
		else out.push({ k: "id", v: m[8]! });
	}
	return out;
}

/** Parse a condition like `flag.a & !flag.b | flag.n >= 3`. Returns the expression or an error message. */
export function parseExpr(src: string): Expr | string {
	const toks = tokenize(src);
	if (typeof toks === "string") return toks;
	let i = 0;
	let err: string | null = null;
	const fail = (m: string): Expr => { err ??= m; return { k: "var", name: "" }; };

	const atom = (depth: number): Expr => {
		const t = toks[i++];
		if (!t) return fail("条件式が途中で終わっています");
		if (t.k === "!") return { k: "not", e: atom(depth) };
		if (t.k === "(") {
			if (depth >= SCN_LIMITS.parens) return fail(`括弧は ${SCN_LIMITS.parens} 重までです`);
			const e = or(depth + 1);
			if (toks[i]?.k !== ")") return fail("閉じ括弧がありません");
			i++;
			return e;
		}
		if (t.k !== "id") return fail("フラグ名(flag.名前)が必要です");
		let name: string;
		if (t.v.startsWith("flag.")) {
			name = t.v.slice(5);
			if (!ID.test(name)) return fail(`フラグ名が不正です: ${t.v}`);
		} else if (SYS.test(t.v)) name = t.v;
		else return fail(`未知の参照です: ${t.v}(flag.名前 または sys.boss.階_x_y)`);
		const op = toks[i];
		if (op?.k === "op") {
			if (name.startsWith("sys.")) return fail("システム値は比較できません");
			const n = toks[i + 1];
			if (n?.k !== "num") return fail("比較の右側には整数が必要です");
			i += 2;
			return { k: "cmp", name, op: op.v, n: n.v };
		}
		return { k: "var", name };
	};
	const and = (d: number): Expr => {
		let l = atom(d);
		while (toks[i]?.k === "&") { i++; l = { k: "and", a: l, b: atom(d) }; }
		return l;
	};
	const or = (d: number): Expr => {
		let l = and(d);
		while (toks[i]?.k === "|") { i++; l = { k: "or", a: l, b: and(d) }; }
		return l;
	};
	const e = or(0);
	if (!err && i < toks.length) err = "条件式の後ろに余計な文字があります";
	return err ?? e;
}

export interface FlagEnv {
	/** flag value (0 when unset) or a system value like "sys.boss.0_4_4" */
	get(name: string): number;
	set(name: string, value: number): void;
}

export function evalExpr(e: Expr, env: Pick<FlagEnv, "get">): boolean {
	switch (e.k) {
		case "var": return env.get(e.name) !== 0;
		case "not": return !evalExpr(e.e, env);
		case "and": return evalExpr(e.a, env) && evalExpr(e.b, env);
		case "or": return evalExpr(e.a, env) || evalExpr(e.b, env);
		case "cmp": {
			const v = env.get(e.name);
			return e.op === "==" ? v === e.n : e.op === "!=" ? v !== e.n : e.op === "<" ? v < e.n : e.op === "<=" ? v <= e.n : e.op === ">" ? v > e.n : v >= e.n;
		}
	}
}

function exprNames(e: Expr, out: Set<string>) {
	if (e.k === "var" || e.k === "cmp") { if (!e.name.startsWith("sys.")) out.add(e.name); }
	else if (e.k === "not") exprNames(e.e, out);
	else { exprNames(e.a, out); exprNames(e.b, out); }
}

// ---- parser -------------------------------------------------------------------------

const stripComment = (s: string) => s.replace(/\\#/g, "\u0001").replace(/(^|\s)#.*$/, "").replace(/\u0001/g, "#");
const unescape = (s: string) => s.replace(/\\n/g, "\n");
const len = (s: string) => [...s].length;

export interface ParseResult {
	scenario: Scenario;
	errors: string[];
}

/** Parse .scn text. Always returns a (possibly partial) scenario plus every error found. */
export function parseScenario(text: string): ParseResult {
	const scenario: Scenario = { scenes: {} };
	const errors: string[] = [];
	const err = (line: number, m: string) => { if (errors.length < 60) errors.push(`${line}行目: ${m}`); };
	if (utf8Length(text) > SCN_LIMITS.bytes) {
		return { scenario, errors: [`ファイルが大きすぎます(最大 ${SCN_LIMITS.bytes / 1024}KB)`] };
	}

	let scene: Scene | null = null;
	/** open `if` blocks, innermost last */
	let blocks: { node: Extract<Node, { t: "if" }>; inElse: boolean }[] = [];
	let choice: Extract<Node, { t: "choice" }> | null = null;
	let sceneNodes = 0;

	const target = (): Node[] => {
		const b = blocks[blocks.length - 1];
		return b ? (b.inElse ? b.node.else : b.node.then) : scene!.body;
	};
	const closeChoice = (line: number) => {
		if (choice && (choice.options.length < 2 || choice.options.length > 4)) err(choice.line, "選択肢は 2〜4 個にしてください");
		choice = null;
		void line;
	};
	const add = (n: Node) => {
		if (++sceneNodes > SCN_LIMITS.nodesPerScene) { if (sceneNodes === SCN_LIMITS.nodesPerScene + 1) err(n.line, `1シーンの命令は ${SCN_LIMITS.nodesPerScene} 個までです`); return; }
		target().push(n);
	};
	const nameOf = (line: number, s: string): string | null => {
		if (ID.test(s)) return s;
		err(line, `フラグ名は英小文字・数字・_ で、英小文字から始めてください(${s || "空"})`);
		return null;
	};
	const textOf = (line: number, raw: string): string | null => {
		const t = unescape(raw.trim());
		if (t === "") { err(line, "テキストが空です"); return null; }
		if (len(t) > SCN_LIMITS.text) { err(line, `テキストは ${SCN_LIMITS.text} 文字までです`); return null; }
		return t;
	};

	text.split(/\r?\n/).forEach((raw, idx) => {
		const line = idx + 1;
		const s = stripComment(raw).trim();
		if (s === "") return;

		if (s.startsWith("|")) {
			if (!choice) return err(line, "選択肢(|)は choice の直後にだけ書けます");
			const m = /^\|\s*(.+?)\s*->\s*(\S+)\s*$/.exec(s);
			if (!m) return err(line, "選択肢は「| 文言 -> シーンID」の形で書きます");
			const label = textOf(line, m[1]!);
			if (m[2] !== "end" && !isSceneId(m[2]!)) return err(line, `飛び先が不正です: ${m[2]}`);
			if (label && choice.options.length < 4) choice.options.push({ label, goto: m[2]! });
			else if (label) err(line, "選択肢は 4 個までです");
			return;
		}
		if (choice) closeChoice(line);

		const m = /^(\S+)\s*(.*)$/.exec(s)!;
		const cmd = m[1]!, arg = m[2]!;

		if (cmd === "@scene") {
			if (scene) err(line, `シーン "${scene.id}" に @end がありません`);
			scene = null; blocks = []; sceneNodes = 0;
			if (!isSceneId(arg)) return err(line, `シーンIDは英小文字・数字・_ で英小文字から始め、end は使えません(${arg || "空"})`);
			if (scenario.scenes[arg]) return err(line, `シーン "${arg}" が重複しています`);
			if (Object.keys(scenario.scenes).length >= SCN_LIMITS.scenes) return err(line, `シーンは ${SCN_LIMITS.scenes} 個までです`);
			scene = { id: arg, once: false, when: null, body: [], line };
			scenario.scenes[arg] = scene;
			return;
		}
		if (!scene) return err(line, cmd === "@end" ? "@end に対応する @scene がありません" : "シーンの外に命令があります(先に @scene を書いてください)");
		if (cmd === "@end") {
			if (blocks.length) err(line, "if が end で閉じられていません");
			scene = null; blocks = [];
			return;
		}
		if (cmd === "@once" || cmd === "@when") {
			if (blocks.length) return err(line, `${cmd} は if の外に書いてください`);
			if (cmd === "@once") scene.once = true;
			else {
				const e = parseExpr(arg);
				if (typeof e === "string") err(line, e); else scene.when = e;
			}
			return;
		}

		switch (cmd) {
			case "msg": case "mono": {
				const t = textOf(line, arg);
				if (t) add({ t: cmd, text: t, line });
				return;
			}
			case "say": {
				const k = /^([^:：]+?)\s*[:：]\s*(.*)$/.exec(arg);
				if (!k) return err(line, "say は「say 話者: テキスト」の形で書きます");
				const [who, face] = k[1]!.split("|").map((x) => x.trim());
				if (!who || len(who) > SCN_LIMITS.speaker) return err(line, `話者名は 1〜${SCN_LIMITS.speaker} 文字にしてください`);
				const t = textOf(line, k[2]!);
				if (t) add({ t: "say", who, ...(face ? { face } : {}), text: t, line });
				return;
			}
			case "set": case "clear": {
				const n = nameOf(line, arg);
				if (n) add({ t: "flag", name: n, value: cmd === "set", line });
				return;
			}
			case "add": case "sub": case "let": {
				const k = /^(\S+)\s+(-?\d+)$/.exec(arg);
				if (!k) return err(line, `${cmd} は「${cmd} フラグ名 整数」の形で書きます`);
				const n = nameOf(line, k[1]!);
				const v = Number(k[2]);
				if (Math.abs(v) > SCN_LIMITS.number) return err(line, `数値は ±${SCN_LIMITS.number} までです`);
				if (n) add({ t: "num", op: cmd, name: n, n: v, line });
				return;
			}
			case "if": {
				if (blocks.length >= SCN_LIMITS.nest) return err(line, `if のネストは ${SCN_LIMITS.nest} 段までです`);
				const e = parseExpr(arg);
				if (typeof e === "string") return err(line, e);
				const node: Extract<Node, { t: "if" }> = { t: "if", cond: e, then: [], else: [], line };
				add(node);
				blocks.push({ node, inElse: false });
				return;
			}
			case "else": {
				const b = blocks[blocks.length - 1];
				if (!b) return err(line, "else に対応する if がありません");
				if (b.inElse) return err(line, "else が重複しています");
				b.inElse = true;
				return;
			}
			case "end":
				if (!blocks.pop()) err(line, "end に対応する if がありません(シーンの終わりは @end)");
				return;
			case "choice": {
				const t = textOf(line, arg);
				if (!t) return;
				const node: Extract<Node, { t: "choice" }> = { t: "choice", prompt: t, options: [], line };
				add(node);
				choice = node;
				return;
			}
			case "goto":
				if (!isSceneId(arg)) return err(line, `飛び先のシーンIDが不正です: ${arg || "空"}`);
				return add({ t: "goto", scene: arg, line });
			case "wait": {
				const v = Number(arg);
				if (!(v >= SCN_LIMITS.waitMin && v <= SCN_LIMITS.waitMax)) return err(line, `wait は ${SCN_LIMITS.waitMin}〜${SCN_LIMITS.waitMax} 秒で指定してください`);
				return add({ t: "wait", sec: v, line });
			}
			default:
				return err(line, `未知の命令です: ${cmd}`);
		}
	});
	if (choice) closeChoice(0);
	if (scene) err((scene as Scene).line, `シーン "${(scene as Scene).id}" に @end がありません`);
	return { scenario, errors };
}

// ---- validation ----------------------------------------------------------------------

function walk(nodes: Node[], fn: (n: Node) => void) {
	for (const n of nodes) {
		fn(n);
		if (n.t === "if") { walk(n.then, fn); walk(n.else, fn); }
	}
}

export interface ScenarioReport {
	scenario: Scenario;
	errors: string[];
	warnings: string[];
	sceneIds: string[];
}

/**
 * Parse and check references. `referenced` lists scene ids used from outside the text
 * (cell events, floor onEnter), so unused scenes can be flagged.
 */
export function validateScenario(text: string, referenced: Iterable<string> = []): ScenarioReport {
	const { scenario, errors } = parseScenario(text);
	const warnings: string[] = [];
	const scenes = Object.values(scenario.scenes);
	const ids = new Set(Object.keys(scenario.scenes));
	const used = new Set<string>(referenced);
	const written = new Set<string>(), read = new Set<string>();
	const silentGotos = new Map<string, string[]>();

	for (const sc of scenes) {
		if (sc.when) exprNames(sc.when, read);
		let interactive = false;
		const gotos: string[] = [];
		walk(sc.body, (n) => {
			if (n.t === "goto") { gotos.push(n.scene); used.add(n.scene); if (!ids.has(n.scene)) errors.push(`${n.line}行目: シーン "${n.scene}" がありません`); }
			else if (n.t === "choice") {
				interactive = true;
				for (const o of n.options) if (o.goto !== "end") { used.add(o.goto); if (!ids.has(o.goto)) errors.push(`${n.line}行目: 選択肢の飛び先 "${o.goto}" がありません`); }
			} else if (n.t === "msg" || n.t === "say" || n.t === "mono" || n.t === "wait") interactive = true;
			else if (n.t === "flag" || n.t === "num") written.add(n.name);
			else if (n.t === "if") exprNames(n.cond, read);
		});
		if (!interactive) silentGotos.set(sc.id, gotos);
	}
	if (written.size + [...read].filter((n) => !written.has(n)).length > SCN_LIMITS.flags) errors.push(`フラグは ${SCN_LIMITS.flags} 個までです`);

	// a loop of scenes that never shows anything would spin forever
	const state = new Map<string, 1 | 2>();
	const dfs = (id: string, path: string[]): string[] | null => {
		if (state.get(id) === 1) return [...path.slice(path.indexOf(id)), id];
		if (state.get(id) === 2) return null;
		state.set(id, 1);
		for (const g of silentGotos.get(id) ?? []) {
			if (!silentGotos.has(g)) continue;
			const c = dfs(g, [...path, id]);
			if (c) return c;
		}
		state.set(id, 2);
		return null;
	};
	for (const id of silentGotos.keys()) {
		const c = dfs(id, []);
		if (c) { errors.push(`何も表示せずに goto で循環しています: ${c.join(" → ")}`); break; }
	}

	for (const sc of scenes) if (!used.has(sc.id)) warnings.push(`シーン "${sc.id}" はどこからも呼ばれていません`);
	for (const n of read) if (!written.has(n)) warnings.push(`フラグ "${n}" は読まれていますが、どのシーンでも設定されません`);
	return { scenario, errors, warnings, sceneIds: [...ids] };
}

// ---- runner --------------------------------------------------------------------------

export type Step =
	| { t: "msg" | "mono"; text: string }
	| { t: "say"; who: string; face?: string; text: string }
	| { t: "wait"; sec: number };

export interface Pending {
	prompt: string;
	options: ChoiceOption[];
}
export interface RunResult {
	steps: Step[];
	/** present when the run stopped at a choice */
	pending: Pending | null;
	/** true when the run was cut off by the instruction budget */
	truncated: boolean;
}

const clampNum = (v: number) => Math.max(-SCN_LIMITS.number, Math.min(SCN_LIMITS.number, v));

/** Whether a scene may start now. `seen` is whether a once-scene was already played. */
export function canStart(scene: Scene, env: Pick<FlagEnv, "get">, seen: boolean): boolean {
	if (scene.once && seen) return false;
	return !scene.when || evalExpr(scene.when, env);
}

/**
 * Run from the start of a scene until the next choice or the end. Flag changes are applied to
 * `env` as they are reached. `goto` never returns to the caller.
 */
export function runScene(sc: Scenario, sceneId: string, env: FlagEnv): RunResult {
	const steps: Step[] = [];
	const first = sc.scenes[sceneId];
	if (!first) return { steps, pending: null, truncated: false };
	let stack: { nodes: Node[]; i: number }[] = [{ nodes: first.body, i: 0 }];
	let budget = SCN_LIMITS.runBudget;
	while (stack.length) {
		const f = stack[stack.length - 1]!;
		if (f.i >= f.nodes.length) { stack.pop(); continue; }
		const n = f.nodes[f.i++]!;
		if (--budget < 0) return { steps, pending: null, truncated: true };
		switch (n.t) {
			case "msg": case "mono": steps.push({ t: n.t, text: n.text }); break;
			case "say": steps.push({ t: "say", who: n.who, ...(n.face ? { face: n.face } : {}), text: n.text }); break;
			case "wait": steps.push({ t: "wait", sec: n.sec }); break;
			case "flag": env.set(n.name, n.value ? 1 : 0); break;
			case "num": {
				const cur = env.get(n.name);
				env.set(n.name, clampNum(n.op === "add" ? cur + n.n : n.op === "sub" ? cur - n.n : n.n));
				break;
			}
			case "if": stack.push({ nodes: evalExpr(n.cond, env) ? n.then : n.else, i: 0 }); break;
			case "goto": {
				const t = sc.scenes[n.scene];
				stack = t ? [{ nodes: t.body, i: 0 }] : [];
				break;
			}
			case "choice":
				return { steps, pending: { prompt: n.prompt, options: n.options.map((o) => ({ ...o })) }, truncated: false };
		}
	}
	return { steps, pending: null, truncated: false };
}

/** Continue after the player picked option `index` of a pending choice. */
export function runChoice(sc: Scenario, pending: Pending, index: number, env: FlagEnv): RunResult | null {
	const o = pending.options[index];
	if (!o) return null;
	return o.goto === "end" ? { steps: [], pending: null, truncated: false } : runScene(sc, o.goto, env);
}

/** A tiny in-memory FlagEnv, handy for previews and tests. */
export function memoryEnv(initial: Record<string, number> = {}, sys: Record<string, number> = {}): FlagEnv & { flags: Record<string, number> } {
	const flags = { ...initial };
	return {
		flags,
		get: (name) => (name.startsWith("sys.") ? sys[name] ?? 0 : flags[name] ?? 0),
		set: (name, v) => { if (v === 0) delete flags[name]; else flags[name] = v; },
	};
}

/** For each flag: which scenes write it and which read it (conditions only). Used by the editor's flag table. */
export function flagUsage(sc: Scenario): Record<string, { sets: string[]; reads: string[] }> {
	const out: Record<string, { sets: Set<string>; reads: Set<string> }> = {};
	const slot = (n: string) => (out[n] ??= { sets: new Set(), reads: new Set() });
	for (const s of Object.values(sc.scenes)) {
		if (s.when) { const r = new Set<string>(); exprNames(s.when, r); r.forEach((n) => slot(n).reads.add(s.id)); }
		walk(s.body, (n) => {
			if (n.t === "flag" || n.t === "num") slot(n.name).sets.add(s.id);
			else if (n.t === "if") { const r = new Set<string>(); exprNames(n.cond, r); r.forEach((x) => slot(x).reads.add(s.id)); }
		});
	}
	return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, { sets: [...v.sets], reads: [...v.reads] }]));
}
