import { describe, expect, it } from "vitest";
import { emptyRoster, partyNameOf, setPartyName } from "../src";

describe("expeditions", () => {
	it("only accepts a preset party name", () => {
		const r = emptyRoster();
		expect(partyNameOf(r)).toBe("名もなき一行");
		expect(setPartyName(r, "好きな名前")).not.toBeNull();
		expect(setPartyName(r, "銀の灯火")).toBeNull();
		expect(partyNameOf(r)).toBe("銀の灯火");
	});

});
