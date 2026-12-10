import { ID_PATTERN, type DungeonManifest, type Floor } from "@dungeon/shared";

/**
 * Published floors are immutable per revision, so they can be cached in the isolate. Only the
 * manifest (which says which revision is current) needs a short expiry.
 */
const MANIFEST_TTL_MS = 30_000;
const MAX_CACHED_FLOORS = 64;
const manifests = new Map<string, { at: number; value: DungeonManifest | null }>();
const floors = new Map<string, Floor>();

async function loadManifest(env: Env, id: string): Promise<DungeonManifest | null> {
	const hit = manifests.get(id);
	if (hit && Date.now() - hit.at < MANIFEST_TTL_MS) return hit.value;
	const obj = await env.PUBLISHED.get(`dungeons/${id}/manifest.json`).catch(() => null);
	const value = obj ? ((await obj.json().catch(() => null)) as DungeonManifest | null) : null;
	manifests.set(id, { at: Date.now(), value });
	if (manifests.size > 256) manifests.delete(manifests.keys().next().value!);
	return value;
}

/** The current published revision of a floor, or null when the dungeon/floor does not exist. */
export async function loadFloor(env: Env, dungeonId: string, floor: number): Promise<Floor | null> {
	if (!ID_PATTERN.test(dungeonId) || !Number.isInteger(floor) || floor < 0 || floor > 19) return null;
	const m = await loadManifest(env, dungeonId);
	if (!m) return null;
	const key = `${dungeonId}:${m.revision}:${floor}`;
	const cached = floors.get(key);
	if (cached) return cached;
	const obj = await env.PUBLISHED.get(`dungeons/${dungeonId}/r${m.revision}/floor-${floor}.json`);
	if (!obj) return null;
	const f = (await obj.json()) as Floor;
	if (floors.size >= MAX_CACHED_FLOORS) floors.delete(floors.keys().next().value!);
	floors.set(key, f);
	return f;
}

/** Test hook: forget everything cached. */
export function clearDungeonCache() {
	manifests.clear();
	floors.clear();
}
