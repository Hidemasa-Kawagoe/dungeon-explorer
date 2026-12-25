import { CharacterSheet } from "./sheet";
import { formation, type Combat, type Roster } from "@dungeon/shared";
import * as api from "./api";
import { Game } from "./game";
import { Town } from "./town";
import { initTouch } from "./touch";

const menu = document.getElementById("menu")!;
const body = document.getElementById("menu-body")!;

function note(text: string) {
	body.innerHTML = "";
	const p = document.createElement("div");
	p.className = "note";
	p.textContent = text;
	body.append(p);
}

initTouch();
const sheet = new CharacterSheet();

async function launch(id: string, roster: Roster, combat: Combat | null = null) {
	note("ダンジョンを読み込み中…");
	try {
		const manifest = await api.getManifest(id);
		const { front, back } = formation(roster);
		if (!combat) {
			const res = await api.startExpedition(id);
			if (!res.ok) return note(res.error);
		}
		const game = new Game(
			manifest,
			document.getElementById("view") as HTMLCanvasElement,
			document.getElementById("map") as HTMLCanvasElement,
			[...front, ...back],
			combat,
			roster,
			sheet,
		);
		await game.start();
		menu.classList.add("gone");
	} catch (e) {
		console.error(e);
		note("読み込みに失敗しました。ページを再読み込みしてください。");
	}
}

async function main() {
	try {
		const [{ roster, combat }, list] = await Promise.all([api.getPlayer(), api.listDungeons()]);
		if (combat) {
			// A fight was in progress when the page closed: go straight back into it.
			await launch(combat.dungeonId, roster, combat);
			return;
		}
		await api.returnExpedition(); // showing the town means any party that was out is back
		const dungeons = list.map((d) => ({ id: d.id, label: `${d.name}(${d.floors}階)` }));
		// The Town object owns the latest roster; read it back when entering a dungeon.
		const town: Town = new Town(body, roster, dungeons, (id) => void launch(id, town.currentRoster()), sheet);
		town.show();
	} catch (e) {
		console.error(e);
		note("読み込みに失敗しました。ページを再読み込みしてください。");
	}
}

void main();
