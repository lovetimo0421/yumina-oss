import assert from "node:assert/strict";
import { before, test } from "node:test";
import { sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { workbenchElements } from "../../db/schema.js";
import { CLONE_MARK, _resetClonedVoicesForTest, isClonedVoice } from "./my-voices.js";

// A voice cloned from a recording keeps reading on S2.1; designed and catalog voices move to S3 (fish-tts.ts).

const owner = `clone-${crypto.randomUUID().slice(0, 8)}`;

before(async () => {
  assert.equal(process.env.YUMINA_LOCAL_TEST, "1", "Use the isolated server test launcher");
  await import(new URL("../../../scripts/test-local-schema.mjs", import.meta.url).href);
  await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified,username,role,birth_year)
    VALUES (${owner},${owner},${owner + "@test.invalid"},true,${owner},'user',1990)`);
  await db.insert(workbenchElements).values([
    { userId: owner, kind: "voice", name: "my-clone", description: `${CLONE_MARK} 录了一段`, voice: { provider: "fish", voiceId: "cloned0001" }, visibility: "private", status: "approved" },
    { userId: owner, kind: "voice", name: "my-design", description: "三十岁男人，嗓音温和低沉", voice: { provider: "fish", voiceId: "designed01" }, visibility: "private", status: "approved" },
  ]);
  _resetClonedVoicesForTest();
});

test("only a voice made from a recording counts as cloned", async () => {
  assert.equal(await isClonedVoice("cloned0001"), true);
  assert.equal(await isClonedVoice("designed01"), false);
  assert.equal(await isClonedVoice("faccba1a8ac54016bcfc02761285e67f"), false);
  assert.equal(await isClonedVoice(undefined), false);
});
