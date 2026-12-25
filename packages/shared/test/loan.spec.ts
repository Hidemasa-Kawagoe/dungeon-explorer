import { describe, expect, it } from "vitest";
import { applyLoan, debtOf, emptyRoster, netWorth } from "../src";

describe("loans", () => {
	it("adds borrowed gold, tracks the debt and keeps the net worth unchanged", () => {
		const r = emptyRoster();
		expect(applyLoan(r, "borrow", 1_000_000, 5)).toEqual({ seq: 1, kind: "borrow", amount: 1_000_000, at: 5, gold: 1_000_200, debt: 1_000_000 });
		expect(netWorth(r)).toBe(200);
		expect(applyLoan(r, "repay", 400, 6)).toMatchObject({ seq: 2, gold: 999_800, debt: 999_600 });
		expect(r.loan).toEqual({ borrowed: 1_000_000, repaid: 400, count: 2 });
	});

	it("rejects bad amounts and over-repayment without changing anything", () => {
		const r = emptyRoster();
		for (const bad of [0, -5, 1.5, "10", Number.MAX_SAFE_INTEGER]) expect(typeof applyLoan(r, "borrow", bad, 0)).toBe("string");
		expect(typeof applyLoan(r, "steal", 1, 0)).toBe("string");
		expect(typeof applyLoan(r, "repay", 1, 0)).toBe("string"); // nothing owed
		applyLoan(r, "borrow", 500, 0);
		r.gold = 100;
		expect(typeof applyLoan(r, "repay", 101, 0)).toBe("string"); // not enough gold
		expect(debtOf(r)).toBe(500);
		expect(netWorth(r)).toBe(-400);
		expect(r.gold).toBe(100);
	});
});
