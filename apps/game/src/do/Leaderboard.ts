import { DurableObject } from "cloudflare:workers";
import { RECORDS_SHOWN, type ExpeditionRecord, type Rankings } from "@dungeon/shared";

type Row = Record<string, SqlStorageValue>;

/**
 * The records of every player's returned parties, in one shared instance. Rows are written only by
 * PlayerDO, and never carry anything that identifies a player to other players.
 */
export class Leaderboard extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS records(
				player TEXT NOT NULL, seq INTEGER NOT NULL, party_name TEXT NOT NULL, dungeon_name TEXT NOT NULL,
				deepest INTEGER NOT NULL, balance INTEGER NOT NULL, debt INTEGER, wiped INTEGER NOT NULL, at INTEGER NOT NULL,
				PRIMARY KEY (player, seq));
			CREATE INDEX IF NOT EXISTS by_at ON records(at DESC);
			CREATE INDEX IF NOT EXISTS by_deepest ON records(deepest DESC, balance DESC, at DESC);
			CREATE INDEX IF NOT EXISTS by_balance ON records(balance DESC, deepest DESC, at DESC);
		`);
	}

	/** Safe to repeat: a record that is already there is left alone. */
	add(player: string, records: ExpeditionRecord[]): void {
		for (const r of records)
			this.ctx.storage.sql.exec(
				"INSERT OR IGNORE INTO records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
				player, r.seq, r.partyName, r.dungeonName, r.deepest, r.balance, r.debt, r.wiped ? 1 : 0, r.at,
			);
	}

	/** The top lists, with `mine` marking the caller's own rows. */
	rankings(viewer: string): Rankings {
		const top = (order: string) =>
			this.ctx.storage.sql.exec<Row>(`SELECT * FROM records ORDER BY ${order} LIMIT ?`, RECORDS_SHOWN).toArray().map((r) => ({
				partyName: String(r.party_name), dungeonName: String(r.dungeon_name), deepest: Number(r.deepest), balance: Number(r.balance),
				debt: r.debt === null ? null : Number(r.debt), wiped: r.wiped === 1, at: Number(r.at), mine: r.player === viewer,
			}));
		return {
			latest: top("at DESC, seq DESC"),
			deepest: top("deepest DESC, balance DESC, at DESC"),
			richest: top("balance DESC, deepest DESC, at DESC"),
		};
	}
}
