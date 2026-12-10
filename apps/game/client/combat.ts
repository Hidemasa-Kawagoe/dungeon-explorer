import {
	MONSTERS, isAlive,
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
				const input = surprised ? { run: false, actions: {} } : await this.collect(combat, members);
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
	private async collect(combat: Combat, members: Character[]): Promise<{ run: boolean; actions: Record<string, Command> }> {
		const actions: Record<string, Command> = {};
		const liveGroups = combat.groups.map((g, i) => ({ g, i })).filter(({ g }) => g.members.some((m) => m.hp > 0));
		for (const c of members) {
			const cmd = await this.choose(c, liveGroups.map(({ i }) => i), combat);
			if (cmd === "run") return { run: true, actions: {} };
			actions[c.id] = cmd;
		}
		return { run: false, actions };
	}

	private choose(c: Character, groups: number[], combat: Combat): Promise<Command | "run"> {
		return new Promise((resolve) => {
			let stage: "main" | "target" = "main";
			const finish = (v: Command | "run") => { window.removeEventListener("keydown", onKey); resolve(v); };
			const draw = () => {
				this.menu.replaceChildren(el("div", "c-who", `◆ ${c.name}  HP ${c.hp}/${c.maxHp}`));
				const row = el("div", "c-buttons");
				if (stage === "main") {
					const fight = el("button", "", "戦う (F)");
					fight.addEventListener("click", () => pickFight());
					const parry = el("button", "", "防御 (P)");
					parry.addEventListener("click", () => finish({ type: "parry" }));
					const run = el("button", "", "逃げる (R)");
					run.addEventListener("click", () => finish("run"));
					row.append(fight, parry, run);
				} else {
					for (const gi of groups) {
						const b = el("button", "", `${gi + 1}. ${MONSTERS[combat.groups[gi]!.monsterId]!.name}`);
						b.addEventListener("click", () => finish({ type: "fight", group: gi }));
						row.append(b);
					}
					const back = el("button", "back", "戻る");
					back.addEventListener("click", () => { stage = "main"; draw(); });
					row.append(back);
				}
				this.menu.append(row);
			};
			const pickFight = () => {
				if (groups.length === 1) return finish({ type: "fight", group: groups[0]! });
				stage = "target";
				draw();
			};
			const onKey = (e: KeyboardEvent) => {
				if (e.ctrlKey || e.metaKey || e.altKey) return;
				if (stage === "main") {
					if (e.code === "KeyF") pickFight();
					else if (e.code === "KeyP") finish({ type: "parry" });
					else if (e.code === "KeyR") finish("run");
				} else if (/^Digit[1-4]$/.test(e.code)) {
					const gi = Number(e.code.slice(5)) - 1;
					if (groups.includes(gi)) finish({ type: "fight", group: gi });
				} else if (e.code === "Escape") {
					stage = "main";
					draw();
				}
			};
			window.addEventListener("keydown", onKey);
			draw();
		});
	}
}
