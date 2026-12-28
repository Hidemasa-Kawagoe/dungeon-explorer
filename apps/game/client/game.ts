import { ScenarioPlayer } from "./scenario";
import {
	maxSlots,
	hasAnyVisited, markVisited, treasureDef, moveForward, packVisited, reconcileSave, resolveArrival,
	entranceOf, isAtExit, takeStairs, turnAround, turnLeft, turnRight,
	type Character, type Combat, type DungeonManifest, type Roster, type Floor, type PlayerState,
} from "@dungeon/shared";
import * as api from "./api";
import { Camp } from "./camp";
import type { CharacterSheet } from "./sheet";
import { CombatUI } from "./combat";
import { drawMap, drawMiniMap } from "./mapview";
import { FloorRenderer } from "./renderer";
import { buildTouchControls, type TouchCommand } from "./touch";

type Action = "forward" | "left" | "right" | "back";

const MOVE_MS = 250;
const TURN_MS = 180;
const TURN_BACK_MS = 300;
const SAVE_DEBOUNCE_MS = 1500;

const ease = (t: number) => t * t * (3 - 2 * t);

interface Anim {
	t0: number;
	ms: number;
	from: { x: number; y: number; yaw: number };
	to: { x: number; y: number; yaw: number };
	next: PlayerState;
	action: Action;
}

/** Cursor keys and W/A/S/D. By physical key (`code`), so keyboard layout and IME state do not matter. */
const MOVE_KEYS: Readonly<Record<string, Action>> = {
	ArrowUp: "forward", KeyW: "forward",
	ArrowLeft: "left", KeyA: "left",
	ArrowDown: "back", KeyS: "back",
	ArrowRight: "right", KeyD: "right",
};

export class Game {
	private floors: Floor[] = [];
	private player!: PlayerState;
	private visited = new Map<number, Uint8Array>();
	private opened = new Set<string>();
	private inventory: string[] = [];
	/** Continuous camera state; yaw accumulates so turns always go the way the key says. */
	private cam = { x: 0, y: 0, yaw: 0 };
	private anim: Anim | null = null;
	private queued: Action | null = null;
	private mode: "explore" | "map" = "explore";
	private mapFloor = 0;
	private saveTimer: number | undefined;
	private locked = false; // during floor transitions and fights
	private inCombat = false;
	private entrance!: PlayerState;
	private scenario = new ScenarioPlayer(document.getElementById("scenario")!);
	private campOpen = false;
	private camp = new Camp(
		() => this.roster!,
		(r) => this.setRoster(r),
		() => { this.campOpen = false; },
	);
	private combatUI = new CombatUI((r) => this.setRoster(r));

	private renderer: FloorRenderer;
	private $ = (id: string) => document.getElementById(id)!;

	constructor(
		private manifest: DungeonManifest,
		private view: HTMLCanvasElement,
		private mapCanvas: HTMLCanvasElement,
		private party: Character[] = [],
		private resume: Combat | null = null,
		private roster: Roster | null = null,
		private sheet: CharacterSheet | null = null,
	) {
		this.renderer = new FloorRenderer(view);
	}

	async start() {
		const m = this.manifest;
		const [floors, save, chests] = await Promise.all([
			Promise.all(m.floors.map((f) => api.getFloor(m.id, f.index, m.revision))),
			api.getSave(m.id).catch(() => null),
			api.openedChests(m.id).catch(() => ({ opened: [] })),
		]);
		this.floors = floors;
		this.entrance = entranceOf(floors[0]!, m.startPoint) ?? m.startPoint;
		const p = reconcileSave(save, { startPoint: this.entrance, floors });
		// coming in from town starts at the entrance; only a fight being resumed keeps the saved spot
		this.player = this.resume ? p.position : { ...this.entrance };
		this.visited = p.visited;
		this.opened = new Set(chests.opened); // the server decides which chests are already empty
		this.inventory = p.inventory;
		this.enterFloor(this.player.floor);
		this.cam = { x: this.player.x, y: this.player.y, yaw: -this.player.dir * (Math.PI / 2) };
		this.markHere();

		window.addEventListener("keydown", (e) => this.onKey(e));
		window.addEventListener("resize", () => this.mode === "map" && this.drawMapView());
		window.addEventListener("pagehide", () => this.flushSave(true));
		document.addEventListener("visibilitychange", () => document.hidden && this.flushSave(true));
		this.$("hud").hidden = false;
		this.$("minimap").hidden = false;
		buildTouchControls(this.$("touch"), (c) => this.onTouch(c));
		this.$("touch").hidden = false;
		this.drawParty();
		if (this.resume) void this.fight(this.resume);
		else void this.playScenario(this.player.floor);
		requestAnimationFrame((t) => this.frame(t));
	}

	// ---- input -------------------------------------------------------------
	/** The fight screen, party menu and story windows take all input while they are open. */
	private get windowOpen() {
		return this.inCombat || this.campOpen || this.scenario.open || !!this.sheet?.isOpen;
	}

	private onKey(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (this.windowOpen) return;
		if (e.code === "KeyC" && this.mode === "explore" && !e.repeat) {
			e.preventDefault();
			this.openCamp();
			return;
		}
		if (e.code === "KeyI" && this.mode === "explore" && !e.repeat) {
			e.preventDefault();
			this.openSheet();
			return;
		}
		if (e.code === "KeyQ" && this.mode === "explore" && !e.repeat) {
			e.preventDefault();
			this.leave();
			return;
		}
		if (e.code === "KeyM") {
			e.preventDefault();
			if (!e.repeat) this.toggleMap();
			return;
		}
		if (this.mode === "map") {
			if (e.code === "Escape") this.toggleMap();
			else if (e.code === "BracketLeft" || e.code === "PageUp") this.shiftMapFloor(-1);
			else if (e.code === "BracketRight" || e.code === "PageDown") this.shiftMapFloor(1);
			if (e.code.startsWith("Arrow") || e.code.startsWith("Page")) e.preventDefault();
			return;
		}
		const action = MOVE_KEYS[e.code] ?? null;
		if (!action) return;
		e.preventDefault();
		this.move(action);
	}

	private onTouch(command: TouchCommand) {
		if (this.windowOpen) return;
		switch (command) {
			case "map": return this.toggleMap();
			case "floorUp": return this.shiftMapFloor(-1);
			case "floorDown": return this.shiftMapFloor(1);
			case "camp": return this.openCamp();
			case "sheet": return this.openSheet();
			case "leave": return this.leave();
			default: return this.move(command);
		}
	}

	private move(action: Action) {
		if (this.locked || this.mode !== "explore") return;
		if (this.anim) this.queued = action;
		else this.begin(action);
	}

	private openCamp() {
		if (!this.roster || this.locked || this.anim) return;
		this.campOpen = true;
		this.queued = null;
		this.camp.open();
	}

	private openSheet() {
		if (this.party[0]) this.showSheet(this.party[0].id);
	}

	// ---- movement ----------------------------------------------------------
	private begin(action: Action) {
		const f = this.floors[this.player.floor]!;
		const p = this.player;
		if (action === "forward" && isAtExit(this.entrance, p)) return this.leave("地上へ出て街へ戻りますか?");
		let next: PlayerState | null;
		let ms = TURN_MS;
		let dyaw = 0;
		switch (action) {
			case "forward": next = moveForward(f, p); ms = MOVE_MS; break;
			case "left": next = turnLeft(p); dyaw = Math.PI / 2; break;
			case "right": next = turnRight(p); dyaw = -Math.PI / 2; break;
			case "back": next = turnAround(p); dyaw = -Math.PI; ms = TURN_BACK_MS; break; // always clockwise
		}
		if (!next) return; // blocked by a wall
		this.anim = {
			t0: performance.now(), ms, action, next,
			from: { ...this.cam },
			to: { x: next.x, y: next.y, yaw: this.cam.yaw + dyaw },
		};
	}

	private frame(now: number) {
		const a = this.anim;
		if (a) {
			const t = Math.min(1, (now - a.t0) / a.ms);
			const k = ease(t);
			this.cam = {
				x: a.from.x + (a.to.x - a.from.x) * k,
				y: a.from.y + (a.to.y - a.from.y) * k,
				yaw: a.from.yaw + (a.to.yaw - a.from.yaw) * k,
			};
			if (t >= 1) this.finish(a);
		}
		if (this.mode === "explore") {
			this.renderer.setCamera(this.cam.x, this.cam.y, this.cam.yaw);
			this.renderer.render();
			this.updateMiniMap();
		}
		requestAnimationFrame((t) => this.frame(t));
	}

	/** Redraw the corner map only when something it shows has changed. */
	private miniMapKey = "";
	private updateMiniMap() {
		const p = this.player;
		const key = `${p.floor},${p.x},${p.y},${p.dir},${this.opened.size}`;
		if (key === this.miniMapKey) return;
		this.miniMapKey = key;
		const f = this.floors[p.floor]!;
		drawMiniMap(this.$("minimap") as HTMLCanvasElement, { floor: f, visited: this.visited.get(f.index)! }, this.opened, p, this.entrance);
	}

	private finish(a: Anim) {
		this.anim = null;
		this.player = a.next;
		this.cam = { ...a.to };
		if (a.action === "forward") this.onArrive();
		const q = this.queued;
		this.queued = null;
		if (q && !this.locked) this.begin(q);
	}

	private markHere() {
		const f = this.floors[this.player.floor]!;
		markVisited(this.visited.get(f.index)!, f.width, this.player.x, this.player.y);
	}

	private onArrive() {
		this.markHere();
		const f = this.floors[this.player.floor]!;
		const r = resolveArrival(f, this.player, this.opened);
		if (r.openChest) {
			void this.openChest(r.openChest);
		} else if (r.stairs) {
			void this.changeFloor(r.stairs);
		} else {
			this.saveSoon();
			void this.afterStep();
		}
	}

	/** The server says what was in the chest. If it cannot be reached the chest stays shut. */
	private async openChest(key: string) {
		const { floor, x, y } = this.player;
		const res = await api.openChest(this.manifest.id, floor, x, y);
		if (res.ok) {
			this.opened.add(key);
			this.renderer.setChestOpened(key);
			this.setRoster(res.roster);
			const item = treasureDef(res.itemId);
			this.toast(item ? `宝箱から${item.name}を手に入れた!(換金額 ${item.value}G)` : "宝箱は空だった", 3000);
			this.saveNow();
		} else this.toast(res.error, 3000);
		await this.checkEncounter();
	}

	// ---- cell events -------------------------------------------------------
	/** A step onto a plain cell: a cell event takes the turn, otherwise a random fight may start. */
	private async afterStep() {
		const f = this.floors[this.player.floor]!;
		const ev = f.events?.[`${this.player.x},${this.player.y}`];
		const at = { ...this.player };
		if (ev?.type === "scenario" && !this.inCombat) {
			if (await this.playScenario(at.floor, at.x, at.y)) return; // the story took this step
			return void this.checkEncounter();
		}
		if (!ev || this.inCombat || this.party.length === 0) return void this.checkEncounter();
		const res = await api.stepOnEvent(this.manifest.id, at.floor, at.x, at.y);
		if (!res.ok) return void this.checkEncounter();
		const o = res.outcome;
		switch (o.kind) {
			case "none":
				return void this.checkEncounter();
			case "message":
				return this.toast(o.text, 4200);
			case "spin": {
				// turn on the spot to the new facing, taking the shortest way round
				const target = -o.dir * (Math.PI / 2);
				const turns = Math.round((this.cam.yaw - target) / (Math.PI * 2));
				this.player = { ...this.player, dir: o.dir };
				this.cam = { ...this.cam, yaw: target + turns * Math.PI * 2 };
				this.toast("床が回転した!", 1800);
				return this.saveSoon();
			}
			case "damage":
				this.setRoster(o.roster);
				this.toast(o.text, 3000);
				if (o.wipe) return this.backToTown();
				return;
			case "move":
				this.setRoster(o.roster);
				this.toast(o.text, 3000);
				if (o.wipe) return this.backToTown();
				return void this.relocate(o.to);
			case "boss":
				if (o.text) this.toast(o.text, 2500);
				return void this.fight(o.combat);
		}
	}

	/** Ask the server whether a scene starts here; if so, show it. Returns true when something was played. */
	private async playScenario(floor: number, x?: number, y?: number): Promise<boolean> {
		if (this.inCombat || this.scenario.open) return false;
		const id = this.manifest.id;
		const res = await api.startScenario(id, floor, x, y);
		if (!res.ok || !res.scenario.started) return false;
		this.sheet?.close();
		const wasLocked = this.locked;
		this.locked = true;
		this.queued = null;
		try {
			await this.scenario.play(res.scenario, async (i) => {
				const r = await api.chooseScenario(id, i);
				return r.ok ? r.scenario : null;
			});
		} finally {
			this.locked = wasLocked;
		}
		return true;
	}

	private backToTown() {
		this.flushSave(true);
		setTimeout(() => location.reload(), 1600); // let the message be read
	}

	private async relocate(to: { floor: number; x: number; y: number }) {
		this.locked = true;
		this.queued = null;
		this.$("fade").classList.add("on");
		await new Promise((r) => setTimeout(r, 260));
		this.player = { floor: to.floor, x: to.x, y: to.y, dir: this.player.dir };
		this.enterFloor(this.player.floor);
		this.cam = { x: this.player.x, y: this.player.y, yaw: -this.player.dir * (Math.PI / 2) };
		this.markHere();
		this.saveNow();
		this.$("fade").classList.remove("on");
		this.locked = false;
	}

	// ---- encounters --------------------------------------------------------
	/** Every step forward is reported; the server alone decides whether monsters appear. */
	private async checkEncounter() {
		if (this.inCombat || this.party.length === 0) return;
		const res = await api.step(this.manifest.id, this.player.floor);
		if (res.ok && res.encounter && res.combat && !this.inCombat) await this.fight(res.combat);
	}

	private async fight(combat: Combat) {
		if (this.inCombat) return;
		if (this.campOpen) this.camp.close();
		this.sheet?.close();
		this.inCombat = true;
		this.locked = true;
		this.queued = null;
		try {
			const roster = this.roster ?? (await api.getPlayer()).roster;
			const end = await this.combatUI.run(combat, roster);
			this.setRoster(end.roster);
			if (end.outcome === "wipe") {
				this.flushSave(true);
				location.reload(); // back to the town, where the party was carried
				return;
			}
		} finally {
			this.inCombat = false;
			this.locked = false;
		}
		this.saveSoon();
	}

	private setRoster(r: Roster) {
		this.roster = r;
		this.party = r.party.map((id) => r.characters.find((c) => c.id === id)).filter((c): c is Character => !!c);
		this.drawParty();
	}

	/** Back to town: through the entrance on 1F, or with Q. */
	private leave(question = "街へ戻りますか?(進行状況は保存されます)") {
		if (this.locked || this.anim) return;
		this.queued = null;
		if (!window.confirm(question)) return;
		this.flushSave(true);
		location.reload();
	}

	private async changeFloor(to: NonNullable<ReturnType<typeof resolveArrival>["stairs"]>) {
		this.locked = true;
		this.queued = null;
		this.$("fade").classList.add("on");
		await new Promise((r) => setTimeout(r, 260));
		this.player = takeStairs(to); // arrival does not re-trigger the stairs; walk off and back to use them again
		this.enterFloor(this.player.floor);
		this.cam = { x: this.player.x, y: this.player.y, yaw: -this.player.dir * (Math.PI / 2) };
		this.markHere();
		this.saveNow();
		this.$("fade").classList.remove("on");
		this.locked = false;
		await this.playScenario(this.player.floor);
	}

	private enterFloor(index: number) {
		this.renderer.setFloor(this.floors[index]!, this.opened, index === this.entrance.floor ? this.entrance : null);
		this.$("floor-label").textContent = `${index + 1}F`;
	}

	/** Character details; only while standing still and exploring. */
	private showSheet(id: string) {
		if (!this.sheet || !this.roster || this.inCombat || this.campOpen || this.scenario.open || this.locked || this.anim) return;
		this.queued = null;
		this.sheet.open(this.roster, this.roster.party, id);
	}

	private drawParty() {
		const bar = this.$("party");
		bar.replaceChildren(
			...this.party.map((c) => {
				const el = document.createElement("div");
				el.className = "pm";
				el.title = "クリックで詳細";
				el.addEventListener("click", () => this.showSheet(c.id));
				const name = document.createElement("b");
				name.textContent = c.name;
				el.append(name, c.status === "dead" ? "戦闘不能" : c.status === "ashes" ? "灰" : `Lv${c.level} HP ${c.hp}/${c.maxHp}`);
				const max = maxSlots(c.class, c.level);
				if (max.some((m) => m > 0)) {
					const sp = document.createElement("div");
					sp.className = "sp";
					sp.textContent = "呪文 " + max.map((m, i) => (m > 0 ? `${c.sp[i] ?? 0}/${m}` : "")).filter(Boolean).join(" ");
					el.append(sp);
				}
				return el;
			}),
		);
		bar.hidden = this.party.length === 0;
	}

	// ---- map screen --------------------------------------------------------
	private toggleMap() {
		if (this.mode === "explore") {
			this.mode = "map";
			this.mapFloor = this.player.floor;
			this.view.hidden = true;
			this.mapCanvas.hidden = false;
			this.$("hud").hidden = true;
			this.$("minimap").hidden = true;
			this.$("party").hidden = true;
			this.$("touch").classList.add("map");
			this.drawMapView();
		} else {
			this.mode = "explore";
			this.mapCanvas.hidden = true;
			this.view.hidden = false;
			this.$("hud").hidden = false;
			this.$("minimap").hidden = false;
			this.$("party").hidden = this.party.length === 0;
			this.$("touch").classList.remove("map");
			this.queued = null;
		}
	}

	private shiftMapFloor(delta: number) {
		const known = this.floors.filter((f) => hasAnyVisited(this.visited.get(f.index)!)).map((f) => f.index);
		const i = known.indexOf(this.mapFloor);
		const next = known[Math.max(0, Math.min(known.length - 1, i + delta))];
		if (next !== undefined) this.mapFloor = next;
		this.drawMapView();
	}

	private drawMapView() {
		const f = this.floors[this.mapFloor]!;
		drawMap(this.mapCanvas, { floor: f, visited: this.visited.get(f.index)! }, this.opened, this.player, `${f.index + 1}F`, this.entrance);
	}

	// ---- UI + persistence --------------------------------------------------
	private toastTimer: number | undefined;
	private toast(msg: string, ms = 1800) {
		const el = this.$("toast");
		el.textContent = msg;
		el.hidden = false;
		clearTimeout(this.toastTimer);
		this.toastTimer = window.setTimeout(() => (el.hidden = true), ms);
	}

	private body(): api.SaveBody {
		const visited: Record<number, string> = {};
		for (const f of this.floors) {
			const bits = this.visited.get(f.index)!;
			if (hasAnyVisited(bits)) visited[f.index] = packVisited(bits, f.width, f.height);
		}
		return {
			dungeonRevision: this.manifest.revision,
			position: this.player,
			visited,
			openedChests: [...this.opened],
			inventory: this.inventory,
		};
	}

	private saveSoon() {
		clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => this.flushSave(), SAVE_DEBOUNCE_MS);
	}
	private saveNow() {
		this.flushSave();
	}
	private flushSave(keepalive = false) {
		clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
		void api.putSave(this.manifest.id, this.body(), keepalive);
	}
}

