/** Cell kinds. Walls are NOT cell kinds: they live on edges (see EdgeType). */
export const CellType = {
	VOID: 0, // unused, impassable, not rendered
	FLOOR: 1,
	CHEST: 2,
	STAIRS_DOWN: 3,
	STAIRS_UP: 4,
} as const;
export type CellType = (typeof CellType)[keyof typeof CellType];

/** Edge kinds. 2 (DOOR) and 3 (SECRET) are reserved for later phases. */
export const EdgeType = {
	OPEN: 0,
	WALL: 1,
} as const;
export type EdgeType = (typeof EdgeType)[keyof typeof EdgeType];

/** 0=north(y-1) 1=east(x+1) 2=south(y+1) 3=west(x-1) */
export type Dir = 0 | 1 | 2 | 3;

export interface Pos {
	x: number;
	y: number;
}

export interface PlayerState {
	floor: number;
	x: number;
	y: number;
	dir: Dir;
}

export interface StairLink {
	from: Pos;
	to: { floor: number; x: number; y: number; dir: Dir };
}

export interface ChestInfo {
	id: string;
	contents?: string;
}

export interface Floor {
	index: number;
	width: number;
	height: number;
	/** length width*height, row-major (y*width + x), CellType */
	cells: number[];
	/** length width*(height+1); index y*width+x = north edge of cell (x,y) */
	hEdges: number[];
	/** length (width+1)*height; index y*(width+1)+x = west edge of cell (x,y) */
	vEdges: number[];
	links: StairLink[];
	/** key "x,y" */
	chests: Record<string, ChestInfo>;
	/** Traps, teleporters, bosses... key "x,y". Absent on floors made before phase 2-E. */
	events?: Record<string, import("./events").CellEvent>;
	/** Random-encounter settings; absent = the built-in default table. */
	encounter?: import("./events").EncounterConfig;
	/** Scene id (from the dungeon's scenario) played when the player arrives on this floor. */
	onEnter?: string;
}

export interface Dungeon {
	id: string;
	name: string;
	revision: number;
	startPoint: PlayerState;
	floors: Floor[];
	updatedAt: string;
	/** Scenario text (.scn). Stored as its own R2 object per revision. */
	scenario?: string;
}

export interface PlayerSave {
	playerId: string;
	dungeonId: string;
	dungeonRevision: number;
	position: PlayerState;
	/** floor index -> base64 bitmap (1 bit per cell) */
	visited: Record<number, string>;
	/** "floor:x,y" */
	openedChests: string[];
	inventory: string[];
	updatedAt: string;
}

export type EdgeKind = "h" | "v";
export interface EdgeRef {
	kind: EdgeKind;
	index: number;
}

/** Stored at dungeons/{id}/manifest.json (R2). Floors live in r{revision}/floor-{n}.json. */
export interface DungeonManifest {
	id: string;
	name: string;
	revision: number;
	startPoint: PlayerState;
	floors: { index: number; width: number; height: number }[];
	updatedAt: string;
	updatedBy?: string;
	publishedBy?: string;
	/** true when r{revision}/scenario.scn exists */
	hasScenario?: boolean;
}

/** Entry of the public list in KV `dungeon:index`. */
export interface DungeonIndexEntry {
	id: string;
	name: string;
	revision: number;
	floors: number;
	publishedAt: string;
}

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Editor-only index entry (R2 `index.json` in the draft bucket). */
export interface DraftIndexEntry {
	id: string;
	name: string;
	revision: number;
	floors: number;
	updatedAt: string;
	updatedBy?: string;
	/** revision currently visible to players, or null when unpublished */
	publishedRevision: number | null;
}
