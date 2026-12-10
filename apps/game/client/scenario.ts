import type { Step } from "@dungeon/shared";
import * as api from "./api";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const CHAR_MS = 28;

/**
 * Message / dialogue / monologue windows and choices. Text is always set through textContent, so
 * scenario text can never inject markup. The server owns flags; this class only shows what it is
 * given and asks it for the next part after a choice.
 */
export class ScenarioPlayer {
	/** true while a window is up: the game ignores movement keys then */
	open = false;

	constructor(private root: HTMLElement) {}

	async play(first: api.ScenarioOutput, choose: (index: number) => Promise<api.ScenarioOutput | null>) {
		this.open = true;
		this.root.hidden = false;
		try {
			let out: api.ScenarioOutput | null = first;
			while (out) {
				for (const s of out.steps) await this.show(s);
				if (!out.choice) break;
				const i = await this.ask(out.choice);
				out = await choose(i);
			}
		} finally {
			this.root.replaceChildren();
			this.root.hidden = true;
			this.open = false;
		}
	}

	private el(cls: string, text?: string) {
		const e = document.createElement("div");
		e.className = cls;
		if (text !== undefined) e.textContent = text;
		return e;
	}

	/** Wait for click / Enter / Space / Z. */
	private advance(): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				window.removeEventListener("keydown", key, true);
				this.root.removeEventListener("click", done);
				resolve();
			};
			const key = (e: KeyboardEvent) => {
				if (e.code === "Enter" || e.code === "Space" || e.code === "KeyZ") { e.preventDefault(); e.stopPropagation(); if (!e.repeat) done(); }
			};
			window.addEventListener("keydown", key, true);
			this.root.addEventListener("click", done);
		});
	}

	/** Typewriter effect; any input while typing shows the rest at once. */
	private async type(target: HTMLElement, text: string) {
		const chars = [...text];
		let shown = 0;
		let skip = false;
		const onInput = () => { skip = true; };
		this.root.addEventListener("click", onInput);
		const onKey = (e: KeyboardEvent) => { if (e.code === "Enter" || e.code === "Space" || e.code === "KeyZ") { e.preventDefault(); e.stopPropagation(); skip = true; } };
		window.addEventListener("keydown", onKey, true);
		while (shown < chars.length && !skip) {
			target.textContent = chars.slice(0, ++shown).join("");
			await sleep(CHAR_MS);
		}
		target.textContent = text;
		window.removeEventListener("keydown", onKey, true);
		this.root.removeEventListener("click", onInput);
		await sleep(60); // let the input that finished the typing pass before waiting for the next
	}

	private async show(s: Step) {
		if (s.t === "wait") return sleep(s.sec * 1000);
		const box = this.el(s.t === "mono" ? "scn-mono" : "scn-box");
		const body = this.el("scn-text");
		if (s.t === "say") {
			const name = this.el("scn-name", s.who);
			if (s.face) name.append(this.el("scn-face", s.face));
			box.append(name);
		}
		box.append(body, this.el("scn-next", "▼"));
		this.root.classList.toggle("dim", s.t === "mono");
		this.root.replaceChildren(box);
		await this.type(body, s.text);
		await this.advance();
	}

	private ask(c: NonNullable<api.ScenarioOutput["choice"]>): Promise<number> {
		return new Promise((resolve) => {
			const box = this.el("scn-box");
			box.append(this.el("scn-text", c.prompt));
			const list = this.el("scn-choices");
			const finish = (i: number) => { window.removeEventListener("keydown", key, true); resolve(i); };
			const key = (e: KeyboardEvent) => {
				const n = Number(e.key);
				if (n >= 1 && n <= c.options.length) { e.preventDefault(); e.stopPropagation(); finish(n - 1); }
			};
			c.options.forEach((label, i) => {
				const b = document.createElement("button");
				b.textContent = `${i + 1}. ${label}`;
				b.addEventListener("click", (ev) => { ev.stopPropagation(); finish(i); });
				list.append(b);
			});
			box.append(list);
			this.root.classList.remove("dim");
			this.root.replaceChildren(box);
			window.addEventListener("keydown", key, true);
		});
	}
}
