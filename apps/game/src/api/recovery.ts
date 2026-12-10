import { error, json, readJson, sameOrigin } from "../http";
import { cookieFor, type PlayerIdentity } from "../player";

/**
 * Recovery codes let a player move to another browser (or recover after clearing cookies).
 * The code is a bearer secret: 16 characters from a 32-letter alphabet (80 bits). Only its SHA-256
 * hash is stored, in KV, pointing at the anonymous player id.
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 16;

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newCode(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
	return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

export const formatCode = (c: string) => c.match(/.{1,4}/g)!.join("-");

/** Accepts what a person might type: any case, with or without dashes/spaces. Returns null if malformed. */
export function normalizeCode(input: unknown): string | null {
	if (typeof input !== "string") return null;
	const c = input.toUpperCase().replace(/[\s-]/g, "");
	return c.length === CODE_LENGTH && [...c].every((ch) => ALPHABET.includes(ch)) ? c : null;
}

/** POST /api/player/recovery/issue: (re)generate this player's code. Any earlier code stops working. */
export async function issueCode(env: Env, who: PlayerIdentity, request: Request): Promise<Response> {
	if (!sameOrigin(request)) return error(403, "cross-origin request rejected");
	const code = newCode();
	const hash = await sha256(code);
	const previous = await env.PLAYER_SAVE.get(`recoverOf:${who.playerId}`);
	if (previous) await env.PLAYER_SAVE.delete(`recover:${previous}`);
	await env.PLAYER_SAVE.put(`recover:${hash}`, who.playerId);
	await env.PLAYER_SAVE.put(`recoverOf:${who.playerId}`, hash);
	return json({ ok: true, code: formatCode(code) }, { headers: { "cache-control": "no-store" } });
}

/** POST /api/player/recovery/redeem {code}: this browser becomes that player. */
export async function redeemCode(env: Env, who: PlayerIdentity, request: Request): Promise<Response> {
	if (!sameOrigin(request)) return error(403, "cross-origin request rejected");
	const body = await readJson(request, 1024);
	if (body instanceof Response) return body;
	const code = normalizeCode((body as { code?: unknown } | null)?.code);
	if (!code) return error(400, "コードの形式が正しくありません");
	const playerId = await env.PLAYER_SAVE.get(`recover:${await sha256(code)}`);
	if (!playerId) return error(404, "コードが見つかりません");
	who.playerId = playerId;
	who.setCookie = cookieFor(playerId); // replaces the anonymous identity this browser just got
	return json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
