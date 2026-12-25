import { keyHint } from "./touch";
import { isAlive, knownSpells, slotsLeft, type Character, type Roster, type SpellDef } from "@dungeon/shared";
import * as api from "./api";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text) e.textContent = text;
	return e;
}

/** The party menu (C key): heal and revive spells outside of battle. */
export class Camp {
	private root = document.getElementById("camp")!;
	private message = "";
	private caster: Character | null = null;
	private spell: SpellDef | null = null;
	private onKey = (e: KeyboardEvent) => {
		if (e.code === "Escape" || e.code === "KeyC") {
			e.preventDefault();
			e.stopPropagation();
			this.close();
		}
	};

	constructor(private getRoster: () => Roster, private onRoster: (r: Roster) => void, private onClose: () => void) {}

	open() {
		this.caster = null;
		this.spell = null;
		this.message = "";
		this.root.hidden = false;
		window.addEventListener("keydown", this.onKey, true);
		this.draw();
	}

	close() {
		this.root.hidden = true;
		window.removeEventListener("keydown", this.onKey, true);
		this.onClose();
	}

	private party(): Character[] {
		const r = this.getRoster();
		return r.party.map((id) => r.characters.find((c) => c.id === id)).filter((c): c is Character => !!c);
	}

	private button(label: string, on: () => void, disabled = false, cls = "") {
		const b = el("button", cls, label);
		b.disabled = disabled;
		b.addEventListener("click", on);
		return b;
	}

	private fieldSpells(c: Character) {
		return knownSpells(c).filter((s) => s.field);
	}

	private draw() {
		const members = this.party();
		const box = el("div", "camp-box");
		box.append(el("h2", "", "呪文"));
		if (this.message) box.append(el("div", "msg", this.message));

		if (!this.caster) {
			const casters = members.filter((c) => this.fieldSpells(c).length > 0);
			box.append(el("div", "note", casters.length ? "誰が唱えますか?" : "回復・蘇生の呪文を使えるキャラクターがいません。"));
			for (const c of casters)
				box.append(this.button(`${c.name}(${this.fieldSpells(c).map((s) => `${s.name}×${slotsLeft(c, s.level)}`).join(" ")})`, () => { this.caster = c; this.draw(); }, !isAlive(c)));
		} else if (!this.spell) {
			const c = this.caster;
			box.append(el("div", "note", `${c.name} の呪文`));
			for (const s of this.fieldSpells(c))
				box.append(this.button(`${s.name} Lv${s.level} (残${slotsLeft(c, s.level)})`, () => { this.spell = s; this.draw(); }, slotsLeft(c, s.level) <= 0));
			box.append(this.button("戻る", () => { this.caster = null; this.draw(); }, false, "back"));
		} else {
			const c = this.caster;
			const s = this.spell;
			box.append(el("div", "note", `${c.name}: ${s.name} — 誰に?`));
			for (const t of members) {
				const fine = s.effect.kind === "revive" ? t.status !== "dead" : !isAlive(t) || t.hp >= t.maxHp;
				const state = t.status === "dead" ? "戦闘不能" : t.status === "ashes" ? "灰" : `HP ${t.hp}/${t.maxHp}`;
				box.append(this.button(`${t.name}  ${state}`, () => void this.cast(c, s, t), fine));
			}
			box.append(this.button("戻る", () => { this.spell = null; this.draw(); }, false, "back"));
		}
		box.append(this.button(`閉じる${keyHint("Esc")}`, () => this.close(), false, "back"));
		this.root.replaceChildren(box);
	}

	private async cast(c: Character, s: SpellDef, t: Character) {
		const res = await api.castSpell(c.id, s.id, t.id);
		if (res.ok) {
			this.onRoster(res.roster);
			this.message = res.message;
			// keep the caster selected so several casts in a row are quick; refresh the object
			this.caster = this.party().find((x) => x.id === c.id) ?? null;
			this.spell = this.caster && this.fieldSpells(this.caster).some((x) => x.id === s.id && slotsLeft(this.caster!, x.level) > 0) ? s : null;
			if (!this.spell) this.message += "(これ以上唱えられません)";
		} else this.message = res.error;
		this.draw();
	}
}
