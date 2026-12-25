/** Party names and the records of parties that came back from a dungeon. */
import type { Roster } from "./rpg";

export const PARTY_NAMES = [
	"暁の探索隊", "銀の灯火", "迷宮の狼", "風渡る旅団", "鉄壁の誓い",
	"星追いの一行", "紅の牙", "黄昏の鴉", "蒼き羅針盤", "白樺の盾",
] as const;
export const DEFAULT_PARTY_NAME = "名もなき一行";
export const RECORDS_SHOWN = 5;

export const partyNameOf = (r: Roster) => r.partyName ?? DEFAULT_PARTY_NAME;

export function setPartyName(r: Roster, name: unknown): string | null {
	if (!(PARTY_NAMES as readonly unknown[]).includes(name)) return "選べないパーティ名です";
	r.partyName = name as string;
	return null;
}

export interface ExpeditionRecord {
	/** 1, 2, 3 … in order of return. */
	seq: number;
	partyName: string;
	dungeonName: string;
	/** Deepest floor reached, 0-based. */
	deepest: number;
	/** Gold gained (or lost) between entering and returning. */
	balance: number;
	/** Outstanding loan when the party came back; null for records made before this was kept. */
	debt: number | null;
	/** The whole party fell and was carried home. */
	wiped: boolean;
	at: number;
}

/** A record as everyone sees it on the shared board. */
export type RankedExpedition = Omit<ExpeditionRecord, "seq"> & { mine: boolean };

export interface Rankings {
	latest: RankedExpedition[];
	deepest: RankedExpedition[];
	richest: RankedExpedition[];
}
