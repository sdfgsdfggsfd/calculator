// Checks the maths inside index.html. No dependencies:  node --test
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const source = html.match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const { POLY, MARKETS, num, toOdds, blank, legOf, solve } = runInNewContext(
  `${source};({ POLY, MARKETS, num, toOdds, blank, legOf, solve })`);

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} should be ${b}`);
const book = (market, rows, more = {}) => {
  const s = Object.assign(blank(), { n: rows.length, market }, more);
  rows.forEach((r, i) => Object.assign(s.rows[i], r));
  return s;
};

test("reads numbers typed the Brazilian and the American way", () => {
  for (const [text, value] of [["2.10", 2.1], ["2,10", 2.1], ["1.234,56", 1234.56], ["1,234.56", 1234.56],
    ["1.234.567", 1234567], ["1.234.567,89", 1234567.89], ["1234.56", 1234.56], [".5", 0.5], ["1.", 1], ["5.7081", 5.7081]])
    assert.equal(num(text), value, text);
  for (const text of ["", ".", "1..5", "1.5.5", "1,234,56", null, undefined]) assert.ok(Number.isNaN(num(text)), String(text));
});

test("a single group of three digits is thousands only in money fields", () => {
  assert.equal(num("1.500", true), 1500);
  assert.equal(num("1,500", true), 1500);
  assert.equal(num("0.125", true), 0.125);
  assert.equal(num("1.500"), 1.5);
});

test("odds can be decimal or a share price", () => {
  assert.equal(toOdds("2.5"), 2.5);
  for (const price of ["0.4", "0,4", "40c", "40¢", "40%"]) near(toOdds(price), 2.5);
  for (const bad of ["", "1", "0", "100c", "abc"]) assert.ok(Number.isNaN(toOdds(bad)), bad);
});

test("two and three way books split the total evenly", () => {
  const two = solve(book("1-2", [{ odds: "2.10" }, { odds: "2.10" }]));
  near(two.x[0], 50); near(two.min, 5); near(two.roi, 5);
  assert.equal(two.state, "arb");
  const three = solve(book("1-X-2", [{ odds: "2.9" }, { odds: "3.6" }, { odds: "3.4" }], { total: 1000 }));
  near(three.total, 1000);
  near(three.x[0] * 2.9, three.x[1] * 3.6); near(three.x[1] * 3.6, three.x[2] * 3.4);
});

test("break-even is neither a surebet nor a loss", () => {
  assert.equal(solve(book("1-2", [{ odds: "2" }, { odds: "2" }])).state, "even");
  assert.equal(solve(book("1-2", [{ odds: "3" }, { odds: "1.5" }])).state, "even");
  assert.equal(solve(book("1-2", [{ odds: "1.9" }, { odds: "1.9" }])).state, "none");
});

test("back and lay hedge each other, with the usual lay stake formula", () => {
  // lay stake = back stake × back odds ÷ (lay odds − commission)
  for (const [back, lay, comm] of [[2.4, 2.1, 5], [5.5, 5, 2], [1.5, 1.4, 0], [11, 9.6, 6.5]]) {
    const md = solve(book("1-X2", [{ odds: String(back) }, { odds: String(lay), side: "lay", comm: String(comm) }]));
    assert.ok(md.ok, "back and lay must have a split");
    near(md.x[1], md.x[0] * back / (lay - comm / 100));
    near(md.pnl[0], md.pnl[1]);
    near(md.pnl[0], md.x[0] * (back - 1) - md.x[1] * (lay - 1));
  }
});

test("the order of back and lay does not matter", () => {
  const a = solve(book("1-X2", [{ odds: "2.4" }, { odds: "2.1", side: "lay", comm: "5" }]));
  const b = solve(book("1X-2", [{ odds: "2.1", side: "lay", comm: "5" }, { odds: "2.4" }]));
  near(a.roi, b.roi); assert.equal(a.state, "arb");
});

test("a lay puts its liability at risk, not its stake", () => {
  const md = solve(book("1-X2", [{ odds: "5.5" }, { odds: "5", side: "lay" }], { total: 540 }));
  near(md.x[0], 100); near(md.x[1], 110);
  near(md.x[0] + md.x[1] * 4, 540);
  near(md.roi, 10 / 540 * 100);
});

test("three or more lays with no back lay the field", () => {
  const md = solve(book("1-X-2", ["2.8", "2.9", "2.7"].map(odds => ({ odds, side: "lay", comm: "2" }))));
  assert.equal(md.field, true); assert.equal(md.state, "arb");
  near(md.pnl[0], 0.98 * (md.x[1] + md.x[2]) - 1.8 * md.x[0]);
  near(md.pnl[0], md.pnl[1]); near(md.pnl[1], md.pnl[2]);
});

test("Polymarket fees match the published table for 100 shares", () => {
  for (const [cat, price, fee] of [["Sports", 0.5, 1.25], ["Sports", 0.3, 1.05], ["Sports", 0.7, 1.05], ["Elections", 0.1, 0.45],
    ["Crypto", 0.5, 0.25], ["Politics", 0.2, 0.16], ["Weather", 0.95, 0.05], ["Geopolitics", 0.5, 0]]) {
    const leg = legOf({ odds: String(price), side: "back", comm: "0", cat, cur: "USD", stake: null });
    near(Math.round(100 * (leg.cost - price) * 100) / 100, fee);
  }
  assert.deepEqual([...new Set(Object.values(POLY))].sort(), [0, 0.01, 0.05]);
});

test("draw no bet gives the stake back on the draw", () => {
  const md = solve(book("DNB1-X-2", [{ odds: "1.9" }, { odds: "3.8" }, { odds: "4.6" }]));
  near(md.pnl[1], md.x[1] * 2.8 - md.x[2]);
  near(md.pnl[0], md.pnl[1]); near(md.pnl[1], md.pnl[2]);
  const both = solve(book("DNB+D", [{ odds: "2.2" }, { odds: "3.5" }, { odds: "2.1" }]));
  near(both.pnl[1], both.x[1] * 2.5); near(both.pnl[0], both.pnl[1]);
  assert.equal(solve(book("DNB+D", [{ odds: "1.8" }, { odds: "3.5" }, { odds: "1.9" }])).reason, "split");
});

test("currencies are only converted when they are mixed", () => {
  const mixed = [{ odds: "2.1", cur: "BRL" }, { odds: "2.1" }];
  assert.equal(solve(book("1-2", mixed), null).reason, "rate");
  const md = solve(book("1-2", mixed), 5);
  near(md.x[0] / md.fx[0], 250); near(md.x[1] / md.fx[1], 50);
  const reais = [{ odds: "2.1", cur: "BRL" }, { odds: "2.1", cur: "BRL" }];
  near(solve(book("1-2", reais, { base: "BRL", total: 1000 }), null).min, 50);
  near(solve(book("1-2", mixed, { base: "BRL", total: 1000 }), 5).x[1] / 5, 100);
});

test("says what is missing", () => {
  assert.equal(solve(book("1-2", [{ odds: "2.1" }, { odds: "" }])).reason, "odds");
  assert.equal(solve(book("1-2", [{ odds: "2.1", comm: "100" }, { odds: "2" }])).reason, "comm");
});

test("a locked stake moves the others, a typed one does not", () => {
  const odds = [{ odds: "2.5", stake: "80" }, { odds: "1.9" }];
  const locked = solve(book("1-2", odds, { lock: 0, total: 500 }));
  near(locked.x[0], 80); near(locked.x[1], 80 * 2.5 / 1.9);
  const free = solve(book("1-2", [{ odds: "2.5" }, { odds: "1.9" }], { total: 500 }));
  const typed = solve(book("1-2", odds, { total: 500 }));
  near(typed.x[0], 80); near(typed.x[1], free.x[1]); near(typed.even, 500);
});

test("random books: settling every bet by hand gives the profit on screen", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = list => list[Math.floor(rnd() * list.length)];
  let solved = 0;
  for (let k = 0; k < 20000; k++) {
    const n = 2 + Math.floor(rnd() * 5), market = pick(MARKETS[n] ?? [{ id: "multi" }]);
    const rows = Array.from({ length: n }, () => {
      const side = rnd() < 0.3 ? "lay" : "back";
      return { side, odds: (1.05 + rnd() * 9).toFixed(3), comm: pick(["0", "2", "6.5"]), cur: pick(["USD", "BRL"]),
        cat: side === "back" && rnd() < 0.3 ? pick(Object.keys(POLY)) : "" };
    });
    const s = book(market.id, rows, { base: pick(["USD", "BRL"]), total: 10 + rnd() * 5000 }), rate = 4 + rnd() * 3;
    const md = solve(s, rate);
    if (!md.ok) { assert.equal(md.reason, "split"); assert.equal(market.id, "DNB+D"); continue; }
    solved++;

    const everyLay = n > 2 && rows.every(r => r.side === "lay");
    const toBase = cur => cur === s.base ? 1 : cur === "BRL" ? 1 / rate : rate;
    let atRisk = 0;
    for (let winner = 0; winner < n; winner++) {
      let profit = 0; atRisk = 0;
      rows.forEach((r, i) => {
        const stake = md.x[i] / md.fx[i], o = Number(r.odds), keep = 1 - Number(r.comm) / 100;
        let result;
        if (r.side === "lay") {
          atRisk += stake * (o - 1) * toBase(r.cur);
          const layWins = everyLay ? winner !== i : winner === i;
          result = layWins ? stake * keep : -stake * (o - 1);
        } else {
          atRisk += stake * toBase(r.cur);
          // Buy shares so that shares × price + shares × rate × price × (1 − price) = stake
          const p = 1 / o, shares = stake / (p + (r.cat ? POLY[r.cat] : 0) * p * (1 - p));
          result = winner === i ? (shares - stake) * keep : -stake;
        }
        if (winner === 1 && (market.refund ?? []).includes(i)) result = 0;
        profit += result * toBase(r.cur);
      });
      near(profit, md.pnl[winner], 1e-6);
      near(profit, md.min, 1e-6);
    }
    near(atRisk, s.total, 1e-6);
    near(md.roi, md.min / atRisk * 100, 1e-6);
    assert.ok(md.x.every(v => v > -1e-9));
  }
  assert.ok(solved > 15000, `only ${solved} books were solved`);
});
