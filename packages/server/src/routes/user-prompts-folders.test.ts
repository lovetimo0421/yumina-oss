import "../test/database-fixture.js";
import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { user, userPrompts, promptFolders } from "../db/schema.js";
import { auth } from "../lib/auth.js";
import { userPromptsRoutes } from "./user-prompts.js";

after(async () => { const client = (db as unknown as { $client: { closed?: boolean; close(): Promise<void> } }).$client; if (!client.closed) await client.close(); });

// A folder made with the + button starts empty; the edit form's folder picker is
// the only way to put an existing prompt into it (a player's forum post, 11/29).
// The folder must be the player's own: a stranger's folder id is refused.
test("a prompt moves into its owner's folder and back out, never into someone else's", async () => {
  const uid = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  const [owner] = await db.insert(user).values([{ id: uid, name: "Owner", email: `${uid}@test.local` }, { id: otherId, name: "Other", email: `${otherId}@test.local` }]).returning();
  const login = mock.method(auth.api, "getSession", async () => ({ user: owner, session: { id: "test-login", userId: uid, expiresAt: new Date(Date.now() + 60000) } }));
  try {
    const [mine] = await db.insert(promptFolders).values({ userId: uid, name: "Mine" }).returning();
    const [theirs] = await db.insert(promptFolders).values({ userId: otherId, name: "Theirs" }).returning();
    const [prompt] = await db.insert(userPrompts).values({ userId: uid, name: "Style", content: "x", section: "system-presets" }).returning();
    const patch = (body: unknown) => userPromptsRoutes.request(`/${prompt!.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const folderOf = async () => (await db.select().from(userPrompts).where(eq(userPrompts.id, prompt!.id)))[0]!.folderId;

    assert.equal((await patch({ folderId: mine!.id })).status, 200);
    assert.equal(await folderOf(), mine!.id);

    assert.equal((await patch({ folderId: theirs!.id })).status, 400);
    assert.equal((await patch({ folderId: 42 })).status, 400);
    assert.equal(await folderOf(), mine!.id, "a refused move leaves the prompt where it was");

    assert.equal((await patch({ folderId: null })).status, 200);
    assert.equal(await folderOf(), null);

    const create = (folderId: string) => userPromptsRoutes.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "New", folderId }) });
    assert.equal((await create(theirs!.id)).status, 400);
    assert.equal((await create(mine!.id)).status, 201);
  } finally {
    login.mock.restore();
  }
});
