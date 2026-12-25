/**
 * Loans from the town lender: any amount, no interest. The roster holds the totals; the server
 * keeps every transaction as a history entry.
 */
import type { Roster } from "./rpg";

export type LoanKind = "borrow" | "repay";

export interface LoanEntry {
	/** 1, 2, 3 … in the order the transactions happened. */
	seq: number;
	kind: LoanKind;
	amount: number;
	/** Epoch milliseconds. */
	at: number;
	/** Gold and outstanding debt right after this transaction. */
	gold: number;
	debt: number;
}

export interface LoanTotals {
	borrowed: number;
	repaid: number;
	count: number;
}

export const loanTotals = (r: Roster): LoanTotals => r.loan ?? { borrowed: 0, repaid: 0, count: 0 };
export const debtOf = (r: Roster) => loanTotals(r).borrowed - loanTotals(r).repaid;
/** What the party would have left after paying everything back. */
export const netWorth = (r: Roster) => r.gold - debtOf(r);

/** Borrow or repay; returns the history entry to keep, or an error message. */
export function applyLoan(r: Roster, kind: unknown, amount: unknown, at: number): LoanEntry | string {
	if (kind !== "borrow" && kind !== "repay") return "操作が不正です";
	if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) return "金額は1以上の整数で指定してください";
	const t = loanTotals(r);
	if (kind === "borrow") {
		// no lending limit: this only keeps the numbers exact
		if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(r.gold + amount) || !Number.isSafeInteger(t.borrowed + amount)) return "金額が大きすぎて扱えません";
	} else {
		if (amount > debtOf(r)) return "借入残高を超えて返済することはできません";
		if (amount > r.gold) return "所持金が足りません";
	}
	const sign = kind === "borrow" ? 1 : -1;
	r.gold += sign * amount;
	r.loan = {
		borrowed: t.borrowed + (kind === "borrow" ? amount : 0),
		repaid: t.repaid + (kind === "repay" ? amount : 0),
		count: t.count + 1,
	};
	return { seq: r.loan.count, kind, amount, at, gold: r.gold, debt: debtOf(r) };
}
