import {
	CellType, addFloor, getCell, hitTest, isEdgeEditable, openDirs, paintCell, placeStairs, regenerateFloor, removeFloor,
	removeStairs, resizeDungeonFloor, sanitizeDungeon, setEdgeChecked, setEntrance, entranceOf, toggleEdge, validateDungeon, EdgeType,
	fillRoom, isPassableCell, LIMITS, MONSTERS, EVENT_NAMES, EVENT_TYPES, MAX_TABLE_ENTRIES, MAX_ENCOUNTER_RATE, ENCOUNTER_RATE,
	clearEvent, setEncounter, setEvent, eventKey, validateScenario, runScene, runChoice, memoryEnv, flagUsage, type Pending, type Step, type CellEvent, type Dir, type Dungeon,
} from "@dungeon/shared";
import * as api from "./api";
import { draw, computeView, type Overlay, type View } from "./canvas";
import { h } from "./dom";

type Tool = "floor" | "wall" | "room" | "chest" | "down" | "up" | "start" | "erase" | "event";
const TOOLS: { id: Tool; label: string; key: string; hint: string }[] = [
	{ id: "floor", label: "床", key: "1", hint: "セルをクリック/ドラッグして床を作る(周囲の壁は自動)" },
	{ id: "wall", label: "壁", key: "2", hint: "セルの境界をクリックして壁⇄通路を切替。境界に沿ってドラッグで連続設定" },
	{ id: "room", label: "部屋", key: "3", hint: "ドラッグした矩形を、内部が通路・外周が壁の部屋にする" },
	{ id: "chest", label: "宝箱", key: "4", hint: "セルをクリックで宝箱を置く/外す" },
	{ id: "down", label: "階段 ▼ 下り", key: "5", hint: "クリックで置く(次の階に対の上り階段を自動作成)。もう一度クリックで撤去" },
	{ id: "up", label: "階段 ▲ 上り", key: "6", hint: "クリックで置く(前の階に対の下り階段を自動作成)。もう一度クリックで撤去" },
	{ id: "start", label: "出入り口", key: "7", hint: "1階の最外周のセルをクリックして、地上との出入り口(開始位置)を置く。角のセルは再クリックで扉の面を切替" },
	{ id: "event", label: "イベント", key: "9", hint: "右の「イベント設定」で種類を選び、床のセルをクリックで配置。同じ内容のセルをもう一度クリックで撤去" },
	{ id: "erase", label: "消しゴム", key: "8", hint: "セル → 消去(VOID)、境界 → 壁を取り除く" },
];

const MAX_UNDO = 60;

interface Stroke {
	snapshot: Dungeon;
	changed: boolean;
	edgeVal?: EdgeType;
	roomStart?: { x: number; y: number };
}

export class Editor {
	private d!: Dungeon;
	private revision = 0;
	private published: number | null = null;
	private fi = 0;
	private tool: Tool = "floor";
	private dirty = false;
	private undo: Dungeon[] = [];
	private redo: Dungeon[] = [];
	private stroke: Stroke | null = null;
	private ov: Overlay = {};
	private view: View = { size: 20, ox: 0, oy: 0 };
	private busy = false;
	private raf = 0;

	private root!: HTMLElement;
	private canvas!: HTMLCanvasElement;
	private els!: Record<string, HTMLElement>;
	private cleanup: (() => void)[] = [];

	constructor(private id: string, private onExit: () => void) {}

	async mount(root: HTMLElement) {
		this.root = root;
		const res = await api.load(this.id);
		this.d = res.dungeon;
		this.revision = res.dungeon.revision;
		this.published = res.publishedRevision;
		this.build();
		// drafts made before the entrance rule: move the start point to the outer wall
		const first = this.d.floors[0];
		const entrance = first ? entranceOf(first, this.d.startPoint) : null;
		const sp = this.d.startPoint;
		if (entrance && (entrance.floor !== sp.floor || entrance.x !== sp.x || entrance.y !== sp.y || entrance.dir !== sp.dir)) {
			this.d.startPoint = entrance;
			this.dirty = true;
			this.msg("開始位置を1階の外周の出入り口に移しました。保存・公開すると反映されます", "warnmsg");
		}
		this.refresh();
	}

	unmount() {
		this.cleanup.forEach((f) => f());
		cancelAnimationFrame(this.raf);
	}

	get hasUnsaved() {
		return this.dirty;
	}

	// ---- UI skeleton --------------------------------------------------------
	private build() {
		const on = <T extends EventTarget>(t: T, ev: string, fn: (e: any) => void, opt?: AddEventListenerOptions) => {
			t.addEventListener(ev, fn, opt);
			this.cleanup.push(() => t.removeEventListener(ev, fn, opt));
		};

		const name = h("input", { type: "text", class: "name", maxLength: 100, value: this.d.name, onInput: () => this.markDirty() });
		const status = h("span", { class: "status" });
		const undoBtn = h("button", { onClick: () => this.doUndo() }, "元に戻す");
		const redoBtn = h("button", { onClick: () => this.doRedo() }, "やり直す");
		const saveBtn = h("button", { class: "primary", onClick: () => void this.save() }, "保存");
		const pubBtn = h("button", { onClick: () => void this.publish() }, "公開");
		const unpubBtn = h("button", { class: "danger", onClick: () => void this.unpublish() }, "公開停止");
		const backBtn = h("button", { onClick: () => this.onExit() }, "← 一覧");

		const toolBtns = new Map<Tool, HTMLButtonElement>();
		const left = h("div", { class: "side" }, h("h3", {}, "ツール"));
		for (const t of TOOLS) {
			const b = h("button", { class: "tool", title: t.hint, onClick: () => this.setTool(t.id) }, h("span", {}, t.label), h("kbd", {}, t.key));
			toolBtns.set(t.id, b);
			left.append(b);
		}
		const hint = h("div", { class: "hint" });
		left.append(h("h3", {}, "説明"), hint);

		const tabs = h("div", { class: "tabs" });
		this.canvas = h("canvas", {});
		const center = h("div", { class: "center" }, tabs, h("div", { class: "canvas-wrap" }, this.canvas));

		const wIn = h("input", { type: "number", min: LIMITS.minSize, max: LIMITS.maxSize });
		const hIn = h("input", { type: "number", min: LIMITS.minSize, max: LIMITS.maxSize });
		const seedIn = h("input", { type: "number", min: 0, value: String(Math.floor(Math.random() * 100000)) });
		const stairsChk = h("input", { type: "checkbox", checked: true });
		const evForm = h("div", { class: "evform" });
		const enterBox = h("div", { class: "evform" });
		const encBox = h("div", { class: "evform" });
		const msgs = h("div", { class: "msgs" });
		const checks = h("div", { class: "msgs" });
		const right = h(
			"div",
			{ class: "side right" },
			h("h3", {}, "この階のサイズ"),
			h("div", { class: "row" }, wIn, "×", hIn, h("button", { onClick: () => this.resize(Number(wIn.value), Number(hIn.value)) }, "変更")),
			h("div", { class: "hint" }, "左上基準で拡大/縮小します。縮小で外れた部分は失われます。"),
			h("h3", {}, "自動生成"),
			h("div", { class: "row" }, "シード", seedIn, h("button", { onClick: () => this.generate(Number(seedIn.value), stairsChk.checked) }, "この階を生成")),
			h("label", { class: "row" }, stairsChk, "階段も配置"),
			h("div", { class: "hint" }, "この階の内容を迷路で置き換えます(元に戻せます)。"),
			h("h3", {}, "イベント設定"),
			evForm,
			h("h3", {}, "この階の敵出現"),
			encBox,
			h("h3", {}, "階に入った時のシナリオ"),
			enterBox,
			h("h3", {}, "階の操作"),
			h("div", { class: "row" }, h("button", { onClick: () => this.addFloor() }, "階を追加"), h("button", { class: "danger", onClick: () => this.deleteFloor() }, "この階を削除")),
			h("h3", {}, "メッセージ"),
			msgs,
			h("h3", {}, "公開前チェック"),
			checks,
		);

		const mapMain = h("div", { class: "main" }, left, center, right);
		const modeMap = h("button", { class: "tool tab active", onClick: () => this.setMode("map") }, "マップ");
		const modeScn = h("button", { class: "tool tab", onClick: () => this.setMode("scenario") }, "シナリオ");
		const scnMain = this.buildScenarioPane();
		scnMain.hidden = true;
		this.root.replaceChildren(
			h("div", { class: "screen" },
				h("div", { class: "topbar" }, backBtn, name, h("span", { class: "modes" }, modeMap, modeScn), status, h("span", { class: "grow" }), undoBtn, redoBtn, saveBtn, pubBtn, unpubBtn),
				mapMain,
				scnMain,
			),
		);
		this.els = { mapMain, scnMain, modeMap, modeScn, enterBox, ...this.scn } as typeof this.els;
		this.els = { ...this.els, evForm, encBox, name, status, undoBtn, redoBtn, saveBtn, pubBtn, unpubBtn, tabs, wIn, hIn, msgs, checks, hint, ...Object.fromEntries([...toolBtns].map(([k, v]) => [`tool-${k}`, v])) };

		on(this.canvas, "mousedown", (e) => this.onDown(e));
		on(window, "mousemove", (e) => this.onMove(e));
		on(window, "mouseup", () => this.onUp());
		on(this.canvas, "mouseleave", () => { if (!this.stroke) { this.ov = {}; this.schedule(); } });
		on(this.canvas, "contextmenu", (e) => e.preventDefault());
		on(window, "resize", () => this.schedule());
		on(window, "keydown", (e) => this.onKey(e));
		on(window, "beforeunload", (e) => { if (this.dirty) { e.preventDefault(); e.returnValue = ""; } });
	}

	private setTool(t: Tool) {
		this.tool = t;
		this.refresh();
	}

	// ---- rendering ----------------------------------------------------------
	private schedule() {
		if (this.raf) return;
		this.raf = requestAnimationFrame(() => {
			this.raf = 0;
			const f = this.d.floors[this.fi]!;
			this.view = computeView(f, this.canvas.clientWidth, this.canvas.clientHeight);
			draw(this.canvas, this.d, this.fi, this.view, this.ov);
		});
	}

	/** Update everything that depends on the dungeon (not per-frame). */
	private refresh() {
		this.fi = Math.min(this.fi, this.d.floors.length - 1);
		const f = this.d.floors[this.fi]!;
		for (const t of TOOLS) this.els[`tool-${t.id}`]!.classList.toggle("active", t.id === this.tool);
		this.els.hint!.textContent = TOOLS.find((t) => t.id === this.tool)!.hint;
		(this.els.wIn as HTMLInputElement).value = String(f.width);
		(this.els.hIn as HTMLInputElement).value = String(f.height);

		this.els.tabs!.replaceChildren(
			...this.d.floors.map((fl) => h("button", { class: `tab${fl.index === this.fi ? " active" : ""}`, onClick: () => { this.fi = fl.index; this.refresh(); } }, `${fl.index + 1}F`)),
		);

		(this.els.undoBtn as HTMLButtonElement).disabled = this.undo.length === 0 || this.busy;
		(this.els.redoBtn as HTMLButtonElement).disabled = this.redo.length === 0 || this.busy;
		(this.els.saveBtn as HTMLButtonElement).disabled = !this.dirty || this.busy;
		(this.els.pubBtn as HTMLButtonElement).disabled = this.busy;
		(this.els.unpubBtn as HTMLButtonElement).hidden = this.published === null;

		const pub = this.published === null ? "未公開" : !this.dirty && this.published === this.revision ? "公開中(最新)" : `公開中: r${this.published}(未反映の変更あり)`;
		this.els.status!.textContent = `r${this.revision} ・ ${pub}${this.dirty ? " ・ ● 未保存" : ""}`;
		this.els.status!.classList.toggle("dirty", this.dirty);

		const errs = validateDungeon(this.d, { forPublish: true });
		this.els.checks!.replaceChildren(
			...(errs.length === 0
				? [h("div", { class: "okmsg" }, "問題ありません")]
				: errs.slice(0, 10).map((m) => h("div", { class: "warnmsg" }, m)).concat(errs.length > 10 ? [h("div", { class: "hint" }, `ほか ${errs.length - 10} 件`)] : [])),
		);
		this.renderEventForm();
		this.renderEncounter();
		this.renderEnter();
		this.renderScenario();
		this.schedule();
	}

	// ---- event palette ------------------------------------------------------
	private evType: CellEvent["type"] = "message";
	private evVals = {
		text: "", amount: 3, floor: 1, x: 0, y: 0, scene: "",
		boss: [{ monsterId: "orc", count: 2 }] as { monsterId: string; count: number }[],
	};

	private currentEvent(): CellEvent {
		const v = this.evVals;
		const to = { floor: v.floor - 1, x: v.x, y: v.y };
		switch (this.evType) {
			case "message": return { type: "message", text: v.text };
			case "damage": return { type: "damage", amount: v.amount };
			case "teleport": return { type: "teleport", to };
			case "pit": return { type: "pit", to, amount: v.amount };
			case "spinner": return { type: "spinner" };
			case "scenario": return { type: "scenario", scene: v.scene || this.sceneIds()[0] || "" };
			case "boss": return { type: "boss", monsters: v.boss.map((m) => ({ ...m })), ...(v.text ? { text: v.text } : {}) };
		}
	}

	private renderEventForm() {
		if (this.tool !== "event") {
			this.els.evForm!.replaceChildren(h("div", { class: "hint" }, "ツール「イベント」(9)を選ぶと設定できます。"));
			return;
		}
		const v = this.evVals;
		const num = (key: "amount" | "floor" | "x" | "y", min: number, max: number, label: string) =>
			h("label", { class: "row" }, label, h("input", { type: "number", min, max, value: String(v[key]), onChange: (e: Event) => { v[key] = Number((e.target as HTMLInputElement).value); } }));
		const type = h("select", { onChange: (e: Event) => { this.evType = (e.target as HTMLSelectElement).value as CellEvent["type"]; this.renderEventForm(); } },
			...EVENT_TYPES.map((t) => h("option", { value: t, selected: t === this.evType }, EVENT_NAMES[t])));
		const text = h("input", { type: "text", maxLength: 120, value: v.text, placeholder: this.evType === "boss" ? "戦闘前の一言(任意)" : "表示するメッセージ", onInput: (e: Event) => { v.text = (e.target as HTMLInputElement).value; } });
		const rows: HTMLElement[] = [type];
		if (this.evType === "message" || this.evType === "boss") rows.push(text);
		if (this.evType === "scenario") {
			const ids = this.sceneIds();
			if (ids.length === 0) rows.push(h("div", { class: "warnmsg" }, "先に「シナリオ」画面でシーンを作ってください。"));
			else {
				if (!ids.includes(v.scene)) v.scene = ids[0]!;
				rows.push(h("select", { onChange: (e: Event) => { v.scene = (e.target as HTMLSelectElement).value; } }, ...ids.map((id) => h("option", { value: id, selected: id === v.scene }, id))));
			}
		}
		if (this.evType === "damage" || this.evType === "pit") rows.push(num("amount", this.evType === "pit" ? 0 : 1, 30, "ダメージ(全員)"));
		if (this.evType === "teleport" || this.evType === "pit") {
			rows.push(num("floor", 1, this.d.floors.length, "行き先の階"), num("x", 0, 63, "X"), num("y", 0, 63, "Y"));
			rows.push(h("div", { class: "hint" }, "行き先は通常の床にしてください(公開前チェックで確認されます)。"));
		}
		if (this.evType === "boss") {
			v.boss.forEach((m, i) => rows.push(h("div", { class: "row" },
				h("select", { onChange: (e: Event) => { m.monsterId = (e.target as HTMLSelectElement).value; } },
					...Object.values(MONSTERS).map((d) => h("option", { value: d.id, selected: d.id === m.monsterId }, d.name))),
				"×", h("input", { type: "number", min: 1, max: 9, value: String(m.count), onChange: (e: Event) => { m.count = Number((e.target as HTMLInputElement).value); } }),
				v.boss.length > 1 && h("button", { onClick: () => { v.boss.splice(i, 1); this.renderEventForm(); } }, "−"),
			)));
			if (v.boss.length < 3) rows.push(h("button", { onClick: () => { v.boss.push({ monsterId: "slime", count: 1 }); this.renderEventForm(); } }, "グループを追加"));
			rows.push(h("div", { class: "hint" }, "ボス戦はプレイヤーごとに一度だけ発生し、勝つと再発しません。"));
		}
		this.els.evForm!.replaceChildren(...rows);
	}

	private placeEvent(x: number, y: number): boolean {
		const f = this.d.floors[this.fi]!;
		const ev = this.currentEvent();
		const cur = f.events?.[eventKey(x, y)];
		if (cur && JSON.stringify(cur) === JSON.stringify(ev)) return clearEvent(this.d, this.fi, x, y);
		const err = setEvent(this.d, this.fi, x, y, ev);
		if (err) { this.msg(err, "err"); return false; }
		return true;
	}

	// ---- encounter table ------------------------------------------------------
	private renderEncounter() {
		const f = this.d.floors[this.fi]!;
		const cfg = f.encounter;
		const apply = (next: typeof cfg | null) => this.edit(() => setEncounter(this.d, this.fi, next ?? null));
		if (!cfg) {
			this.els.encBox!.replaceChildren(
				h("div", { class: "hint" }, `標準設定(階の深さに応じた敵、1歩あたり ${Math.round(ENCOUNTER_RATE * 100)}%)です。`),
				h("button", { onClick: () => apply({ rate: ENCOUNTER_RATE, table: [{ monsterId: "slime", weight: 10 }] }) }, "この階だけ個別に設定"),
			);
			return;
		}
		const set = (fn: (c: NonNullable<typeof cfg>) => void) => { const c = structuredClone(cfg); fn(c); apply(c); };
		const rate = h("input", { type: "number", min: 0, max: MAX_ENCOUNTER_RATE * 100, step: 1, value: String(Math.round(cfg.rate * 100)),
			onChange: (e: Event) => set((c) => { c.rate = Math.max(0, Math.min(MAX_ENCOUNTER_RATE, Number((e.target as HTMLInputElement).value) / 100)); }) });
		const items: (HTMLElement | false)[] = [
			h("label", { class: "row" }, "1歩あたり", rate, "%"),
			...cfg.table.map((en, i) => h("div", { class: "row" },
				h("select", { onChange: (e: Event) => set((c) => { c.table[i]!.monsterId = (e.target as HTMLSelectElement).value; }) },
					...Object.values(MONSTERS).map((d) => h("option", { value: d.id, selected: d.id === en.monsterId }, d.name))),
				"重み", h("input", { type: "number", min: 1, max: 100, value: String(en.weight), onChange: (e: Event) => set((c) => { c.table[i]!.weight = Number((e.target as HTMLInputElement).value); }) }),
				h("button", { onClick: () => set((c) => { c.table.splice(i, 1); }) }, "−"),
			)),
			cfg.table.length < MAX_TABLE_ENTRIES && h("button", { onClick: () => set((c) => {
				const used = new Set(c.table.map((t) => t.monsterId));
				const next = Object.keys(MONSTERS).find((id) => !used.has(id));
				if (next) c.table.push({ monsterId: next, weight: 10 });
			}) }, "敵を追加"),
			cfg.table.length === 0 && h("div", { class: "warnmsg" }, "表が空なので、この階では戦闘が起きません。"),
			h("button", { onClick: () => apply(null) }, "標準設定に戻す"),
		];
		this.els.encBox!.replaceChildren(...items.filter((n): n is HTMLElement => n !== false));
	}

	private msg(text: string, kind: "err" | "okmsg" | "warnmsg" = "okmsg", extra: string[] = []) {
		this.els.msgs!.replaceChildren(h("div", { class: kind }, text), ...extra.slice(0, 8).map((e) => h("div", { class: "hint" }, e)));
	}

	// ---- editing ------------------------------------------------------------
	private markDirty() {
		this.dirty = true;
		this.refresh();
	}

	private pushUndo(snapshot: Dungeon) {
		this.undo.push(snapshot);
		if (this.undo.length > MAX_UNDO) this.undo.shift();
		this.redo = [];
	}

	/** Run a discrete, undoable edit. */
	private edit(fn: () => string | null | void) {
		const snap = structuredClone(this.d);
		const err = fn();
		if (err) return this.msg(err, "err");
		sanitizeDungeon(this.d);
		this.pushUndo(snap);
		this.markDirty();
	}

	private doUndo() {
		const prev = this.undo.pop();
		if (!prev) return;
		this.redo.push(structuredClone(this.d));
		this.d = prev;
		this.markDirty();
	}
	private doRedo() {
		const next = this.redo.pop();
		if (!next) return;
		this.undo.push(structuredClone(this.d));
		this.d = next;
		this.markDirty();
	}

	private cellAt(e: MouseEvent) {
		const r = this.canvas.getBoundingClientRect();
		const { size, ox, oy } = this.view;
		return { x: (e.clientX - r.left - ox) / size, y: (e.clientY - r.top - oy) / size };
	}

	private onDown(e: MouseEvent) {
		if (e.button !== 0 || this.busy) return;
		const p = this.cellAt(e);
		this.stroke = { snapshot: structuredClone(this.d), changed: false };
		if (this.tool === "room") {
			const f = this.d.floors[this.fi]!;
			const c = { x: Math.max(0, Math.min(f.width - 1, Math.floor(p.x))), y: Math.max(0, Math.min(f.height - 1, Math.floor(p.y))) };
			this.stroke.roomStart = c;
			this.ov = { rect: { x0: c.x, y0: c.y, x1: c.x, y1: c.y } };
			this.schedule();
			return;
		}
		this.apply(p, true);
	}

	private onMove(e: MouseEvent) {
		const p = this.cellAt(e);
		const f = this.d.floors[this.fi]!;
		if (this.stroke?.roomStart) {
			const c = { x: Math.max(0, Math.min(f.width - 1, Math.floor(p.x))), y: Math.max(0, Math.min(f.height - 1, Math.floor(p.y))) };
			this.ov = { rect: { x0: this.stroke.roomStart.x, y0: this.stroke.roomStart.y, x1: c.x, y1: c.y } };
			return this.schedule();
		}
		if (this.stroke) this.apply(p, false);
		const t = hitTest(f, p.x, p.y);
		this.ov = t ? (t.type === "cell" ? { hoverCell: t } : { hoverEdge: t.ref }) : {};
		this.schedule();
	}

	private onUp() {
		const s = this.stroke;
		if (!s) return;
		this.stroke = null;
		if (s.roomStart && this.ov.rect) {
			const r = this.ov.rect;
			this.ov = {};
			fillRoom(this.d.floors[this.fi]!, r.x0, r.y0, r.x1, r.y1);
			s.changed = true;
		}
		if (s.changed) {
			sanitizeDungeon(this.d);
			this.pushUndo(s.snapshot);
			this.markDirty();
		} else {
			this.refresh();
		}
	}

	/** Apply the active tool at a point. `first` = the mouse-down event of the stroke. */
	private apply(p: { x: number; y: number }, first: boolean) {
		const s = this.stroke!;
		const fi = this.fi;
		const f = this.d.floors[fi]!;
		const t = hitTest(f, p.x, p.y, 0.2);
		if (!t) return;
		let changed = false;

		switch (this.tool) {
			case "floor":
				if (t.type === "cell" && getCell(f, t.x, t.y) !== CellType.FLOOR) {
					paintCell(this.d, fi, t.x, t.y, CellType.FLOOR);
					changed = true;
				}
				break;
			case "wall":
				if (t.type === "edge") {
					if (s.edgeVal === undefined) {
						const v = toggleEdge(f, t.ref);
						if (v !== null) { s.edgeVal = v; changed = true; }
					} else changed = setEdgeChecked(f, t.ref, s.edgeVal);
				}
				break;
			case "erase":
				if (t.type === "cell" && f.events?.[eventKey(t.x, t.y)]) {
					changed = clearEvent(this.d, fi, t.x, t.y); // first remove the event, then the cell on a second pass
				} else if (t.type === "cell" && getCell(f, t.x, t.y) !== CellType.VOID) {
					paintCell(this.d, fi, t.x, t.y, CellType.VOID);
					changed = true;
				} else if (t.type === "edge") changed = setEdgeChecked(f, t.ref, EdgeType.OPEN);
				break;
			case "event":
				if (first && t.type === "cell") changed = this.placeEvent(t.x, t.y);
				break;
			case "chest":
				if (first && t.type === "cell") {
					paintCell(this.d, fi, t.x, t.y, getCell(f, t.x, t.y) === CellType.CHEST ? CellType.FLOOR : CellType.CHEST);
					changed = true;
				}
				break;
			case "down":
			case "up":
				if (first && t.type === "cell") {
					const want = this.tool === "down" ? CellType.STAIRS_DOWN : CellType.STAIRS_UP;
					if (getCell(f, t.x, t.y) === want) {
						removeStairs(this.d, fi, t.x, t.y);
						changed = true;
					} else {
						const err = placeStairs(this.d, fi, t.x, t.y, this.tool);
						if (err) this.msg(err, "err");
						else changed = true;
					}
				}
				break;
			case "start":
				if (first && t.type === "cell") {
					const err = setEntrance(this.d, fi, t.x, t.y);
					if (err) this.msg(err, "err");
					else changed = true;
				}
				break;
		}
		if (changed) {
			s.changed = true;
			sanitizeDungeon(this.d);
			this.schedule();
		}
	}

	private addFloor() {
		const f = this.d.floors[this.fi]!;
		if (this.d.floors.length >= LIMITS.maxFloors) return this.msg(`階数は最大 ${LIMITS.maxFloors} です`, "err");
		this.edit(() => { addFloor(this.d, f.width, f.height); });
		this.fi = this.d.floors.length - 1;
		this.refresh();
	}

	private deleteFloor() {
		if (this.d.floors.length <= 1) return this.msg("最後の階は削除できません", "err");
		if (!confirm(`${this.fi + 1}F を削除しますか?(元に戻せます。接続されていた階段も取り除かれます)`)) return;
		this.edit(() => { removeFloor(this.d, this.fi); });
		this.fi = Math.min(this.fi, this.d.floors.length - 1);
		this.refresh();
	}

	private resize(w: number, hh: number) {
		const f = this.d.floors[this.fi]!;
		if (![w, hh].every((n) => Number.isInteger(n) && n >= LIMITS.minSize && n <= LIMITS.maxSize)) {
			return this.msg(`サイズは ${LIMITS.minSize}〜${LIMITS.maxSize} の整数で指定してください`, "err");
		}
		if ((w < f.width || hh < f.height) && !confirm("縮小すると範囲外の内容(階段の接続を含む)が失われます。続けますか?")) return;
		this.edit(() => { resizeDungeonFloor(this.d, this.fi, w, hh); });
		this.msg(`${w}×${hh} に変更しました`);
	}

	private generate(seed: number, withStairs: boolean) {
		if (!Number.isInteger(seed) || seed < 0) return this.msg("シードは 0 以上の整数です", "err");
		if (!confirm(`${this.fi + 1}F の内容を自動生成で置き換えます。続けますか?(元に戻せます)`)) return;
		this.edit(() => { regenerateFloor(this.d, this.fi, seed, withStairs); });
		this.msg("生成しました。壁・宝箱・階段は手で修正できます");
	}

	// ---- scenario (story) mode ----------------------------------------------
	private mode: "map" | "scenario" = "map";
	private scn: Record<string, HTMLElement> = {};
	private pv: { sceneId: string; log: HTMLElement[]; pending: Pending | null; env: ReturnType<typeof memoryEnv> } | null = null;

	private setMode(m: "map" | "scenario") {
		this.mode = m;
		this.els.mapMain!.hidden = m !== "map";
		this.els.scnMain!.hidden = m !== "scenario";
		this.els.modeMap!.classList.toggle("active", m === "map");
		this.els.modeScn!.classList.toggle("active", m === "scenario");
		this.refresh();
	}

	private buildScenarioPane(): HTMLElement {
		const ta = h("textarea", {
			class: "scn-editor", spellcheck: false, placeholder: "@scene intro\nmsg ようこそ。\n@end",
			onInput: (e: Event) => {
				this.d.scenario = (e.target as HTMLTextAreaElement).value;
				if (this.d.scenario === "") delete this.d.scenario;
				this.dirty = true;
				this.refresh();
			},
		});
		const scenes = h("div", { class: "scn-list" });
		const flags = h("div", { class: "scn-flags" });
		const report = h("div", { class: "msgs" });
		const stats = h("div", { class: "hint" });
		const initFlags = h("input", { type: "text", placeholder: "met_old_man=1 visits=2", class: "wide" });
		const sceneSel = h("select", {});
		const pvBox = h("div", { class: "scn-preview" });
		const fileIn = h("input", { type: "file", accept: ".scn,.txt,text/plain", hidden: true, onChange: (e: Event) => void this.importScenario(e.target as HTMLInputElement) });
		const left = h("div", { class: "side scn-side" }, h("h3", {}, "シーン"), scenes, h("h3", {}, "フラグ"), flags);
		const center = h("div", { class: "center scn-center" },
			h("div", { class: "row scn-bar" },
				h("button", { onClick: () => fileIn.click() }, "ファイルから取り込む"),
				h("button", { onClick: () => this.exportScenario() }, "ダウンロード"),
				fileIn,
				stats),
			ta);
		const right = h("div", { class: "side right scn-side" },
			h("h3", {}, "検証"), report,
			h("h3", {}, "プレビュー"),
			h("div", { class: "hint" }, "選んだシーンを仮のフラグで再生します(実際のデータは変わりません)。"),
			h("div", { class: "row" }, sceneSel),
			h("label", { class: "row" }, "初期フラグ", initFlags),
			h("div", { class: "row" }, h("button", { onClick: () => this.previewStart() }, "再生"), h("button", { onClick: () => { this.pv = null; this.renderPreview(); } }, "リセット")),
			pvBox,
			h("h3", {}, "書式"),
			h("div", { class: "hint scn-help" }, "msg 本文 / say 話者|表情: 本文 / mono 本文\nset・clear フラグ / add・sub・let フラグ 数\nif flag.x & !flag.y … else … end\nchoice 質問 と | 文言 -> シーンID(end で終了)\ngoto シーンID / wait 秒\n@scene ID … @end、@once、@when 条件\n# コメント、\\n で改行"),
		);
		this.scn = { ta, scenes, flags, report, stats, initFlags, sceneSel, pvBox };
		return h("div", { class: "main scn" }, left, center, right);
	}

	private jumpToLine(line: number) {
		const ta = this.scn.ta as HTMLTextAreaElement;
		const lines = ta.value.split("\n");
		const start = lines.slice(0, Math.max(0, line - 1)).reduce((n, l) => n + l.length + 1, 0);
		ta.focus();
		ta.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
		const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
		ta.scrollTop = Math.max(0, (line - 4) * lh);
	}

	private referencedScenes(): string[] {
		const out: string[] = [];
		for (const f of this.d.floors) {
			if (f.onEnter) out.push(f.onEnter);
			for (const ev of Object.values(f.events ?? {})) if (ev.type === "scenario") out.push(ev.scene);
		}
		return out;
	}

	private sceneIds(): string[] {
		return this.d.scenario ? validateScenario(this.d.scenario).sceneIds : [];
	}

	/** Update everything in the scenario pane except the textarea itself (so typing keeps focus). */
	private renderScenario() {
		const text = this.d.scenario ?? "";
		const ta = this.scn.ta as HTMLTextAreaElement;
		if (ta.value !== text) ta.value = text; // undo/redo/import
		const rep = validateScenario(text, this.referencedScenes());
		const sc = rep.scenario;
		this.scn.stats!.textContent = `${rep.sceneIds.length} シーン ・ ${text.length} 文字`;

		this.scn.scenes!.replaceChildren(
			...(rep.sceneIds.length === 0 ? [h("div", { class: "hint" }, "@scene で始めてください")] : []),
			...Object.values(sc.scenes).map((s) =>
				h("button", { class: "tool", title: `${s.line}行目へ`, onClick: () => this.jumpToLine(s.line) },
					h("span", {}, s.id), h("kbd", {}, [s.once ? "1回" : "", s.when ? "条件" : ""].filter(Boolean).join(" ")))),
		);
		const usage = flagUsage(sc);
		this.scn.flags!.replaceChildren(
			...(Object.keys(usage).length === 0 ? [h("div", { class: "hint" }, "フラグはまだありません")] : []),
			...Object.entries(usage).map(([n, u]) =>
				h("div", { class: "flag-row" }, h("b", {}, n),
					h("span", { class: "hint" }, `設定: ${u.sets.join(", ") || "なし"} / 参照: ${u.reads.join(", ") || "なし"}`))),
		);
		const clickable = (m: string, cls: string) => {
			const k = /^(\d+)行目/.exec(m);
			return h("div", { class: `${cls}${k ? " jump" : ""}`, onClick: k ? () => this.jumpToLine(Number(k[1])) : undefined }, m);
		};
		const refErrs = this.d.floors.flatMap((f) => [
			...(f.onEnter && !rep.sceneIds.includes(f.onEnter) ? [`${f.index + 1}F の「階に入った時」: シーン "${f.onEnter}" がありません`] : []),
			...Object.entries(f.events ?? {}).flatMap(([k, ev]) => (ev.type === "scenario" && !rep.sceneIds.includes(ev.scene) ? [`${f.index + 1}F (${k}) のイベント: シーン "${ev.scene}" がありません`] : [])),
		]);
		const errs = [...rep.errors, ...refErrs];
		this.scn.report!.replaceChildren(
			...(errs.length + rep.warnings.length === 0 ? [h("div", { class: "okmsg" }, text ? "問題ありません" : "シナリオは空です")] : []),
			...errs.slice(0, 30).map((m) => clickable(m, "err")),
			...rep.warnings.slice(0, 20).map((m) => clickable(m, "warnmsg")),
		);
		const sel = this.scn.sceneSel as HTMLSelectElement;
		const cur = sel.value;
		sel.replaceChildren(...rep.sceneIds.map((id) => h("option", { value: id, selected: id === cur }, id)));
	}

	private previewStart() {
		const sceneId = (this.scn.sceneSel as HTMLSelectElement).value;
		const rep = validateScenario(this.d.scenario ?? "");
		if (!sceneId || !rep.scenario.scenes[sceneId]) return;
		const init: Record<string, number> = {};
		for (const part of (this.scn.initFlags as HTMLInputElement).value.split(/[\s,]+/).filter(Boolean)) {
			const [k, v] = part.split("=");
			if (k && /^[a-z][a-z0-9_]*$/.test(k)) init[k] = v === undefined ? 1 : Number(v) || 0;
		}
		const env = memoryEnv(init);
		this.pv = { sceneId, log: [], pending: null, env };
		this.previewAppend(runScene(rep.scenario, sceneId, env));
	}

	private previewAppend(r: { steps: Step[]; pending: Pending | null; truncated: boolean }) {
		const pv = this.pv!;
		for (const s of r.steps) {
			if (s.t === "wait") pv.log.push(h("div", { class: "pv-wait" }, `… ${s.sec}秒`));
			else if (s.t === "say") pv.log.push(h("div", { class: "pv-say" }, h("b", {}, s.who + (s.face ? ` (${s.face})` : "")), s.text));
			else pv.log.push(h("div", { class: s.t === "mono" ? "pv-mono" : "pv-msg" }, s.text));
		}
		if (r.truncated) pv.log.push(h("div", { class: "err" }, "実行が長すぎるため打ち切られました"));
		pv.pending = r.pending;
		this.renderPreview();
	}

	private renderPreview() {
		const box = this.scn.pvBox!;
		const pv = this.pv;
		if (!pv) return box.replaceChildren();
		const kids: HTMLElement[] = [...pv.log];
		if (pv.pending) {
			kids.push(h("div", { class: "pv-msg" }, pv.pending.prompt));
			pv.pending.options.forEach((o, i) => kids.push(h("button", { onClick: () => {
				const rep = validateScenario(this.d.scenario ?? "");
				const r = runChoice(rep.scenario, pv.pending!, i, pv.env);
				pv.log.push(h("div", { class: "pv-pick" }, `▶ ${o.label}`));
				this.previewAppend(r ?? { steps: [], pending: null, truncated: false });
			} }, `${i + 1}. ${o.label}`)));
		} else kids.push(h("div", { class: "hint" }, "— 終わり —"));
		kids.push(h("div", { class: "hint" }, `フラグ: ${JSON.stringify(pv.env.flags)}`));
		box.replaceChildren(...kids);
	}

	private async importScenario(input: HTMLInputElement) {
		const file = input.files?.[0];
		input.value = "";
		if (!file) return;
		if (file.size > 70 * 1024) return this.msg("ファイルが大きすぎます(最大 64KB)", "err");
		const text = (await file.text()).replace(/^\uFEFF/, "");
		const rep = validateScenario(text, this.referencedScenes());
		const summary = `${file.name}: ${rep.sceneIds.length} シーン、エラー ${rep.errors.length} 件、警告 ${rep.warnings.length} 件`;
		const warn = rep.errors.length ? "\n\nエラーがあるうちは保存できません。取り込んでから修正しますか?" : "";
		if (!confirm(`${summary}\n現在のシナリオをこの内容で置き換えます。(元に戻せます)${warn}`)) return;
		this.edit(() => { this.d.scenario = text === "" ? undefined : text; if (!text) delete this.d.scenario; });
		this.msg(`取り込みました(${summary})`, rep.errors.length ? "warnmsg" : "okmsg");
	}

	private exportScenario() {
		const text = this.d.scenario ?? "";
		const a = h("a", { href: URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" })), download: `${this.d.name || "scenario"}.scn` });
		document.body.append(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	}

	private renderEnter() {
		const f = this.d.floors[this.fi]!;
		const ids = this.sceneIds();
		const sel = h("select", { onChange: (e: Event) => {
			const v = (e.target as HTMLSelectElement).value;
			this.edit(() => { if (v) this.d.floors[this.fi]!.onEnter = v; else delete this.d.floors[this.fi]!.onEnter; });
		} },
			h("option", { value: "" }, "なし"),
			...[...new Set([...(f.onEnter && !ids.includes(f.onEnter) ? [f.onEnter] : []), ...ids])].map((id) => h("option", { value: id, selected: id === f.onEnter }, id)));
		this.els.enterBox!.replaceChildren(sel, h("div", { class: "hint" }, ids.length ? "この階に着いた時(階段・開始・転送)に再生します。毎回流したくない場合は @once を付けます。" : "「シナリオ」画面でシーンを作ると選べます。"));
	}

	// ---- keyboard -----------------------------------------------------------
	private onKey(e: KeyboardEvent) {
		const el = e.target as HTMLElement;
		if (el.tagName === "TEXTAREA" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void this.save(); return; }
		if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return;
		if (this.mode !== "map") return;
		const mod = e.ctrlKey || e.metaKey;
		if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? this.doRedo() : this.doUndo(); }
		else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); this.doRedo(); }
		else if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); void this.save(); }
		else if (!mod) {
			const t = TOOLS.find((x) => x.key === e.key);
			if (t) this.setTool(t.id);
		}
	}

	// ---- persistence --------------------------------------------------------
	private async guarded(fn: () => Promise<void>) {
		if (this.busy) return;
		this.busy = true;
		this.refresh();
		try {
			await fn();
		} catch (e) {
			if (e instanceof api.ApiError) {
				if (e.status === 409) this.msg("他の場所でこのダンジョンが更新されています。ページを再読み込みして最新を取得してください(未保存の変更は失われます)", "err");
				else this.msg(`失敗しました: ${e.message}`, "err", e.errors);
			} else {
				console.error(e);
				this.msg("通信に失敗しました", "err");
			}
		} finally {
			this.busy = false;
			this.refresh();
		}
	}

	private async saveInner() {
		const name = (this.els.name as HTMLInputElement).value.trim();
		if (!name) throw new api.ApiError(400, "名前を入力してください");
		this.d.name = name;
		const r = await api.save(this.d, this.revision);
		this.revision = r.revision;
		this.d.revision = r.revision;
		this.dirty = false;
		this.msg(`保存しました(r${r.revision})`);
	}

	save() {
		return this.guarded(() => this.saveInner());
	}

	publish() {
		return this.guarded(async () => {
			if (this.dirty) await this.saveInner();
			const r = await api.publish(this.id);
			this.published = r.publishedRevision;
			this.msg(`公開しました(r${r.publishedRevision})`);
		});
	}

	unpublish() {
		if (!confirm("公開を停止しますか?プレイヤーはこのダンジョンを遊べなくなります(セーブデータは残ります)。")) return Promise.resolve();
		return this.guarded(async () => {
			await api.unpublish(this.id);
			this.published = null;
			this.msg("公開を停止しました");
		});
	}
}
