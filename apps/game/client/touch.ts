/** On-screen controls for phones and tablets without a keyboard. */

export type TouchCommand =
	| "forward" | "left" | "right" | "back"
	| "map" | "camp" | "sheet" | "leave"
	| "floorUp" | "floorDown";

export const isTouch = () => document.body.classList.contains("touch");

/** The " (Esc)" style suffix on button labels; left out where there is no keyboard. */
export const keyHint = (key: string) => (isTouch() ? "" : ` (${key})`);

/** Mark the page as touch driven: by its main pointer, or at the first touch on a hybrid device. */
export function initTouch() {
	const mark = () => document.body.classList.add("touch");
	if (window.matchMedia("(pointer: coarse)").matches) mark();
	else window.addEventListener("touchstart", mark, { once: true, passive: true });
}

/** [command, symbol or label, accessible name] */
type Spec = readonly [TouchCommand, string, string];

const MOVES: readonly Spec[] = [
	["forward", "▲", "前進"],
	["left", "↰", "左を向く"],
	["back", "▼", "後ろを向く"],
	["right", "↱", "右を向く"],
];
const MENUS: readonly Spec[] = [
	["map", "マップ", "マップ"],
	["camp", "呪文", "呪文"],
	["sheet", "詳細", "キャラクター詳細"],
	["leave", "街へ", "街へ戻る"],
];
const MAP_MENUS: readonly Spec[] = [
	["floorUp", "上の階", "上の階の地図"],
	["map", "閉じる", "マップを閉じる"],
	["floorDown", "下の階", "下の階の地図"],
];

export function buildTouchControls(root: HTMLElement, run: (command: TouchCommand) => void) {
	const group = (className: string, specs: readonly Spec[]) => {
		const g = document.createElement("div");
		g.className = className;
		g.append(
			...specs.map(([command, text, label]) => {
				const b = document.createElement("button");
				b.type = "button";
				b.className = `t-${command}`;
				b.textContent = text;
				b.setAttribute("aria-label", label);
				b.addEventListener("click", () => run(command));
				return b;
			}),
		);
		return g;
	};
	root.replaceChildren(group("t-moves", MOVES), group("t-menus", MENUS), group("t-map-menus", MAP_MENUS));
}
