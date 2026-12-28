import { keyHint } from "./touch";
import {
	ALIGNMENT_NAMES, CLASSES, FRONT_ROW_SIZE, MAX_ITEMS, MAX_LEVEL, RACES, SLOT_NAMES, STAT_KEYS, STAT_NAMES,
	armorClass, attackProfile, expForLevel, itemDef, lootRows, knownSpells, maxSlots, slotsLeft,
	type Character, type Roster,
} from "@dungeon/shared";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text) e.textContent = text;
	return e;
}

const STATUS = { ok: "正常", dead: "戦闘不能", ashes: "灰" } as const;

/** The character detail window, used in town and while exploring. Read-only. */
export class CharacterSheet {
	private root = document.getElementById("sheet")!;
	private ids: string[] = [];
	private index = 0;
	private roster: Roster | null = null;
	private onClose: () => void = () => {};
	isOpen = false;

	private onKey = (e: KeyboardEvent) => {
		// the sheet owns the keyboard while it is up
		e.stopPropagation();
		if (e.code === "Tab" || e.code === "Enter" || e.code === "Space") return; // keep buttons usable
		e.preventDefault();
		if (e.code === "Escape" || e.code === "KeyI") this.close();
		else if (e.code === "ArrowLeft") this.move(-1);
		else if (e.code === "ArrowRight") this.move(1);
	};

	constructor() {
		this.root.addEventListener("click", (e) => { if (e.target === this.root) this.close(); });
	}

	/** Show `id`, with ← → stepping through `ids` (the party, or everyone registered). */
	open(roster: Roster, ids: string[], id: string, onClose: () => void = () => {}) {
		this.roster = roster;
		this.ids = ids.filter((x) => roster.characters.some((c) => c.id === x));
		this.index = Math.max(0, this.ids.indexOf(id));
		if (this.ids.length === 0) return;
		this.onClose = onClose;
		if (!this.isOpen) window.addEventListener("keydown", this.onKey, true);
		this.isOpen = true;
		this.root.hidden = false;
		this.draw();
	}

	close() {
		if (!this.isOpen) return;
		this.isOpen = false;
		this.root.hidden = true;
		this.root.replaceChildren();
		window.removeEventListener("keydown", this.onKey, true);
		this.onClose();
	}

	private move(d: number) {
		if (this.ids.length < 2) return;
		this.index = (this.index + d + this.ids.length) % this.ids.length;
		this.draw();
	}

	private button(label: string, on: () => void, disabled = false) {
		const b = el("button", "", label);
		b.disabled = disabled;
		b.addEventListener("click", on);
		return b;
	}

	private table(rows: [string, string][], cls = "") {
		const t = el("dl", `sheet-table ${cls}`);
		for (const [k, v] of rows) t.append(el("dt", "", k), el("dd", "", v));
		return t;
	}

	private draw() {
		const roster = this.roster!;
		const c = roster.characters.find((x) => x.id === this.ids[this.index])!;
		const box = el("div", "sheet-box");
		box.setAttribute("role", "dialog");
		box.setAttribute("aria-label", "キャラクター詳細");

		const nav = el("div", "sheet-nav");
		nav.append(
			this.button("◀", () => this.move(-1), this.ids.length < 2),
			el("h2", "", c.name),
			this.button("▶", () => this.move(1), this.ids.length < 2),
		);
		const slot = roster.party.indexOf(c.id);
		const place = slot < 0 ? "待機中" : slot < FRONT_ROW_SIZE ? "パーティ(前列)" : "パーティ(後列)";
		box.append(nav, el("div", "sheet-sub", `${RACES[c.race].name} / ${CLASSES[c.class].name} / ${ALIGNMENT_NAMES[c.alignment]} ・ ${place}`));

		const next = c.level >= MAX_LEVEL ? "—" : `${Math.max(0, expForLevel(c.class, c.level + 1) - c.exp)}`;
		box.append(this.table([
			["レベル", String(c.level)], ["状態", STATUS[c.status]],
			["HP", `${c.hp} / ${c.maxHp}`], ["AC", String(armorClass(c))],
			["経験値", String(c.exp)], ["次のLvまで", next],
		]));

		box.append(el("h3", "", "能力値"), this.table(STAT_KEYS.map((k) => [STAT_NAMES[k], String(c.stats[k])]), "stats3"));

		const atk = attackProfile(c);
		const dice = `${atk.dmg.n}d${atk.dmg.d}${atk.bonus > 0 ? `+${atk.bonus}` : atk.bonus < 0 ? atk.bonus : ""}`;
		box.append(el("h3", "", "戦闘"), this.table([
			["武器", atk.weapon?.name ?? "素手"], ["ダメージ", dice],
			["命中修正", `${atk.toHit >= 0 ? "+" : ""}${atk.toHit}`], ["攻撃回数", String(atk.attacks)],
		]));

		box.append(el("h3", "", `持ち物 ${c.items.length}/${MAX_ITEMS}`), this.items(c));
		const spells = this.spells(c);
		if (spells) box.append(el("h3", "", "呪文"), spells);

		const bag = lootRows(roster);
		if (bag.length > 0) {
			const list = el("ul", "sheet-list");
			list.append(...bag.map((r) => el("li", "", `${r.def.name} ×${r.count}(${r.def.value * r.count}G)`)));
			box.append(el("h3", "", "換金アイテム(パーティ共有)"), list);
		}

		box.append(this.button(`閉じる${keyHint("Esc")}`, () => this.close()));
		this.root.replaceChildren(box);
	}

	private items(c: Character) {
		const list = el("ul", "sheet-list");
		for (const e of c.items) {
			const d = itemDef(e.itemId);
			if (d) list.append(el("li", "", `${e.equipped ? "E " : "　 "}${d.name}(${SLOT_NAMES[d.slot]})`));
		}
		if (!list.childElementCount) list.append(el("li", "", "何も持っていません"));
		return list;
	}

	/** Remaining / maximum slots per spell level, with the spells of each level. Null for non-casters. */
	private spells(c: Character) {
		const max = maxSlots(c.class, c.level);
		if (max.every((n) => n === 0)) return null;
		const known = knownSpells(c);
		const list = el("ul", "sheet-list");
		max.forEach((m, i) => {
			if (m === 0) return;
			const names = known.filter((s) => s.level === i + 1).map((s) => s.name).join("・") || "(呪文なし)";
			list.append(el("li", "", `Lv${i + 1}  残り ${slotsLeft(c, i + 1)}/${m}  ${names}`));
		});
		return list;
	}
}
