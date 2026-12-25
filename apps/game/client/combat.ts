import { keyHint } from "./touch";
import {
	MONSTERS, isAlive, knownSpells, slotsLeft, type SpellDef,
	type Character, type Combat, type Command, type CombatEvent, type Outcome, type Roster,
} from "@dungeon/shared";
import * as api from "./api";

export interface CombatEnd {
	outcome: Outcome;
	roster: Roster;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text) e.textContent = text;
	return e;
}

const partyOf = (roster: Roster): Character[] =>
	roster.party.map((id) => roster.characters.find((c) => c.id === id)).filter((c): c is Character => !!c);

/** The turn-based fight screen. The server resolves each round; this only collects commands and plays the log. */
export class CombatUI {
	private root = document.getElementById("combat")!;
	private monsters = el("div", "c-monsters");
	private log = el("div", "c-log");
	private menu = el("div", "c-menu");

	constructor(private onRoster: (r: Roster) => void) {}

	async run(initial: Combat, initialRoster: Roster): Promise<CombatEnd> {
		let combat: Combat = initial;
		let roster = initialRoster;
		this.root.replaceChildren(this.monsters, this.log, this.menu);
		this.root.hidden = false;
		this.log.replaceChildren();
		try {
			if (combat.round === 0) this.say({ kind: "info", text: "モンスターが現れた!" });
			for (;;) {
				this.drawMonsters(combat);
				const members = partyOf(roster).filter(isAlive);
				// A surprised party gets no say in round 1; the server skips its actions either way.
				const surprised = combat.round === 0 && combat.surprise === "party";
				const input = surprised ? { run: false, actions: {} } : await this.collect(combat, members, partyOf(roster));
				this.menu.replaceChildren(el("div", "note", "…"));
				const res = await api.combatRound(input);
				if (!res.ok) {
					this.say({ kind: "info", text: res.error });
					await this.waitButton("再試行");
					continue;
				}
				for (const e of res.events) {
					this.say(e);
					await sleep(e.kind === "info" ? 450 : 320);
				}
				roster = res.roster;
				this.onRoster(roster);
				if (res.combat) combat = res.combat;
				this.drawMonsters(res.combat ?? { ...combat, groups: combat.groups });
				if (res.outcome !== "ongoing") {
					await this.waitButton("続ける");
					return { outcome: res.outcome, roster };
				}
			}
		} finally {
			this.root.hidden = true;
		}
	}

	private say(e: CombatEvent) {
		const line = el("div", `ev ${e.kind}`, e.text);
		this.log.append(line);
		while (this.log.childElementCount > 40) this.log.firstElementChild?.remove();
		this.log.scrollTop = this.log.scrollHeight;
	}

	private drawMonsters(combat: Combat) {
		this.monsters.replaceChildren(
			...combat.groups.map((g, i) => {
				const def = MONSTERS[g.monsterId]!;
				const left = g.members.filter((m) => m.hp > 0).length;
				const card = el("div", `c-group${left === 0 ? " dead" : ""}`);
				card.append(el("div", "c-glyph", def.glyph), el("div", "c-gname", `${i + 1}. ${def.name}`), el("div", "c-gcount", left > 0 ? `×${left}` : "全滅"));
				return card;
			}),
		);
	}

	private waitButton(label: string): Promise<void> {
		return new Promise((resolve) => {
			const b = el("button", "primary", label);
			const done = () => { window.removeEventListener("keydown", onKey); resolve(); };
			const onKey = (e: KeyboardEvent) => { if (e.code === "Enter" || e.code === "Space") { e.preventDefault(); done(); } };
			b.addEventListener("click", done);
			window.addEventListener("keydown", onKey);
			this.menu.replaceChildren(b);
			b.focus();
		});
	}

	/** Ask for each living member's command in turn; returns the request body for the round. */
	private async collect(combat: Combat, members: Character[], everyone: Character[]): Promise<{ run: boolean; actions: Record<string, Command> }> {
		const actions: Record<string, Command> = {};
		const liveGroups = combat.groups.map((g, i) => ({ g, i })).filter(({ g }) => g.members.some((m) => m.hp > 0));
		for (const c of members) {
			const cmd = await this.choose(c, liveGroups.map(({ i }) => i), combat, everyone);
			if (cmd === "run") return { run: true, actions: {} };
			actions[c.id] = cmd;
		}
		return { run: false, actions };
	}

	private choose(c: Character, groups: number[], combat: Combat, everyone: Character[]): Promise<Command | "run"> {
		return new Promise((resolve) => {
			type Stage = "main" | "target" | "spell" | "spellTarget";
			let stage: Stage = "main";
			let spell: SpellDef | null = null;
			const castable = knownSpells(c).filter((sp) => slotsLeft(c, sp.level) > 0);
			const finish = (v: Command | "run") => { window.removeEventListener("keydown", onKey); resolve(v); };
			const button = (label: string, on: () => void, cls = "") => {
				const b = el("button", cls, label);
				b.addEventListener("click", on);
				return b;
			};
			const groupName = (gi: number) => `${gi + 1}. ${MONSTERS[combat.groups[gi]!.monsterId]!.name}`;
			/** Allies a spell can target: the living for heals, the fallen for revival. */
			const allies = (sp: SpellDef) => everyone.filter((p) => (sp.effect.kind === "revive" ? p.status === "dead" : isAlive(p)));
			const slotLabel = (sp: SpellDef) => `${sp.name} Lv${sp.level} (残${slotsLeft(c, sp.level)})`;

			const draw = () => {
				this.menu.replaceChildren(el("div", "c-who", `◆ ${c.name}  HP ${c.hp}/${c.maxHp}`));
				const row = el("div", "c-buttons");
				if (stage === "main") {
					row.append(button(`戦う${keyHint("F")}`, () => pickFight()), button(`防御${keyHint("P")}`, () => finish({ type: "parry" })));
					if (knownSpells(c).length > 0) row.append(button(`呪文${keyHint("S")}`, () => pickSpell(), castable.length === 0 ? "dim" : ""));
					row.append(button(`逃げる${keyHint("R")}`, () => finish("run")));
				} else if (stage === "target") {
					for (const gi of groups) row.append(button(groupName(gi), () => finish({ type: "fight", group: gi })));
					row.append(button("戻る", () => go("main"), "back"));
				} else if (stage === "spell") {
					castable.forEach((sp, i) => row.append(button(`${i + 1}. ${slotLabel(sp)}`, () => chooseSpell(sp))));
					row.append(button("戻る", () => go("main"), "back"));
				} else if (spell) {
					const sp = spell;
					if (sp.effect.kind === "heal" || sp.effect.kind === "revive")
						allies(sp).forEach((p, i) => row.append(button(`${i + 1}. ${p.name}`, () => finish({ type: "spell", spellId: sp.id, ally: p.id }))));
					else for (const gi of groups) row.append(button(groupName(gi), () => finish({ type: "spell", spellId: sp.id, group: gi })));
					row.append(button("戻る", () => go("spell"), "back"));
				}
				this.menu.append(row);
			};
			const go = (st: Stage) => { stage = st; draw(); };
			const pickFight = () => (groups.length === 1 ? finish({ type: "fight", group: groups[0]! }) : go("target"));
			const pickSpell = () => {
				if (castable.length === 0) return; // nothing left to cast
				go("spell");
			};
			const chooseSpell = (sp: SpellDef) => {
				spell = sp;
				const k = sp.effect.kind;
				if (k === "bless") return finish({ type: "spell", spellId: sp.id });
				if (k === "heal" || k === "revive") {
					const list = allies(sp);
					if (list.length === 0) return;
					if (list.length === 1) return finish({ type: "spell", spellId: sp.id, ally: list[0]!.id });
					return go("spellTarget");
				}
				if (groups.length === 1) return finish({ type: "spell", spellId: sp.id, group: groups[0]! });
				go("spellTarget");
			};
			const onKey = (e: KeyboardEvent) => {
				if (e.ctrlKey || e.metaKey || e.altKey) return;
				const digit = /^Digit([1-9])$/.exec(e.code);
				if (stage === "main") {
					if (e.code === "KeyF") pickFight();
					else if (e.code === "KeyP") finish({ type: "parry" });
					else if (e.code === "KeyS") pickSpell();
					else if (e.code === "KeyR") finish("run");
				} else if (stage === "spell") {
					if (digit && castable[Number(digit[1]) - 1]) chooseSpell(castable[Number(digit[1]) - 1]!);
					else if (e.code === "Escape") go("main");
				} else if (stage === "target") {
					if (digit && groups.includes(Number(digit[1]) - 1)) finish({ type: "fight", group: Number(digit[1]) - 1 });
					else if (e.code === "Escape") go("main");
				} else if (spell) {
					const sp = spell;
					if (sp.effect.kind === "heal" || sp.effect.kind === "revive") {
						const p = digit ? allies(sp)[Number(digit[1]) - 1] : undefined;
						if (p) finish({ type: "spell", spellId: sp.id, ally: p.id });
					} else if (digit && groups.includes(Number(digit[1]) - 1)) finish({ type: "spell", spellId: sp.id, group: Number(digit[1]) - 1 });
					if (e.code === "Escape") go("spell");
				}
			};
			window.addEventListener("keydown", onKey);
			draw();
		});
	}
}
