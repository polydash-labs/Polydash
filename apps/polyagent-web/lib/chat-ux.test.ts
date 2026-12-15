import assert from "node:assert/strict";
import test from "node:test";
import {
  cardActivity,
  cardActivitySummary,
  chatCostSummary,
  dayLabel,
  formatCents,
  isNearBottom,
  messageMetas,
  replyCostCents,
  type ChatUxMessage,
} from "./chat-ux.ts";

// Local-time fixtures so day boundaries hold in any runner timezone.
const NOW = new Date(2026, 11, 14, 17, 0).getTime();
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

test("grouping: consecutive same-role messages within 5 minutes share one header", () => {
  const messages: ChatUxMessage[] = [
    { role: "user", createdAt: at(14, 16, 0) },
    { role: "user", createdAt: at(14, 16, 2) },
    { role: "assistant", createdAt: at(14, 16, 3) },
    { role: "assistant", createdAt: at(14, 16, 20) }, // gap breaks the group
    { role: "user", createdAt: at(14, 16, 21) },
  ];
  const metas = messageMetas(messages, NOW);
  assert.deepEqual(metas.map((m) => m.groupStart), [true, false, true, true, true]);
  assert.deepEqual(metas.map((m) => m.groupEnd), [false, true, true, true, true]);
  assert.equal(metas[0].divider, "Today");
  assert.deepEqual(metas.slice(1).map((m) => m.divider), [null, null, null, null]);
  assert.match(metas[0].time, /4:00/);
});

test("dividers: a new day starts a divider and a fresh group", () => {
  const messages: ChatUxMessage[] = [
    { role: "assistant", createdAt: at(12, 23, 59) },
    { role: "assistant", createdAt: at(13, 0, 1) },
    { role: "assistant", createdAt: at(14, 9, 0) },
  ];
  const metas = messageMetas(messages, NOW);
  assert.deepEqual(metas.map((m) => m.divider), ["Sat, Dec 12", "Yesterday", "Today"]);
  assert.deepEqual(metas.map((m) => m.groupStart), [true, true, true]);
  assert.equal(dayLabel(new Date(2025, 0, 5).getTime(), NOW), "Sun, Jan 5, 2025");
});

test("cost meter: reply cost includes image, never double-counts search", () => {
  assert.equal(replyCostCents({ role: "user" }), null);
  assert.equal(replyCostCents({ role: "assistant" }), null);
  assert.equal(replyCostCents({ role: "assistant", costCents: 3 }), 3);
  assert.equal(replyCostCents({ role: "assistant", imageCents: 40 }), 40);
  assert.equal(replyCostCents({ role: "assistant", costCents: 3, imageCents: 40 }), 43);
  const summary = chatCostSummary([
    { role: "user" },
    { role: "assistant", costCents: 1 },
    { role: "assistant" }, // broker-card reply: not metered
    { role: "assistant", costCents: 4, imageCents: 40 },
  ]);
  assert.deepEqual(summary, { totalCents: 45, replyCount: 2 });
  assert.equal(formatCents(45), "$0.45");
  assert.equal(formatCents(0), "$0.00");
});

const card = (id: string, state: string, extra: object = {}) => ({
  card_id: id,
  type: "pay",
  state,
  hero: `Pay someone (${id})`,
  expires_at: null,
  ...extra,
});

test("activity trail: statuses, expiry, latest state wins, summary line", () => {
  const messages: ChatUxMessage[] = [
    { role: "assistant", cards: [card("a", "pending_approval")] },
    { role: "assistant", cards: [card("b", "done")] },
    { role: "assistant", cards: [card("a", "done")] }, // re-posted after update
    {
      role: "assistant",
      cards: [card("c", "pending_approval", { expires_at: new Date(NOW - 1000).toISOString() })],
    },
    { role: "assistant", cards: [card("d", "executing")] },
  ];
  const activity = cardActivity(messages, NOW);
  assert.deepEqual(
    activity.map((a) => [a.cardId, a.status, a.tone]),
    [
      ["b", "Confirmed", "done"],
      ["a", "Confirmed", "done"],
      ["c", "Expired", "stopped"],
      ["d", "Signing", "working"],
    ],
  );
  assert.equal(cardActivitySummary(activity), "4 cards · 1 in progress · 2 confirmed");
  assert.equal(
    cardActivitySummary(cardActivity([{ role: "assistant", cards: [card("x", "pending_approval")] }], NOW)),
    "1 card · 1 needs your OK",
  );
  assert.equal(cardActivitySummary([]), "");
});

test("follow-scroll: near-bottom threshold", () => {
  // Page 2000px, viewport 800px: bottom reached at scrollY 1200.
  assert.equal(isNearBottom(1200, 800, 2000), true);
  assert.equal(isNearBottom(900, 800, 2000), true); // within 320px
  assert.equal(isNearBottom(800, 800, 2000), false); // scrolled up to read
  assert.equal(isNearBottom(0, 800, 700), true); // short page always follows
});
