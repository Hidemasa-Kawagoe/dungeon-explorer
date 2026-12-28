import type { Step,
	CellEvent, Combat, CombatEvent, Destination, DungeonIndexEntry, DungeonManifest, Floor, Outcome as CombatOutcome, PlayerSave, Roster, LoanEntry, LoanKind, Rankings } from "@dungeon/shared";

async function get<T>(url: string): Promise<T> {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${url}: ${res.status}`);
	return (await res.json()) as T;
}

export const listDungeons = () => get<DungeonIndexEntry[]>("/api/dungeons");
export const getManifest = (id: string) => get<DungeonManifest>(`/api/dungeons/${id}`);
export const getFloor = (id: string, n: number, rev: number) =>
	get<Floor>(`/api/dungeons/${id}/floors/${n}?rev=${rev}`);
export const getSave = (id: string) => get<PlayerSave | null>(`/api/save/${id}`);

export type SaveBody = Pick<PlayerSave, "dungeonRevision" | "position" | "visited" | "openedChests" | "inventory">;

export async function putSave(id: string, body: SaveBody, keepalive = false): Promise<boolean> {
	try {
		const res = await fetch(`/api/save/${id}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
			keepalive,
		});
		return res.ok;
	} catch {
		return false; // offline etc.: the next save will retry with the full state
	}
}

// ---- roster / party ---------------------------------------------------------

export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function send<T>(path: string, method: string, body?: unknown): Promise<Outcome<T>> {
	try {
		const res = await fetch(`/api/player${path}`, {
			method,
			headers: body === undefined ? undefined : { "content-type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
		if (!res.ok) return { ok: false, error: typeof data.error === "string" ? data.error : `エラー (${res.status})` };
		return { ok: true, ...data } as Outcome<T>;
	} catch {
		return { ok: false, error: "通信に失敗しました" };
	}
}

export const getPlayer = () => get<{ roster: Roster; combat: Combat | null }>("/api/player");
export const rollBonus = () => send<{ bonus: number }>("/roll", "POST");
export const createCharacter = (body: unknown) => send<{ roster: Roster }>("/characters", "POST", body);
export const deleteCharacter = (id: string) => send<{ roster: Roster }>(`/characters/${id}`, "DELETE");
export const renameCharacter = (id: string, name: string) => send<{ roster: Roster }>(`/characters/${id}`, "PATCH", { name });
export const setParty = (ids: string[]) => send<{ roster: Roster }>("/party", "PUT", { ids });
export const setPartyName = (name: string) => send<{ roster: Roster }>("/party-name", "POST", { name });
export const startExpedition = (dungeonId: string) => send<object>("/expedition/start", "POST", { dungeonId });
export const returnExpedition = () => send<object>("/expedition/return", "POST");
export const getExpeditions = () => get<Rankings>("/api/player/expedition");
export const loan = (kind: LoanKind, amount: number) => send<{ roster: Roster }>("/loan", "POST", { kind, amount });
export const loanHistory = (before?: number) =>
	get<{ entries: LoanEntry[]; more: boolean }>(`/api/player/loan${before ? `?before=${before}` : ""}`);
export const stayAtInn = (characterId: string, room: string) => send<{ roster: Roster }>("/inn", "POST", { characterId, room });
export const revive = (characterId: string) =>
	send<{ roster: Roster; outcome: "revived" | "ashes" | "lost"; message: string }>("/temple", "POST", { characterId });
export const buy = (characterId: string, itemId: string) => send<{ roster: Roster }>("/shop/buy", "POST", { characterId, itemId });
export const sell = (characterId: string, index: number) => send<{ roster: Roster }>("/shop/sell", "POST", { characterId, index });
export const sellLoot = (itemId?: string, count?: number) => send<{ roster: Roster }>("/shop/sell-loot", "POST", { itemId, count });
export const openedChests = (dungeonId: string) => get<{ opened: string[] }>(`/api/player/chest?dungeonId=${dungeonId}`);
export const openChest = (dungeonId: string, floor: number, x: number, y: number) =>
	send<{ itemId: string | null; roster: Roster }>("/chest", "POST", { dungeonId, floor, x, y });
export const toggleEquip = (characterId: string, index: number) => send<{ roster: Roster }>("/equip", "POST", { characterId, index });
export const step = (dungeonId: string, floor: number) =>
	send<{ encounter: boolean; combat: Combat | null }>("/step", "POST", { dungeonId, floor });
export interface RoundReply {
	combat: Combat | null;
	outcome: CombatOutcome;
	events: CombatEvent[];
	roster: Roster;
}
export const combatRound = (body: unknown) => send<RoundReply>("/combat/round", "POST", body);
export const castSpell = (casterId: string, spellId: string, targetId: string) =>
	send<{ roster: Roster; message: string }>("/cast", "POST", { casterId, spellId, targetId });

// ---- cell events / recovery ----------------------------------------------------

export type EventOutcome =
	| { kind: "none" }
	| { kind: "message"; text: string }
	| { kind: "damage"; text: string; roster: Roster; wipe: boolean }
	| { kind: "move"; to: Destination; text: string; roster: Roster; wipe: boolean }
	| { kind: "spin"; dir: 0 | 1 | 2 | 3 }
	| { kind: "boss"; combat: Combat; text: string };

export const stepOnEvent = (dungeonId: string, floor: number, x: number, y: number) =>
	send<{ outcome: EventOutcome }>("/event", "POST", { dungeonId, floor, x, y });

export const issueRecoveryCode = () => send<{ code: string }>("/recovery/issue", "POST", {});
export const redeemRecoveryCode = (code: string) => send<object>("/recovery/redeem", "POST", { code });
export type { CellEvent };

// ---- scenario ----------------------------------------------------------------------

export interface ScenarioOutput {
	started: boolean;
	steps: Step[];
	choice: { prompt: string; options: string[] } | null;
	truncated: boolean;
}

/** Play the scene of the cell event at (x,y), or the floor's onEnter scene when x/y are omitted. */
export const startScenario = (dungeonId: string, floor: number, x?: number, y?: number) =>
	send<{ scenario: ScenarioOutput }>("/scenario/start", "POST", { dungeonId, floor, ...(x === undefined ? {} : { x, y }) });
export const chooseScenario = (dungeonId: string, index: number) =>
	send<{ scenario: ScenarioOutput }>("/scenario/choose", "POST", { dungeonId, index });
