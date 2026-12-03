import { describe, it, expect } from "vitest";
import { mergeWorldDefinition, mergeWorldValue } from "../world/merge.js";
import { applyWorldChanges, diffWorld } from "../world/changes.js";
import { worldDefinitionSchema } from "../world/schema.js";
import type { GraphLayout } from "../graph/types.js";
import type { WorldDefinition } from "../types/index.js";

// Two people answering the same comment at once: each reply is an id-keyed
// row, so the board layout's merge (3-way, and the live change sets) keeps both.

type Note = NonNullable<GraphLayout["notes"]>[number];
const ann = { id: "u-ann", name: "Ann" };
const bo = { id: "u-bo", name: "Bo", image: null };

const comment = (replies?: Note["replies"], extra: Partial<Note> = {}): Note => ({
  id: "c1", kind: "comment", x: 0, y: 0, w: 28, h: 28, text: "Is this too long?",
  targets: ["entry:e1"], author: ann, at: "2026-11-19T10:00:00.000Z", ...(replies ? { replies } : {}), ...extra,
});
const reply = (id: string, author: typeof ann, text: string) => ({ id, author, text, at: "2026-11-19T10:05:00.000Z" });

function world(notes: Note[]): WorldDefinition {
  return {
    entries: [], variables: [], rules: [], reactions: [], audioTracks: [],
    graphLayout: { version: 5, nodes: {}, notes },
  } as unknown as WorldDefinition;
}

describe("comment replies merge", () => {
  it("keeps the first replies of two people (no replies before)", () => {
    const base = world([comment()]);
    const local = world([comment([reply("r-a", ann, "Yes")])]);
    const server = world([comment([reply("r-b", bo, "No")])]);
    const { merged, conflicts } = mergeWorldDefinition(base, local, server);
    expect(conflicts).toEqual([]);
    const replies = merged.graphLayout!.notes![0]!.replies!;
    expect(replies.map((r) => r.id).sort()).toEqual(["r-a", "r-b"]);
  });

  it("keeps both new replies after earlier ones, and a resolve beside a reply", () => {
    const first = reply("r-0", ann, "Hm");
    const base = world([comment([first])]);
    const local = world([comment([first, reply("r-a", ann, "Shorter then")])]);
    const server = world([comment([first, reply("r-b", bo, "Agreed")], { resolved: true })]);
    const { merged, conflicts } = mergeWorldDefinition(base, local, server);
    expect(conflicts).toEqual([]);
    const note = merged.graphLayout!.notes![0]!;
    expect(note.replies!.map((r) => r.id)).toEqual(expect.arrayContaining(["r-0", "r-a", "r-b"]));
    expect(note.replies).toHaveLength(3);
    expect(note.resolved).toBe(true);
  });

  it("the editor's layout merge (mergeWorldValue) keeps both too", () => {
    const base = world([comment()]).graphLayout;
    const local = world([comment([reply("r-a", ann, "Yes")])]).graphLayout;
    const server = world([comment([reply("r-b", bo, "No")])]).graphLayout;
    const { value, conflicts } = mergeWorldValue("graphLayout", base, local, server);
    expect(conflicts).toEqual([]);
    expect((value as GraphLayout).notes![0]!.replies!.map((r) => r.id).sort()).toEqual(["r-a", "r-b"]);
  });

  it("a reply sent as a change set lands on a copy that already has someone else's", () => {
    const base = world([comment()]);
    const mine = world([comment([reply("r-a", ann, "Yes")])]);
    const theirs = world([comment([reply("r-b", bo, "No")])]);
    const after = applyWorldChanges(theirs, diffWorld(base, mine));
    expect(after.graphLayout!.notes![0]!.replies!.map((r) => r.id).sort()).toEqual(["r-a", "r-b"]);
  });

  it("the schema accepts a comment and bounds its text", () => {
    const ok = worldDefinitionSchema.shape.graphLayout.safeParse({ version: 5, nodes: {}, notes: [comment([reply("r-a", bo, "Yes")], { mentions: ["u-bo"] })] });
    expect(ok.success).toBe(true);
    const long = worldDefinitionSchema.shape.graphLayout.safeParse({ version: 5, nodes: {}, notes: [comment([reply("r-a", bo, "x".repeat(5000))])] });
    expect(long.success).toBe(false);
  });
});
