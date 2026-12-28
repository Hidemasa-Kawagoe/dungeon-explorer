import {
	ITEMS, ROOMS, SLOT_NAMES, armorBonus, canUse, innCost, itemDef, lootRows, lootValue, reviveChance, reviveCost, sellPrice, BASE_AC,
	type ItemDef, type Room,
	ALIGNMENT_NAMES, CLASSES, FRONT_ROW_SIZE, MAX_PARTY, NAME_MAX, RACES, STAT_KEYS, STAT_NAMES, MAX_STAT,
	applyAllocation, canEnterDungeon, partyNameOf, PARTY_NAMES, type RankedExpedition, type Rankings, debtOf, loanTotals, netWorth, eligibleClasses, expForLevel, formation,
	type Alignment, type Character, type LoanEntry, type LoanKind, type ClassId, type RaceId, type Roster, type Stats,
} from "@dungeon/shared";
import * as api from "./api";
import type { CharacterSheet } from "./sheet";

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
	`${c.name}  ${RACES[c.race].name}/${CLASSES[c.class].name}/${ALIGNMENT_NAMES[c.alignment]}  Lv${c.level}  ${STATUS_TEXT[c.status] ?? `HP ${c.hp}/${c.maxHp}`}`;

const gold = (n: number) => `${n.toLocaleString("ja-JP")}G`;
const STATUS_TEXT: Partial<Record<Character["status"], string>> = { dead: "戦闘不能", ashes: "灰" };
const itemInfo = (d: ItemDef) =>
	d.dmg ? `${d.dmg.n}d${d.dmg.d}${d.dmg.plus ? `+${d.dmg.plus}` : ""}${d.toHit ? ` 命中+${d.toHit}` : ""}` : `AC-${d.ac ?? 0}`;
const classNames = (d: ItemDef) => d.classes.map((c) => CLASSES[c].name).join("・");

/** Town: training ground (create/rename/delete), tavern (party), and the way into a dungeon. */
export class Town {
	private message = "";

	constructor(
		private root: HTMLElement,
		private roster: Roster,
		private dungeons: { id: string; label: string }[],
		private onEnter: (dungeonId: string) => void,
		private sheet: CharacterSheet,
	) {}

	private detail(c: Character, ids = this.roster.characters.map((x) => x.id)) {
		this.sheet.open(this.roster, ids, c.id);
	}

	private detailButton(c: Character) {
		return h("button", { onclick: () => this.detail(c) }, "詳細");
	}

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
			h("div", { class: "row-line" }, h("b", {}, label), ...cs.map((c) => h("button", { class: "chip", title: "詳細を見る", onclick: () => this.detail(c, this.roster.party) }, c.name)));
		return h("div", { class: "party-line" }, row("前列", front), back.length ? row("後列", back) : null);
	}

	// ---- town square ------------------------------------------------------
	private home() {
		const ready = canEnterDungeon(this.roster);
		this.render(
			"街",
			this.goldLine(),
			this.partyNameField(),
			this.partyLine(),
			h("button", { onclick: () => this.training() }, "訓練所(キャラクターの作成・管理)"),
			h("button", { onclick: () => this.tavern() }, "酒場(パーティ編成)"),
			h("button", { onclick: () => this.inn() }, "宿屋(HP回復)"),
			h("button", { onclick: () => this.shop() }, "商店(売買・装備)"),
			h("button", { onclick: () => this.temple() }, "寺院(蘇生)"),
			h("button", { onclick: () => void this.lender() }, "融資所(借入・返済)"),
			h("button", { class: "back", onclick: () => this.recovery() }, "引き継ぎコード"),
			h("button", { onclick: () => this.dungeonList(), disabled: !ready }, ready ? "ダンジョンへ向かう" : "ダンジョンへ向かう(パーティが必要)"),
			this.recordBoard(),
		);
	}

	private partyNameField() {
		const current = partyNameOf(this.roster);
		return h("label", { class: "field" }, "パーティ名",
			h("select", {
				onchange: async (e: Event) => this.apply(await api.setPartyName((e.target as HTMLSelectElement).value), () => this.home()),
			},
				this.roster.partyName ? null : h("option", { value: "", selected: true, disabled: true }, current),
				...PARTY_NAMES.map((n) => h("option", { value: n, selected: n === current }, n))));
	}

	// ---- records of returned parties ----------------------------------------
	private records: Rankings | null = null;
	private recordView: keyof Rankings = "latest";

	/** Filled in once the records arrive; switching tabs redraws only this box. */
	private recordBoard() {
		const box = h("div", { class: "records" });
		const tabs: [keyof Rankings, string][] = [["latest", "最新"], ["deepest", "到達階層順"], ["richest", "収支順"]];
		const row = (e: RankedExpedition, i: number) =>
			h("div", { class: "char loan-entry" },
				h("div", { class: "char-name" }, `${this.recordView === "latest" ? "" : `${i + 1}. `}${e.partyName}`, e.mine ? h("span", { class: "tag" }, "自分") : null, e.wiped ? h("span", { class: "tag" }, "全滅") : null),
				h("div", { class: "record-line" },
					h("span", {}, `到達 ${e.deepest + 1}F`),
					h("b", { class: e.balance < 0 ? "minus" : "" }, `収支 ${e.balance > 0 ? "+" : ""}${gold(e.balance)}`),
					h("span", {}, `借入 ${e.debt === null ? "—" : gold(e.debt)}`),
					h("span", { class: "note" }, `${e.dungeonName} ・ ${new Date(e.at).toLocaleString("ja-JP")}`)));
		const draw = () => {
			const list = this.records?.[this.recordView];
			box.replaceChildren(
				h("h3", {}, "帰還したパーティ(全プレイヤー)"),
				h("div", { class: "record-tabs" }, ...tabs.map(([key, label]) =>
					h("button", { class: key === this.recordView ? "on" : "", onclick: () => { this.recordView = key; draw(); } }, label))),
				...(list === undefined ? [h("div", { class: "note" }, "読み込み中…")]
					: list.length ? list.map(row) : [h("div", { class: "note" }, "まだ帰還した記録はありません。")]));
		};
		draw();
		if (!this.records) api.getExpeditions().then((r) => { this.records = r; draw(); }, () => box.append(h("div", { class: "msg" }, "記録を読み込めませんでした")));
		return box;
	}

	private goldLine() {
		const debt = debtOf(this.roster);
		return h("div", { class: "gold" }, `所持金 ${gold(this.roster.gold)}${debt > 0 ? `(借入残高 ${gold(debt)})` : ""}`);
	}

	private async act<T extends { roster: Roster }>(p: Promise<api.Outcome<T>>, redraw: () => void, ok?: (r: T) => string) {
		const res = await p;
		if (res.ok) {
			this.roster = res.roster;
			if (ok) this.message = ok(res);
		} else this.message = res.error;
		redraw();
	}

	// ---- inn ---------------------------------------------------------------
	private inn() {
		const rows = this.roster.characters.map((c) => {
			const hurt = c.status === "ok" && c.hp < c.maxHp;
			const room = (r: Room) => {
				const cost = innCost(c, r);
				return h("button", { disabled: !hurt || this.roster.gold < cost, onclick: () => void this.act(api.stayAtInn(c.id, r), () => this.inn(), () => `${c.name}は${ROOMS[r].name}で休んだ`) },
					`${ROOMS[r].name} ${cost}G`);
			};
			return h("div", { class: "char" }, h("div", { class: "char-name" }, describe(c)),
				c.status === "ok" ? h("div", { class: "char-ops" }, room("common"), room("private")) : h("span", { class: "tag" }, "寺院へ"));
		});
		this.render(
			"宿屋", this.goldLine(),
			h("div", { class: "note" }, "相部屋はHP半分、個室は全回復。料金はレベルに比例します。"),
			...(rows.length ? rows : [h("div", { class: "note" }, "キャラクターがいません。")]),
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}

	// ---- temple ------------------------------------------------------------
	private temple() {
		const dead = this.roster.characters.filter((c) => c.status !== "ok");
		const rows = dead.map((c) => {
			const cost = reviveCost(c);
			return h("div", { class: "char" },
				h("div", { class: "char-name" }, describe(c), h("span", { class: "tag dim" }, `成功率 ${Math.round(reviveChance(c) * 100)}%`)),
				h("div", { class: "char-ops" },
					h("button", {
						disabled: this.roster.gold < cost,
						onclick: () => {
							const warn = c.status === "ashes" ? "失敗するとこのキャラクターは永遠に失われます。" : "失敗すると灰になります。";
							if (window.confirm(`${c.name}を蘇生します(${cost}G)。${warn}よろしいですか?`)) void this.act(api.revive(c.id), () => this.temple(), (r) => r.message);
						},
					}, `蘇生 ${cost}G`)));
		});
		this.render(
			"寺院", this.goldLine(),
			...(rows.length ? rows : [h("div", { class: "note" }, "蘇生が必要なキャラクターはいません。")]),
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}

	// ---- lender ------------------------------------------------------------
	private loanAmount = "";

	private async lender(older?: { entries: LoanEntry[]; more: boolean }) {
		let history = older;
		try {
			history ??= await api.loanHistory();
		} catch {
			this.message = "履歴を読み込めませんでした";
		}
		const t = loanTotals(this.roster);
		const debt = debtOf(this.roster);
		const net = netWorth(this.roster);
		const input = h("input", {
			type: "number", min: "1", step: "1", inputMode: "numeric", value: this.loanAmount, placeholder: "金額",
			oninput: () => { this.loanAmount = input.value; },
		});
		const trade = async (kind: LoanKind, amount: number) => {
			const res = await api.loan(kind, amount);
			if (res.ok) {
				this.roster = res.roster;
				this.loanAmount = "";
				this.message = kind === "borrow" ? `${gold(amount)} を借りた` : `${gold(amount)} を返済した`;
			} else this.message = res.error;
			await this.lender();
		};
		const repayAll = Math.min(debt, this.roster.gold);
		const more = history?.more ? h("button", {
			onclick: async () => {
				const page = await api.loanHistory(history!.entries.at(-1)!.seq);
				await this.lender({ entries: [...history!.entries, ...page.entries], more: page.more });
			},
		}, "さらに古い履歴を表示") : null;
		const line = (label: string, value: string, cls = "") => h("div", { class: "ledger-line" }, h("span", {}, label), h("b", { class: cls }, value));
		this.render(
			"融資所",
			h("div", { class: "ledger" },
				line("所持金", gold(this.roster.gold)),
				line("借入残高", gold(debt)),
				line("収支(所持金 − 借入残高)", `${net > 0 ? "+" : ""}${gold(net)}`, net < 0 ? "minus" : ""),
				line("借入総額 / 返済総額", `${gold(t.borrowed)} / ${gold(t.repaid)}`)),
			h("div", { class: "note" }, "融資額に上限はありません。利息はかかりません。"),
			h("label", { class: "field" }, "金額", input),
			h("button", { onclick: () => void trade("borrow", Number(input.value)) }, "借りる"),
			h("button", { disabled: debt === 0, onclick: () => void trade("repay", Number(input.value)) }, "返済する"),
			h("button", { disabled: repayAll === 0, onclick: () => void trade("repay", repayAll) }, repayAll < debt ? `返せるだけ返済(${gold(repayAll)})` : `全額返済(${gold(repayAll)})`),
			h("h3", {}, `履歴(${t.count}件)`),
			...(history?.entries.length
				? history.entries.map((e) => h("div", { class: "char loan-entry" },
					h("div", { class: "char-name" }, `${e.kind === "borrow" ? "借入 +" : "返済 −"}${gold(e.amount)}`, h("span", { class: "tag dim" }, new Date(e.at).toLocaleString("ja-JP"))),
					h("div", { class: "note" }, `所持金 ${gold(e.gold)} / 借入残高 ${gold(e.debt)}`)))
				: [h("div", { class: "note" }, "取引はまだありません。")]),
			more,
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}

	// ---- shop & equipment ---------------------------------------------------
	/** Selling the treasures the party brought back. */
	private lootSection() {
		const rows = lootRows(this.roster);
		const redraw = () => this.shop();
		const sell = (itemId: string, count: number, text: string) => void this.act(api.sellLoot(itemId, count), redraw, () => text);
		const total = lootValue(this.roster);
		return [
			h("h3", {}, "換金アイテム"),
			...rows.map(({ def, count }) =>
				h("div", { class: "char" },
					h("div", { class: "char-name" }, `${def.name} ×${count}`, h("span", { class: "tag dim" }, `1個 ${gold(def.value)}`)),
					h("div", { class: "char-ops" },
						h("button", { onclick: () => sell(def.id, 1, `${def.name}を ${gold(def.value)} で売った`) }, "1個売る"),
						count > 1 ? h("button", { onclick: () => sell(def.id, count, `${def.name}×${count}を ${gold(def.value * count)} で売った`) }, "全部売る") : null))),
			rows.length === 0
				? h("div", { class: "note" }, "換金できるアイテムはありません。宝箱やモンスターから手に入ります。")
				: h("button", { onclick: () => void this.act(api.sellLoot(), redraw, () => `まとめて ${gold(total)} で換金した`) }, `すべて換金する(+${gold(total)})`),
		];
	}

	private shopChar: string | null = null;

	private shop() {
		const chars = this.roster.characters;
		if (chars.length === 0) {
			this.render("商店", this.goldLine(), ...this.lootSection(), h("div", { class: "note" }, "キャラクターがいません。"), h("button", { class: "back", onclick: () => this.home() }, "戻る"));
			return;
		}
		const c = chars.find((x) => x.id === this.shopChar) ?? chars[0]!;
		this.shopChar = c.id;
		const redraw = () => this.shop();

		const picker = h("label", { class: "field" }, "対象",
			h("select", { onchange: (e: Event) => { this.shopChar = (e.target as HTMLSelectElement).value; this.shop(); } },
				...chars.map((x) => h("option", { value: x.id, selected: x.id === c.id }, x.name))));
		const mine = c.items.map((e, i) => {
			const d = itemDef(e.itemId);
			if (!d) return null;
			return h("div", { class: "char" },
				h("div", { class: "char-name" }, `${d.name}`, h("span", { class: "tag dim" }, `${SLOT_NAMES[d.slot]} ${itemInfo(d)}`), e.equipped ? h("span", { class: "tag" }, "装備中") : null),
				h("div", { class: "char-ops" },
					h("button", { disabled: !e.equipped && !canUse(c, d.id), onclick: () => void this.act(api.toggleEquip(c.id, i), redraw) }, e.equipped ? "外す" : "装備"),
					h("button", { onclick: () => void this.act(api.sell(c.id, i), redraw, () => `${d.name}を ${sellPrice(d)}G で売った`) }, `売る ${sellPrice(d)}G`)));
		});
		const goods = Object.values(ITEMS).map((d) =>
			h("div", { class: "char" },
				h("div", { class: "char-name" }, d.name, h("span", { class: "tag dim" }, `${SLOT_NAMES[d.slot]} ${itemInfo(d)}`), h("span", { class: "tag dim" }, classNames(d))),
				h("div", { class: "char-ops" },
					h("button", { disabled: this.roster.gold < d.price || c.items.length >= 8, onclick: () => void this.act(api.buy(c.id, d.id), redraw, () => `${d.name}を買った`) }, `買う ${d.price}G`))));
		this.render(
			"商店", this.goldLine(), ...this.lootSection(), picker,
			h("div", { class: "note" }, `${describe(c)} / AC ${BASE_AC - armorBonus(c.items)} / 持ち物 ${c.items.length}/8`),
			h("h3", {}, "持ち物"),
			...(mine.some(Boolean) ? mine : [h("div", { class: "note" }, "何も持っていません。")]),
			h("h3", {}, "商品"),
			...goods,
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
	}

	// ---- recovery code -----------------------------------------------------
	private recovery() {
		const out = h("div", { class: "code" });
		const input = h("input", { placeholder: "XXXX-XXXX-XXXX-XXXX", maxLength: 24 });
		this.render(
			"引き継ぎコード",
			h("div", { class: "note" }, "別のブラウザやスマホで続きを遊ぶためのコードです。コードを知っている人は誰でもこのデータを引き継げるので、他人に見せないでください。"),
			h("button", {
				onclick: async () => {
					const res = await api.issueRecoveryCode();
					out.textContent = res.ok ? res.code : res.error;
					if (res.ok) out.append(h("div", { class: "note" }, "このコードは今だけ表示されます。控えてください。発行し直すと古いコードは使えなくなります。"));
				},
			}, "コードを発行する"),
			out,
			h("label", { class: "field" }, "コードで復元", input),
			h("button", {
				onclick: async () => {
					if (!window.confirm("このブラウザのデータは、コードのデータに置き換わります。よろしいですか?")) return;
					const res = await api.redeemRecoveryCode(input.value);
					if (res.ok) location.reload();
					else { this.message = res.error; this.recovery(); }
				},
			}, "復元する"),
			h("button", { class: "back", onclick: () => this.home() }, "戻る"),
		);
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
					this.detailButton(c),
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
					this.detailButton(c),
					h("button", { disabled: i === 0, onclick: () => { const a = [...ids]; [a[i - 1], a[i]] = [a[i]!, a[i - 1]!]; void set(a); } }, "↑"),
					h("button", { disabled: i === party.length - 1, onclick: () => { const a = [...ids]; [a[i + 1], a[i]] = [a[i]!, a[i + 1]!]; void set(a); } }, "↓"),
					h("button", { onclick: () => void set(ids.filter((x) => x !== c.id)) }, "外す"),
				)));
		const waitingRows = waiting.map((c) =>
			h("div", { class: "char" },
				h("div", { class: "char-name" }, describe(c), c.level >= 1 ? h("span", { class: "tag dim" }, `次のLvまで ${Math.max(0, expForLevel(c.class, c.level + 1) - c.exp)}`) : null),
				h("div", { class: "char-ops" },
					this.detailButton(c),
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
