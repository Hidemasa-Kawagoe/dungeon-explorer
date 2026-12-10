import { ID_PATTERN } from "@dungeon/shared";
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
 */
export async function handlePlayer(request: Request, env: Env, who: PlayerIdentity, rest: string[]): Promise<Response> {
	const method = request.method;
	const [a, id] = rest;

	if (!a) {
		if (method !== "GET") return error(405, "method not allowed");
		return json({ roster: await stub(env, who).getRoster() }, noStore);
	}
	if (method === "GET" || method === "HEAD") return error(405, "method not allowed");
	if (!sameOrigin(request)) return error(403, "cross-origin request rejected");

	if (a === "roll" && !id && method === "POST") return json(await stub(env, who).rollBonus(), noStore);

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
