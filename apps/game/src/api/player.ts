import { ID_PATTERN, eventKey, eventProblem, encounterProblem } from "@dungeon/shared";
import { loadFloor, loadScenario } from "../dungeonData";
import { issueCode, redeemCode } from "./recovery";
import { error, json, readJson, sameOrigin } from "../http";
import type { PlayerIdentity } from "../player";
import type { Result } from "../do/PlayerDO";

const MAX_BODY = 4 * 1024;
const noStore = { headers: { "cache-control": "no-store" } };

const stub = (env: Env, who: PlayerIdentity) => env.PLAYER.getByName(who.playerId);

function fromResult(r: Result<object>): Response {
	return r.ok ? json(r, noStore) : error(400, r.error);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * /api/player                       GET    roster + party
 * /api/player/roll                  POST   roll bonus points for the next character
 * /api/player/characters            POST   create (uses the pending roll)
 * /api/player/characters/:id        DELETE | PATCH {name}
 * /api/player/party                 PUT    {ids}
 * /api/player/inn                   POST   {characterId, room}
 * /api/player/temple                POST   {characterId} revive (server rolls the dice)
 * /api/player/shop/buy              POST   {characterId, itemId}
 * /api/player/shop/sell             POST   {characterId, index}
 * /api/player/cast                  POST   {casterId, spellId, targetId} heal/revive outside battle
 * /api/player/equip                 POST   {characterId, index} toggle equip
 * /api/player/step                  POST   {dungeonId, floor} one step taken; may start a fight
 * /api/player/scenario/start       POST   {dungeonId, floor, x?, y?} play the scene of that cell event (or the floor's onEnter)
 * /api/player/scenario/choose      POST   {dungeonId, index} answer the pending choice
 * /api/player/event                 POST   {dungeonId, floor, x, y} stepped on an event cell (server verifies it)
 * /api/player/recovery/issue        POST   new recovery code (replaces the old one)
 * /api/player/recovery/redeem       POST   {code} become that player (sets the cookie)
 * /api/player/combat/round          POST   {run?, actions?} resolve one round
 */
export async function handlePlayer(request: Request, env: Env, who: PlayerIdentity, rest: string[]): Promise<Response> {
	const method = request.method;
	const [a, id] = rest;

	if (!a) {
		if (method !== "GET") return error(405, "method not allowed");
		return json(await stub(env, who).getState(), noStore); // { roster, combat }
	}
	if (method === "GET" || method === "HEAD") return error(405, "method not allowed");
	if (!sameOrigin(request)) return error(403, "cross-origin request rejected");

	if (a === "recovery" && rest.length === 2 && method === "POST") {
		if (id === "issue") return issueCode(env, who, request);
		if (id === "redeem") return redeemCode(env, who, request);
	}

	if (a === "roll" && !id && method === "POST") return json(await stub(env, who).rollBonus(), noStore);

	if ((a === "inn" || a === "temple" || a === "equip" || a === "cast") && !id && method === "POST") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		if (!isObj(body)) return error(400, "body must be an object");
		const p = stub(env, who);
		if (a === "inn") return fromResult(await p.stayAtInn(body.characterId, body.room));
		if (a === "cast") return fromResult(await p.cast(body.casterId, body.spellId, body.targetId));
		if (a === "temple") return fromResult(await p.revive(body.characterId));
		return fromResult(await p.toggleEquip(body.characterId, body.index));
	}

	if (a === "shop" && (id === "buy" || id === "sell") && rest.length === 2 && method === "POST") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		if (!isObj(body)) return error(400, "body must be an object");
		const p = stub(env, who);
		return fromResult(id === "buy" ? await p.buyItem(body.characterId, body.itemId) : await p.sellItem(body.characterId, body.index));
	}

	if (a === "step" && !id && method === "POST") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		if (!isObj(body)) return error(400, "body must be an object");
		// The floor's own encounter settings come from the published data, never from the client.
		const f = typeof body.dungeonId === "string" ? await loadFloor(env, body.dungeonId, Number(body.floor)) : null;
		const cfg = f?.encounter && !encounterProblem(f.encounter) ? f.encounter : null;
		return fromResult(await stub(env, who).step(body.dungeonId, body.floor, cfg));
	}

	if (a === "scenario" && (id === "start" || id === "choose") && method === "POST") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		if (!isObj(body)) return error(400, "body must be an object");
		const { dungeonId, floor, x, y, index } = body;
		if (typeof dungeonId !== "string" || !ID_PATTERN.test(dungeonId)) return error(400, "dungeonId が不正です");
		const sc = await loadScenario(env, dungeonId);
		const idle = json({ ok: true, scenario: { started: false, steps: [], choice: null, truncated: false } }, noStore);
		if (!sc) return id === "start" ? idle : error(400, "シナリオがありません");
		if (id === "choose") return fromResult(await stub(env, who).chooseScenario(dungeonId, index, sc));
		// The scene comes from the published floor, never from the client: a cell event at (x,y), or the floor's onEnter.
		if (!Number.isInteger(floor) || (floor as number) < 0 || (floor as number) > 19) return error(400, "floor が不正です");
		const f = await loadFloor(env, dungeonId, floor as number);
		if (!f) return idle;
		let scene: string | undefined;
		if (x === undefined && y === undefined) scene = f.onEnter;
		else {
			if (![x, y].every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 64)) return error(400, "座標が不正です");
			const ev = f.events?.[eventKey(x as number, y as number)];
			scene = ev?.type === "scenario" ? ev.scene : undefined;
		}
		if (!scene) return idle;
		return fromResult(await stub(env, who).startScenario(dungeonId, scene, sc));
	}

	if (a === "event" && !id && method === "POST") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		if (!isObj(body)) return error(400, "body must be an object");
		const { dungeonId, floor, x, y } = body;
		if (typeof dungeonId !== "string" || !ID_PATTERN.test(dungeonId)) return error(400, "dungeonId が不正です");
		if (![floor, x, y].every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 64)) return error(400, "座標が不正です");
		// Only events that really exist in the published floor are applied.
		const f = await loadFloor(env, dungeonId, floor as number);
		const ev = f?.events?.[eventKey(x as number, y as number)];
		if (!ev || eventProblem(ev)) return json({ ok: true, outcome: { kind: "none" } }, noStore);
		return fromResult(await stub(env, who).applyEvent(dungeonId, floor as number, x as number, y as number, ev));
	}

	if (a === "combat" && id === "round" && rest.length === 2 && method === "POST") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		return fromResult(await stub(env, who).combatRound(body));
	}

	if (a === "party" && !id && method === "PUT") {
		const body = await readJson(request, MAX_BODY);
		if (body instanceof Response) return body;
		if (!isObj(body)) return error(400, "body must be an object");
		return fromResult(await stub(env, who).setParty(body.ids));
	}

	if (a === "characters") {
		if (!id && method === "POST") {
			const body = await readJson(request, MAX_BODY);
			if (body instanceof Response) return body;
			if (!isObj(body)) return error(400, "body must be an object");
			const { name, race, alignment, class: cls, allocation } = body;
			return fromResult(await stub(env, who).createCharacter({ name, race, alignment, class: cls, allocation }));
		}
		if (id && ID_PATTERN.test(id) && method === "DELETE") return fromResult(await stub(env, who).deleteCharacter(id));
		if (id && ID_PATTERN.test(id) && method === "PATCH") {
			const body = await readJson(request, MAX_BODY);
			if (body instanceof Response) return body;
			if (!isObj(body)) return error(400, "body must be an object");
			return fromResult(await stub(env, who).renameCharacter(id, body.name));
		}
	}
	return error(404, "not found");
}
