import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { db } from "../db/index.js";
import { user, worldCollaborators, worldTesters, worlds } from "../db/schema.js";
import { appAccessDenial, toAppClient } from "./oauth-apps.js";
import { appAccessDenialFor, appGameRoots, onGameCardTeam } from "./game-card-team.js";

before(async () => { await import(new URL("../../scripts/test-local-schema.mjs", import.meta.url).href); });

// Run only through scripts/test-local.mjs (isolated in-memory database).
async function people(...names: string[]) {
  const ids = names.map(() => crypto.randomUUID());
  await db.insert(user).values(ids.map((id, i) => ({ id, name: names[i]!, email: `${id}@test.local`, username: `u${id.slice(0, 8)}` })));
  return ids as string[];
}
async function card(creatorId: string, gamePath: string | null, status = "draft") {
  const [w] = await db.insert(worlds).values({ creatorId, name: "Hearing", status, schema: gamePath ? { game: { path: gamePath } } : {}, language: "en", gamePath }).returning();
  return w!.id;
}
const game = (ownerId: string, redirectUris: string[], metadata: Record<string, unknown> = {}) => toAppClient({
  clientId: `ym_${crypto.randomUUID().slice(0, 8)}`, name: "Hearing", metadata: { developerApp: true, status: "development", ...metadata },
  disabled: false, scopes: ["ai:chat"], userId: ownerId, redirectUris,
});
const HEARING = ["http://127.0.0.1:47613/callback", "https://yumina.io/api/apps/link/callback", "https://yumina.io/senate-hearing/"];

describe("a game in development and the people on its card", { concurrency: false }, () => {
  it("reads the first-party game pages out of an app's return addresses", () => {
    assert.deepEqual(appGameRoots(HEARING), ["/senate-hearing"]);
    assert.deepEqual(appGameRoots(["http://127.0.0.1:7850/", "https://example.com/play", "not a url"]), []);
    assert.deepEqual(appGameRoots(["https://yumina.io/senate-hearing-two/"]), []);
  });

  it("lets in an accepted collaborator and an active tester of the developer's card, and nobody else", async () => {
    const [dev, editor, viewer, pending, removed, tester, stranger] = await people("Dev", "Editor", "Viewer", "Pending", "Removed", "Tester", "Stranger");
    const w = await card(dev!, "/senate-hearing/");
    await db.insert(worldCollaborators).values([
      { worldId: w, userId: editor!, role: "editor", status: "accepted", acceptedAt: new Date(), invitedBy: dev! },
      { worldId: w, userId: viewer!, role: "viewer", status: "accepted", acceptedAt: new Date(), invitedBy: dev! },
      { worldId: w, userId: pending!, role: "editor", status: "pending", invitedBy: dev! },
      { worldId: w, userId: removed!, role: "editor", status: "removed", invitedBy: dev! },
    ]);
    await db.insert(worldTesters).values({ worldId: w, userId: tester!, invitedBy: dev! });
    const app = game(dev!, HEARING);

    for (const id of [editor!, viewer!, tester!]) {
      assert.equal(appAccessDenial(app, id), "in_development");
      assert.equal(await appAccessDenialFor(app, id), null);
    }
    for (const id of [pending!, removed!, stranger!]) assert.equal(await appAccessDenialFor(app, id), "in_development");
    assert.equal(await appAccessDenialFor(app, dev!), null);
  });

  it("does not let a card's team into another developer's game, or into a game the card does not play", async () => {
    const [dev, other, editor] = await people("Dev", "Other", "Editor");
    const w = await card(dev!, "/senate-hearing/");
    const chat = await card(dev!, null);
    await db.insert(worldCollaborators).values([
      { worldId: w, userId: editor!, role: "editor", status: "accepted", acceptedAt: new Date(), invitedBy: dev! },
      { worldId: chat, userId: editor!, role: "editor", status: "accepted", acceptedAt: new Date(), invitedBy: dev! },
    ]);
    // Someone else's game naming the same page: the card is not theirs.
    assert.equal(await onGameCardTeam(game(other!, HEARING), editor!), false);
    // The developer's other game, on a different page.
    assert.equal(await onGameCardTeam(game(dev!, ["https://yumina.io/pvz/"]), editor!), false);
    // A game with no page on Yumina (a desktop game): only its named testers.
    assert.equal(await onGameCardTeam(game(dev!, ["http://127.0.0.1:47613/callback"]), editor!), false);
    assert.equal(await onGameCardTeam(game(dev!, HEARING), editor!), true);
  });

  it("changes nothing for a suspended game", async () => {
    const [dev, editor] = await people("Dev", "Editor");
    const w = await card(dev!, "/senate-hearing/");
    await db.insert(worldCollaborators).values({ worldId: w, userId: editor!, role: "editor", status: "accepted", acceptedAt: new Date(), invitedBy: dev! });
    assert.equal(await appAccessDenialFor(game(dev!, HEARING, { status: "suspended" }), editor!), "suspended");
  });
});
