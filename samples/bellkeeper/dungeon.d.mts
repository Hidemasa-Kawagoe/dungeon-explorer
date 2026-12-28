import type { Dungeon } from "../../packages/shared/src";
export declare const NAME: string;
export declare const SIZE: number;
export declare const START: Dungeon["startPoint"];
export declare const FLOORS: { onEnter?: string; paths: string[]; events: Record<string, { type: string; scene?: string }>; chests: Record<string, string>; down?: string }[];
export declare function build(dungeon: Dungeon): Dungeon;
