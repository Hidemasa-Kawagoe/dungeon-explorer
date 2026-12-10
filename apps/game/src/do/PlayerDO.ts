import { DurableObject } from "cloudflare:workers";
import {
	ENCOUNTER_RATE, ID_PATTERN, bossFlag, generateFixedEncounter, encounterTableFor, addCharacter, buyItem, castField, createCharacter, createRng, deleteCharacter, emptyRoster, generateEncounter,
	isAlive, normalizeRoster, parseRoundInput, renameCharacter, resolveRound, reviveAtTemple, rollBonus, rollEncounterStep,
	sellItem, setParty, stayAtInn, toggleEquip,
	type CellEvent, type Character, type Combat, type Destination, type EncounterConfig, type CombatEvent, type CreateInput, type Outcome, type Roster,
} from "@dungeon/shared";

export type EventOutcome =
	| { kind: "none" }
	| { kind: "message"; text: string }
	| { kind: "damage"; text: string; roster: Roster; wipe: boolean }
	| { kind: "move"; to: Destination; text: string; roster: Roster; wipe: boolean }
	| { kind: "spin"; dir: 0 | 1 | 2 | 3 }
	| { kind: "boss"; combat: Combat; text: string };

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const ROSTER_KEY = "roster";
const BONUS_KEY = "pendingBonus";
const COMBAT_KEY = "combat";

const BUSY = "戦闘中です";
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;

/**
 * One instance per player (named by the anonymous player id). Owns the roster and party.
 *
 * Every method is synchronous and uses the synchronous KV storage API, so each call runs to
 * completion without interleaving with another request: no locking is needed.
 */
export class PlayerDO extends DurableObject<Env> {
	private load(): Roster {
		return normalizeRoster(this.ctx.storage.kv.get(ROSTER_KEY)) ?? emptyRoster();
	}
	private save(r: Roster) {
		this.ctx.storage.kv.put(ROSTER_KEY, r);
	}

	private loadCombat(): Combat | null {
		const c = this.ctx.storage.kv.get<Combat>(COMBAT_KEY);
		return c && typeof c === "object" && Array.isArray(c.groups) ? c : null;
	}

	getRoster(): Roster {
		return this.load();
	}

	/** Roster plus the fight in progress (if any), so a reload resumes it. */
	getState(): { roster: Roster; combat: Combat | null } {
		return { roster: this.load(), combat: this.loadCombat() };
	}

	/**
	 * The player walked one step forward. Decides, on the server, whether a fight starts.
	 * Idempotent while a fight is in progress (returns that fight).
	 */
	step(dungeonId: unknown, floor: unknown, cfg: EncounterConfig | null = null): Result<{ encounter: boolean; combat: Combat | null }> {
		if (typeof dungeonId !== "string" || !ID_PATTERN.test(dungeonId)) return { ok: false, error: "dungeonId が不正です" };
		if (!Number.isInteger(floor) || (floor as number) < 0 || (floor as number) > 19) return { ok: false, error: "floor が不正です" };
		const existing = this.loadCombat();
		if (existing) return { ok: true, encounter: true, combat: existing };
		const roster = this.load();
		const members = roster.party.map((id) => roster.characters.find((c) => c.id === id)).filter((c): c is Character => !!c);
		if (!members.some(isAlive)) return { ok: true, encounter: false, combat: null };
		const rng = createRng(randomSeed());
		const table = encounterTableFor(floor as number, cfg);
		if (table.length === 0 || !rollEncounterStep(rng, cfg ? cfg.rate : ENCOUNTER_RATE)) return { ok: true, encounter: false, combat: null };
		const combat = generateEncounter(dungeonId, floor as number, rng, table);
		this.ctx.storage.kv.put(COMBAT_KEY, combat);
		return { ok: true, encounter: true, combat };
	}

	/** Resolve one round of the fight in progress. */
	combatRound(raw: unknown): Result<{
		combat: Combat | null; outcome: Outcome; events: CombatEvent[]; roster: Roster; rewards?: { exp: number; gold: number };
	}> {
		const combat = this.loadCombat();
		if (!combat) return { ok: false, error: "戦闘中ではありません" };
		const input = parseRoundInput(raw);
		if (typeof input === "string") return { ok: false, error: input };
		const roster = this.load();
		const members = roster.party.map((id) => roster.characters.find((c) => c.id === id)).filter((c): c is Character => !!c);
		const r = resolveRound(combat, members, input);
		// Write the updated characters back into the roster (formation order is unchanged).
		for (const updated of r.party) {
			const i = roster.characters.findIndex((c) => c.id === updated.id);
			if (i >= 0) roster.characters[i] = updated;
		}
		if (r.rewards) roster.gold += r.rewards.gold;
		if (r.outcome === "victory" && combat.fixed) this.markCleared(combat.dungeonId, combat.fixed);
		if (r.outcome === "wipe") roster.gold = Math.floor(roster.gold / 2);
		this.save(roster);
		if (r.combat) this.ctx.storage.kv.put(COMBAT_KEY, r.combat);
		else this.ctx.storage.kv.delete(COMBAT_KEY);
		return { ok: true, combat: r.combat, outcome: r.outcome, events: r.events, roster, ...(r.rewards ? { rewards: r.rewards } : {}) };
	}

	private cleared(dungeonId: string): string[] {
		const v = this.ctx.storage.kv.get<string[]>(`cleared:${dungeonId}`);
		return Array.isArray(v) ? v : [];
	}
	private markCleared(dungeonId: string, flag: string) {
		const list = this.cleared(dungeonId);
		if (!list.includes(flag)) this.ctx.storage.kv.put(`cleared:${dungeonId}`, [...list, flag].slice(-200));
	}

	/**
	 * The player stepped onto a cell that the (server-verified) floor data says holds `ev`.
	 * Damage and bosses change server-owned state; moves and spins are returned for the client to apply.
	 */
	applyEvent(dungeonId: string, floor: number, x: number, y: number, ev: CellEvent): Result<{ outcome: EventOutcome }> {
		if (this.loadCombat()) return { ok: true, outcome: { kind: "none" } };
		const roster = this.load();
		const members = roster.party.map((id) => roster.characters.find((c) => c.id === id)).filter((c): c is Character => !!c);
		const hurt = (amount: number): { text: string; wipe: boolean } => {
			const lines: string[] = [];
			for (const c of members.filter(isAlive)) {
				c.hp = Math.max(0, c.hp - amount);
				if (c.hp === 0) {
					c.status = "dead";
					lines.push(`${c.name}は倒れた`);
				}
			}
			if (members.length > 0 && !members.some(isAlive)) {
				for (const c of members) { c.status = "ok"; c.hp = c.maxHp; }
				roster.gold = Math.floor(roster.gold / 2);
				return { text: "パーティは全滅した… 街へ運び戻された", wipe: true };
			}
			return { text: [`全員が${amount}のダメージを受けた`, ...lines].join(" "), wipe: false };
		};
		switch (ev.type) {
			case "message":
				return { ok: true, outcome: { kind: "message", text: ev.text } };
			case "spinner":
				return { ok: true, outcome: { kind: "spin", dir: Math.floor(createRng(randomSeed())() * 4) as 0 | 1 | 2 | 3 } };
			case "teleport":
				return { ok: true, outcome: { kind: "move", to: ev.to, text: "転送された!", roster, wipe: false } };
			case "damage": {
				const r = hurt(ev.amount);
				this.save(roster);
				return { ok: true, outcome: { kind: "damage", text: r.text, roster, wipe: r.wipe } };
			}
			case "pit": {
				const r = ev.amount > 0 ? hurt(ev.amount) : { text: "", wipe: false };
				this.save(roster);
				return { ok: true, outcome: { kind: "move", to: ev.to, text: `落とし穴だ! ${r.text}`.trim(), roster, wipe: r.wipe } };
			}
			case "boss": {
				const flag = bossFlag(floor, x, y);
				if (this.cleared(dungeonId).includes(flag) || !members.some(isAlive)) return { ok: true, outcome: { kind: "none" } };
				const combat = generateFixedEncounter(dungeonId, floor, flag, ev.monsters, createRng(randomSeed()));
				this.ctx.storage.kv.put(COMBAT_KEY, combat);
				return { ok: true, outcome: { kind: "boss", combat, text: ev.text ?? "" } };
			}
		}
	}

	/** Run a town service on the roster; refused mid-fight. Saves only when the service succeeds. */
	private service(fn: (roster: Roster) => string | null): Result<{ roster: Roster }> {
		if (this.loadCombat()) return { ok: false, error: BUSY };
		const roster = this.load();
		const err = fn(roster);
		if (err) return { ok: false, error: err };
		this.save(roster);
		return { ok: true, roster };
	}

	stayAtInn(characterId: unknown, room: unknown) {
		return this.service((r) => stayAtInn(r, characterId, room));
	}
	buyItem(characterId: unknown, itemId: unknown) {
		return this.service((r) => buyItem(r, characterId, itemId));
	}
	sellItem(characterId: unknown, index: unknown) {
		return this.service((r) => sellItem(r, characterId, index));
	}
	toggleEquip(characterId: unknown, index: unknown) {
		return this.service((r) => toggleEquip(r, characterId, index));
	}

	/** Cast a heal/revive spell from the party menu (the dice are rolled here). */
	cast(casterId: unknown, spellId: unknown, targetId: unknown): Result<{ roster: Roster; message: string }> {
		if (this.loadCombat()) return { ok: false, error: BUSY };
		const roster = this.load();
		const res = castField(roster, casterId, spellId, targetId, createRng(randomSeed()));
		if (!res.ok) return res;
		this.save(roster);
		return { ok: true, roster, message: res.message };
	}

	/** Temple revival: the dice are rolled here, on the server. */
	revive(characterId: unknown): Result<{ roster: Roster; outcome: "revived" | "ashes" | "lost"; message: string }> {
		if (this.loadCombat()) return { ok: false, error: BUSY };
		const roster = this.load();
		const res = reviveAtTemple(roster, characterId, createRng(randomSeed()));
		if (!res.ok) return res;
		this.save(roster);
		return { ok: true, roster, outcome: res.outcome, message: res.message };
	}

	/** Roll the bonus points for the next character. Re-rolling replaces the pending roll. */
	rollBonus(): { bonus: number } {
		const bonus = rollBonus(createRng(randomSeed()));
		this.ctx.storage.kv.put(BONUS_KEY, bonus);
		return { bonus };
	}

	createCharacter(input: Omit<CreateInput, "id">): Result<{ character: Character; roster: Roster }> {
		const bonus = this.ctx.storage.kv.get(BONUS_KEY);
		if (typeof bonus !== "number") return { ok: false, error: "先にボーナスポイントを振ってください" };
		const roster = this.load();
		const c = createCharacter({ ...input, id: crypto.randomUUID() }, bonus);
		if (typeof c === "string") return { ok: false, error: c };
		const err = addCharacter(roster, c);
		if (err) return { ok: false, error: err };
		this.save(roster);
		this.ctx.storage.kv.delete(BONUS_KEY); // a roll is good for exactly one character
		return { ok: true, character: c, roster };
	}

	deleteCharacter(id: string): Result<{ roster: Roster }> {
		if (this.loadCombat()) return { ok: false, error: BUSY };
		const roster = this.load();
		const err = deleteCharacter(roster, id);
		if (err) return { ok: false, error: err };
		this.save(roster);
		return { ok: true, roster };
	}

	renameCharacter(id: string, name: unknown): Result<{ roster: Roster }> {
		const roster = this.load();
		const err = renameCharacter(roster, id, name);
		if (err) return { ok: false, error: err };
		this.save(roster);
		return { ok: true, roster };
	}

	setParty(ids: unknown): Result<{ roster: Roster }> {
		if (this.loadCombat()) return { ok: false, error: BUSY };
		const roster = this.load();
		const err = setParty(roster, ids);
		if (err) return { ok: false, error: err };
		this.save(roster);
		return { ok: true, roster };
	}
}
