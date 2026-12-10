import {
	ALIGNMENT_NAMES, CLASSES, FRONT_ROW_SIZE, MAX_PARTY, NAME_MAX, RACES, STAT_KEYS, STAT_NAMES, MAX_STAT,
	applyAllocation, canEnterDungeon, eligibleClasses, expForLevel, formation,
	type Alignment, type Character, type ClassId, type RaceId, type Roster, type Stats,
} from "@dungeon/shared";
import * as api from "./api";

type Child = Node | string | null | false;

function h<K extends keyof HTMLElementTagNameMap>(
	tag: K, props: Partial<Record<string, unknown>> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(props)) {
		if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
		else if (k === "class") el.className = String(v);
		else if (v !== undefined && v !== false) (el as unknown as Record<string, unknown>)[k] = v;
	}
	for (const c of children) if (c) el.append(c);
	return el;
}

export const describe = (c: Character) =>
	`${c.name}  ${RACES[c.race].name}/${CLASSES[c.class].name}/${ALIGNMENT_NAMES[c.alignment]}  Lv${c.level}  ${c.status === "dead" ? "戦闘不能" : `HP ${c.hp}/${c.maxHp}`}`;

/** Town: training ground (create/rename/delete), tavern (party), and the way into a dungeon. */
export class Town {
	private message = "";

	constructor(
		private root: HTMLElement,
		private roster: Roster,
		private dungeons: { id: string; label: string }[],
		private onEnter: (dungeonId: string) => void,
	) {}

	show() {
		this.home();
	}

	currentRoster(): Roster {
		return this.roster;
	}

	private render(title: string, ...body: Child[]) {
		this.root.replaceChildren(h("h2", {}, title), ...body.filter((b): b is Node | string => !!b));
		if (this.message) {
			this.root.append(h("div", { class: "msg" }, this.message));
			this.message = "";
		}
	}

	private apply(res: api.Outcome<{ roster: Roster }>, redraw: () => void): boolean {
		if (res.ok) this.roster = res.roster;
		else this.message = res.error;
		redraw();
		return res.ok;
	}

	private partyLine() {
		const { front, back } = formation(this.roster);
		if (front.length === 0) return h("div", { class: "note" }, "パーティはまだ空です。まず訓練所でキャラクターを作り、酒場で仲間に加えましょう。");
		const row = (label: string, cs: Character[]) =>
			h("div", { class: "row-line" }, h("b", {}, label), ...cs.map((c) => h("span", { class: "chip" }, c.name)));
		return h("div", { class: "party-line" }, row("前列", front), back.length ? row("後列", back) : null);
	}

	// ---- town square ------------------------------------------------------
	private home() {
		const ready = canEnterDungeon(this.roster);
		this.render(
			"街",
			this.partyLine(),
			h("button", { onclick: () => this.training() }, "訓練所(キャラクターの作成・管理)"),
			h("button", { onclick: () => this.tavern() }, "酒場(パーティ編成)"),
			h("button", { onclick: () => void this.rest() }, "宿屋で休む(無料・仮)"),
			h("button", { onclick: () => this.dungeonList(), disabled: !ready }, ready ? "ダンジョンへ向かう" : "ダンジョンへ向かう(パーティが必要)"),
		);
	}

	private async rest() {
		const res = await api.rest();
		if (res.ok) {
			this.roster = res.roster;
			this.message = "全員のHPが回復しました";
		} else this.message = res.error;
		this.home();
	}

	private dungeonList() {
		this.render(
			"ダンジョンを選ぶ",
			...(this.dungeons.length
				? this.dungeons.map((d) => h("button", { onclick: () => this.onEnter(d.id) }, d.label))
				: [h("div", { class: "note" }, "公開されているダンジョンがありません。")]),
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}

	// ---- training ground -------------------------------------------------
	private training() {
		const list = this.roster.characters.map((c) => {
			const inParty = this.roster.party.includes(c.id);
			return h(
				"div", { class: "char" },
				h("div", { class: "char-name" }, describe(c), inParty ? h("span", { class: "tag" }, "パーティ") : null),
				h("div", { class: "char-ops" },
					h("button", { onclick: () => this.rename(c) }, "名前変更"),
					h("button", { disabled: inParty, title: inParty ? "パーティから外してください" : "", onclick: () => this.remove(c) }, "削除"),
				),
			);
		});
		this.render(
			"訓練所",
			...(list.length ? list : [h("div", { class: "note" }, "キャラクターがいません。")]),
			h("button", { onclick: () => this.create() }, "新しいキャラクターを作る"),
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}

	private async rename(c: Character) {
		const name = window.prompt("新しい名前", c.name);
		if (name === null) return;
		this.apply(await api.renameCharacter(c.id, name), () => this.training());
	}

	private async remove(c: Character) {
		if (!window.confirm(`${c.name} を削除します。元に戻せません。よろしいですか?`)) return;
		this.apply(await api.deleteCharacter(c.id), () => this.training());
	}

	private create() {
		const form = {
			name: "", race: "human" as RaceId, alignment: "good" as Alignment,
			bonus: null as number | null, add: Object.fromEntries(STAT_KEYS.map((k) => [k, 0])) as Record<string, number>,
			cls: null as ClassId | null,
		};
		const draw = () => {
			const spent = STAT_KEYS.reduce((n, k) => n + form.add[k]!, 0);
			const left = form.bonus === null ? 0 : form.bonus - spent;
			const stats: Stats | string = form.bonus === null ? RACES[form.race].base : applyAllocation(form.race, form.add, spent);
			const eligible = typeof stats === "string" || form.bonus === null ? [] : eligibleClasses(stats, form.alignment);
			if (form.cls && !eligible.includes(form.cls)) form.cls = null;

			const select = <T extends string>(label: string, value: T, options: [T, string][], on: (v: T) => void) =>
				h("label", { class: "field" }, label,
					h("select", { onchange: (e: Event) => { on((e.target as HTMLSelectElement).value as T); reset(); draw(); } },
						...options.map(([v, t]) => h("option", { value: v, selected: v === value }, t))));
			// Changing race/alignment invalidates the allocation, so start over from the roll.
			const reset = () => { form.bonus = null; form.cls = null; for (const k of STAT_KEYS) form.add[k] = 0; };

			const statRows = STAT_KEYS.map((k) => {
				const base = RACES[form.race].base[k];
				return h("div", { class: "stat" },
					h("span", { class: "stat-name" }, STAT_NAMES[k]),
					h("button", { disabled: form.bonus === null || form.add[k]! <= 0, onclick: () => { form.add[k]!--; draw(); } }, "−"),
					h("span", { class: "stat-val" }, String(base + form.add[k]!)),
					h("button", { disabled: form.bonus === null || left <= 0 || base + form.add[k]! >= MAX_STAT, onclick: () => { form.add[k]!++; draw(); } }, "+"),
				);
			});

			const classButtons = (Object.keys(CLASSES) as ClassId[]).map((id) =>
				h("button", {
					class: form.cls === id ? "on" : "", disabled: !eligible.includes(id),
					onclick: () => { form.cls = id; draw(); },
				}, CLASSES[id].name));

			const canCreate = form.bonus !== null && left === 0 && form.cls !== null && form.name.trim() !== "";
			this.render(
				"キャラクター作成",
				h("label", { class: "field" }, "名前",
					h("input", { value: form.name, maxLength: NAME_MAX * 2, oninput: (e: Event) => { form.name = (e.target as HTMLInputElement).value; } })),
				select("種族", form.race, (Object.keys(RACES) as RaceId[]).map((r) => [r, RACES[r].name]), (v) => (form.race = v)),
				select("属性", form.alignment, (Object.keys(ALIGNMENT_NAMES) as Alignment[]).map((a) => [a, ALIGNMENT_NAMES[a]]), (v) => (form.alignment = v)),
				h("button", {
					onclick: async () => {
						const r = await api.rollBonus();
						if (!r.ok) { this.message = r.error; return this.create(); }
						form.bonus = r.bonus;
						for (const k of STAT_KEYS) form.add[k] = 0;
						form.cls = null;
						draw();
					},
				}, form.bonus === null ? "ボーナスポイントを振る" : "振り直す"),
				form.bonus === null ? h("div", { class: "note" }, "ボーナスポイントを振ると、能力値に割り振れます。") : h("div", { class: "bonus" }, `残りポイント: ${left}`),
				h("div", { class: "stats" }, ...statRows),
				h("div", { class: "classes" }, h("b", {}, "職業"), ...classButtons),
				form.bonus !== null && left === 0 && eligible.length === 0
					? h("div", { class: "note" }, "この能力値と属性では、なれる職業がありません。割り振りか属性を変えてください。")
					: null,
				h("button", {
					class: "primary", disabled: !canCreate,
					onclick: async () => {
						const res = await api.createCharacter({ name: form.name, race: form.race, alignment: form.alignment, class: form.cls, allocation: form.add });
						if (res.ok) { this.roster = res.roster; this.message = "キャラクターを作成しました"; this.training(); }
						else { this.message = res.error; draw(); }
					},
				}, "作成する"),
				h("button", { class: "back", onclick: () => this.training() }, "キャンセル"),
			);
		};
		draw();
	}

	// ---- tavern ------------------------------------------------------------
	private tavern() {
		const party = this.roster.party
			.map((id) => this.roster.characters.find((c) => c.id === id))
			.filter((c): c is Character => !!c);
		const waiting = this.roster.characters.filter((c) => !this.roster.party.includes(c.id));
		const set = async (ids: string[]) => this.apply(await api.setParty(ids), () => this.tavern());
		const ids = party.map((c) => c.id);

		const partyRows = party.map((c, i) =>
			h("div", { class: "char" },
				h("div", { class: "char-name" }, h("span", { class: "tag" }, i < FRONT_ROW_SIZE ? "前" : "後"), describe(c)),
				h("div", { class: "char-ops" },
					h("button", { disabled: i === 0, onclick: () => { const a = [...ids]; [a[i - 1], a[i]] = [a[i]!, a[i - 1]!]; void set(a); } }, "↑"),
					h("button", { disabled: i === party.length - 1, onclick: () => { const a = [...ids]; [a[i + 1], a[i]] = [a[i]!, a[i + 1]!]; void set(a); } }, "↓"),
					h("button", { onclick: () => void set(ids.filter((x) => x !== c.id)) }, "外す"),
				)));
		const waitingRows = waiting.map((c) =>
			h("div", { class: "char" },
				h("div", { class: "char-name" }, describe(c), c.level >= 1 ? h("span", { class: "tag dim" }, `次のLvまで ${Math.max(0, expForLevel(c.class, c.level + 1) - c.exp)}`) : null),
				h("div", { class: "char-ops" },
					h("button", { disabled: party.length >= MAX_PARTY, onclick: () => void set([...ids, c.id]) }, "仲間にする"))));
		this.render(
			"酒場",
			h("h3", {}, `パーティ(${party.length}/${MAX_PARTY})— 上から順に 前列${FRONT_ROW_SIZE}人・後列`),
			...(partyRows.length ? partyRows : [h("div", { class: "note" }, "誰もいません。")]),
			h("h3", {}, "待機中"),
			...(waitingRows.length ? waitingRows : [h("div", { class: "note" }, "待機中のキャラクターはいません。")]),
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}
}
