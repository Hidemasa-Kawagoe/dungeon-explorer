import { DurableObject } from "cloudflare:workers";
import {
	addCharacter, createCharacter, createRng, deleteCharacter, emptyRoster, isRoster, renameCharacter, rollBonus,
	setParty, type Character, type CreateInput, type Roster,
} from "@dungeon/shared";

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const ROSTER_KEY = "roster";
const BONUS_KEY = "pendingBonus";

/**
 * One instance per player (named by the anonymous player id). Owns the roster and party.
 *
 * Every method is synchronous and uses the synchronous KV storage API, so each call runs to
 * completion without interleaving with another request: no locking is needed.
 */
export class PlayerDO extends DurableObject<Env> {
	private load(): Roster {
		const r = this.ctx.storage.kv.get(ROSTER_KEY);
		return isRoster(r) ? r : emptyRoster();
	}
	private save(r: Roster) {
		this.ctx.storage.kv.put(ROSTER_KEY, r);
	}

	getRoster(): Roster {
		return this.load();
	}

	/** Roll the bonus points for the next character. Re-rolling replaces the pending roll. */
	rollBonus(): { bonus: number } {
		const bonus = rollBonus(createRng(crypto.getRandomValues(new Uint32Array(1))[0]!));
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
		const roster = this.load();
		const err = setParty(roster, ids);
		if (err) return { ok: false, error: err };
		this.save(roster);
		return { ok: true, roster };
	}
}
