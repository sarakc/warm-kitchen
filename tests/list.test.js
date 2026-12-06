// The shopping list: the pure parts, and its keys in the sync file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadFinder } = require("./load.js");
const { listToggle, listPrune, listGroups, listLine, listText, localDocs, stampClock, mergeDocs } = loadFinder();
// Sets made inside the finder's context aren't this realm's Set, so they are told by their tag.
const plain = o => JSON.parse(JSON.stringify(o, (k, v) => (Object.prototype.toString.call(v) === "[object Set]" ? [...v] : v)));

const html = fs.readFileSync(path.join(__dirname, "..", "warm_kitchen_finder.html"), "utf8");
const D = JSON.parse(html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)[1]);

test("adding notes the recipe; ids already listed are kept and gain the recipe", () => {
  const a = listToggle(new Set(), {}, ["ginger", "lime"], "tinutuan");
  assert.deepEqual(plain(a), { buy: ["ginger", "lime"], buyFor: { ginger: ["tinutuan"], lime: ["tinutuan"] }, added: ["ginger", "lime"], removed: [], noted: [] });
  const b = listToggle(a.buy, a.buyFor, ["ginger", "rice"], "congee");
  assert.deepEqual(plain(b.buy), ["ginger", "lime", "rice"]);
  assert.deepEqual(plain(b.buyFor), { ginger: ["tinutuan", "congee"], lime: ["tinutuan"], rice: ["congee"] });
  assert.deepEqual(plain([b.added, b.noted]), [["rice"], ["ginger"]]);
  assert.deepEqual(plain(a.buy), ["ginger", "lime"]); // the set passed in is left as it was
});

test("pressing it when every id is listed takes them all off", () => {
  const a = listToggle(new Set(["ginger", "lime"]), { ginger: ["tinutuan"], lime: ["x"] }, ["ginger", "lime"], "tinutuan");
  assert.deepEqual(plain(a), { buy: [], buyFor: {}, added: [], removed: ["ginger", "lime"], noted: [] });
  assert.deepEqual(plain(listToggle(new Set(), {}, [], "x").removed), []); // nothing to toggle is not a removal
});

test("the same recipe is noted once", () => {
  const a = listToggle(new Set(["ginger"]), { ginger: ["tinutuan"] }, ["ginger", "lime"], "tinutuan");
  assert.deepEqual(plain(a.buyFor.ginger), ["tinutuan"]);
  assert.deepEqual(plain(a.noted), []);
});

test("what you have comes off the list", () => {
  const p = listPrune(new Set(["ginger", "lime"]), { ginger: ["a"], lime: ["b"] }, new Set(["lime", "rice"]));
  assert.deepEqual(plain(p), { buy: ["ginger"], buyFor: { ginger: ["a"] }, gone: ["lime"] });
});

test("the list reads by the pantry's categories, in its order, and skips unknown ids", () => {
  const vocab = [{ id: "cumin", label: "Cumin", cat: "Spices" }, { id: "lime", label: "Lime", cat: "Fruit" },
    { id: "anise", label: "Anise", cat: "Spices" }, { id: "fig", label: "Fig", cat: "Fruit" }];
  const g = listGroups(vocab, ["fig", "cumin", "anise", "gin"]);
  assert.deepEqual(plain(g.map(x => [x.cat, x.items.map(i => i.id)])), [["Spices", ["anise", "cumin"]], ["Fruit", ["fig"]]]);
  assert.equal(listText(["Anise", "Cumin", "Fig"]), "Anise\nCumin\nFig");
});

test("the line that says how much to buy: main before to-serve, never hidden", () => {
  const r = { lines: [
    { text: "lime wedges", kind: "serve", groups: [[["lime"]]] },
    { text: "juice of 1 **lime**", kind: "main", groups: [[["lime"]]] },
    { text: "a secret", kind: "main", hidden: true, groups: [[["rice"]]] },
    { text: "salt", kind: "main", groups: [] }] };
  assert.equal(listLine(r, "lime"), "juice of 1 lime");
  assert.equal(listLine(r, "rice"), "");
  assert.equal(listLine(r, "gin"), "");
  assert.equal(listLine(undefined, "gin"), "");
  const tin = D.recipes.find(x => x.id === "tinutuan");
  assert.equal(listLine(tin, "lemongrass"), "1 stalk lemongrass, bruised");
});

test("the list syncs as buy: keys that carry their recipes", () => {
  const docs = plain(localDocs(new Set(["rice"]), new Set(), { "buy:ginger": 5, "buy:lime": 9 }, new Set(["ginger", "fig"]), { ginger: ["tinutuan"] }));
  assert.deepEqual(docs, { "have:rice": { t: 0, d: true }, "buy:ginger": { t: 5, d: true, for: ["tinutuan"] },
    "buy:fig": { t: 0, d: true }, "buy:lime": { t: 9, del: true } });
});

test("stampClock stamps list changes, and sides without a list still work", () => {
  const base = { have: new Set(), favs: new Set(), buy: new Set(["lime"]) };
  const cur = { have: new Set(), favs: new Set(), buy: new Set(["ginger"]) };
  assert.deepEqual(plain(stampClock({}, base, cur, 7)), { "buy:ginger": 7, "buy:lime": 7 });
  assert.deepEqual(plain(stampClock({}, { have: new Set(), favs: new Set() }, { have: new Set(["rice"]), favs: new Set() }, 3)), { "have:rice": 3 });
});

test("a stamp is past the key's last time, so a change here beats one taken from a fast clock", () => {
  const base = { have: new Set(), favs: new Set(), buy: new Set(["lime"]) };
  const cur = { have: new Set(["lime"]), favs: new Set(), buy: new Set() };
  assert.deepEqual(plain(stampClock({ "buy:lime": 900, "have:lime": 2 }, base, cur, 100)), { "buy:lime": 901, "have:lime": 100 });
});

test("a newer list entry from another device replaces this one whole, recipes included", () => {
  const local = { "buy:ginger": { t: 5, d: true, for: ["a"] } };
  const remote = { "buy:ginger": { t: 6, d: true, for: ["a", "b"] }, "buy:gin": { t: 1, d: true } };
  const { out, remoteDirty } = plain(mergeDocs(local, remote));
  assert.deepEqual(out["buy:ginger"], { t: 6, d: true, for: ["a", "b"] });
  assert.deepEqual(out["buy:gin"], { t: 1, d: true }); // an id this page doesn't know passes through
  assert.equal(remoteDirty, false);
});

test("a recipe noted on a listed item is a change: it is pushed, and taken when the other side is newer", () => {
  const one = { "buy:ginger": { t: 5, d: true, for: ["a"] } }, two = { "buy:ginger": { t: 6, d: true, for: ["a", "b"] } };
  assert.equal(mergeDocs(two, one).remoteDirty, true);
  assert.deepEqual(plain(mergeDocs(one, two).toLocal), two);
  assert.deepEqual(plain(mergeDocs(one, { "buy:ginger": { t: 9, d: true, for: ["a"] } }).toLocal), {}); // same recipes: nothing to take
});
