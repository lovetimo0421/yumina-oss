/**
 * 每个玩家各一份: per-player variables in a multiplayer story room.
 *
 * A story room plays in the host's session, so it has one set of variables.
 * A variable marked `perPlayer` keeps the host's value where it always was
 * (so playing alone, and the host's own view, change nothing) and every
 * friend's value in the seat book under `__players`:
 *
 *   __players: { host: { name, role? }, seats: { <userId>: { name, role?, v: { <variableId>: value } } } }
 *
 * The card's screen shows each viewer their own values (viewForPlayer) and a
 * friend's writes land in their own seat only (routeGuestWrite). The AI sees
 * every player's value (the prompt builder) and changes one with
 * `[id@Name: …]` (GameStateManager.applyEffects → splitPlayerTarget/findSeat).
 */
import type { Variable, WorldDefinition } from "../types/index.js";

type Value = number | string | boolean | Record<string, unknown> | unknown[];

export const PLAYERS_KEY = "__players";
/** Inside a seat's values: that player's own behaviour cooldowns and fire counts. */
export const SEAT_RULES_KEY = "__rules";

export type PlayerSeat = { name: string; role?: string; v: Record<string, Value> };
export type PlayerSheets = { host?: { name: string; role?: string }; seats: Record<string, PlayerSeat> };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const SEAT_ID = /^[\w-]{1,64}$/;
const MAX_NAME = 60;
const cleanName = (s: unknown) => (typeof s === "string" ? s.replace(/[\r\n\t[\]@:]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME) : "");

export function perPlayerVariables(world: Pick<WorldDefinition, "variables">): Variable[] {
  return (world.variables ?? []).filter((v) => v.perPlayer === true && !v.formula);
}

/** The seat book from a variables map, tolerant of anything a client or an old save put there. */
export function readPlayerSheets(variables: Record<string, unknown> | undefined | null): PlayerSheets {
  const raw = variables?.[PLAYERS_KEY];
  const out: PlayerSheets = { seats: {} };
  if (!isRecord(raw)) return out;
  if (isRecord(raw.host) && cleanName(raw.host.name)) {
    out.host = { name: cleanName(raw.host.name), ...(cleanName(raw.host.role) ? { role: cleanName(raw.host.role) } : {}) };
  }
  if (isRecord(raw.seats)) {
    for (const [id, seat] of Object.entries(raw.seats)) {
      if (!SEAT_ID.test(id) || !isRecord(seat)) continue;
      out.seats[id] = {
        name: cleanName(seat.name) || "Player",
        ...(cleanName(seat.role) ? { role: cleanName(seat.role) } : {}),
        v: isRecord(seat.v) ? (seat.v as Record<string, Value>) : {},
      };
    }
  }
  return out;
}

/** True when the card has per-player variables and a friend holds a seat. */
export function hasPlayerSeats(world: Pick<WorldDefinition, "variables">, variables: Record<string, unknown> | undefined | null): boolean {
  return perPlayerVariables(world).length > 0 && Object.keys(readPlayerSheets(variables).seats).length > 0;
}

/**
 * The variables as one friend in the room sees them: their own value for each
 * per-player variable (the default until they set one). The host, or anyone
 * without a seat id, sees the variables as they are.
 */
export function viewForPlayer(
  world: Pick<WorldDefinition, "variables">,
  variables: Record<string, unknown>,
  userId: string | null | undefined,
): Record<string, unknown> {
  const own = perPlayerVariables(world);
  if (!own.length || !userId) return variables;
  const seat = readPlayerSheets(variables).seats[userId];
  const out = { ...variables };
  for (const v of own) out[v.id] = seat && seat.v[v.id] !== undefined ? seat.v[v.id] : clone(v.defaultValue);
  return out;
}

/**
 * A friend's write from the card's screen. Per-player values go to their own
 * seat (created on first write, named `name`); the seat book itself and
 * anyone else's seat are never theirs to write. Everything else passes
 * through as a shared write. Returns the patch to merge.
 */
export function routeGuestWrite(
  world: Pick<WorldDefinition, "variables">,
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  userId: string,
  name: string,
  coerce: (variable: Variable, value: unknown) => Value | undefined = defaultCoerce,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...patch };
  delete out[PLAYERS_KEY];
  const own = perPlayerVariables(world);
  if (!own.length || !SEAT_ID.test(userId)) return out;
  const byKey = new Map<string, Variable>();
  for (const v of own) { byKey.set(v.id, v); if (v.name) byKey.set(v.name, v); }
  const sheets = readPlayerSheets(current);
  const seat: PlayerSeat = sheets.seats[userId] ? { ...sheets.seats[userId]!, v: { ...sheets.seats[userId]!.v } } : { name: cleanName(name) || "Player", v: {} };
  let touched = !sheets.seats[userId];
  for (const [key, value] of Object.entries(patch)) {
    const v = byKey.get(key);
    if (!v) continue;
    delete out[key];
    const coerced = coerce(v, value);
    if (coerced === undefined) continue;
    seat.v[v.id] = coerced;
    touched = true;
  }
  if (!touched) return out;
  out[PLAYERS_KEY] = { ...sheets, seats: { ...sheets.seats, [userId]: seat } };
  return out;
}

function defaultCoerce(variable: Variable, value: unknown): Value | undefined {
  switch (variable.type) {
    case "number": {
      const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
      if (!Number.isFinite(n)) return undefined;
      const lo = typeof variable.min === "number" ? Math.max(variable.min, n) : n;
      return typeof variable.max === "number" ? Math.min(variable.max, lo) : lo;
    }
    case "boolean":
      return typeof value === "boolean" ? value : value === "true" ? true : value === "false" ? false : undefined;
    case "string":
      return typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;
    default:
      return value !== null && typeof value === "object" ? (clone(value) as Value) : undefined;
  }
}

/**
 * Names on the seats, as the room calls its players this round (the roster:
 * role and persona name). Returns the updated seat book, or null when nothing
 * changed. Friends who left keep their seat and values, under their last name.
 */
export function withSeatNames(
  variables: Record<string, unknown>,
  host: { name: string; role?: string | null },
  members: ReadonlyArray<{ userId: string; name: string; role?: string | null }>,
): PlayerSheets | null {
  const sheets = readPlayerSheets(variables);
  const named = (name: unknown, role: unknown) => {
    const r = cleanName(role);
    return { name: cleanName(name) || "Player", ...(r ? { role: r } : {}) };
  };
  const next: PlayerSheets = { host: named(host.name, host.role), seats: { ...sheets.seats } };
  // Every player answers to a name of their own, so `[hp@Name]` can only
  // mean one of them: a second "Alex" in the room becomes "Alex 2".
  const used = new Set([norm(next.host!.name)]);
  const unique = (p: { name: string; role?: string }) => {
    let name = p.name;
    for (let k = 2; used.has(norm(name)); k++) name = `${p.name.slice(0, MAX_NAME - 4)} ${k}`;
    used.add(norm(name));
    return { ...p, name };
  };
  const seated = new Set<string>();
  for (const m of members) {
    if (!SEAT_ID.test(m.userId) || seated.has(m.userId)) continue;
    seated.add(m.userId);
    next.seats[m.userId] = { ...unique(named(m.name, m.role)), v: sheets.seats[m.userId]?.v ?? {} };
  }
  // Players who left keep their sheet, under a name nobody present has.
  for (const [id, seat] of Object.entries(next.seats)) {
    if (!seated.has(id)) next.seats[id] = { ...seat, ...unique({ name: seat.name, ...(seat.role ? { role: seat.role } : {}) }) };
  }
  const same = JSON.stringify(next.host) === JSON.stringify(sheets.host)
    && Object.keys(next.seats).length === Object.keys(sheets.seats).length
    && Object.entries(next.seats).every(([id, s]) => {
      const was = sheets.seats[id];
      return !!was && was.name === s.name && was.role === s.role;
    });
  return same ? null : next;
}

/** `hp@Bob` → { base: "hp", who: "Bob" }; null when there is no `@`. */
/**
 * A reply's save, seat by seat. The reply read `base`, changed some players'
 * values (`turn`), and meanwhile friends saved their own (`live`): keep every
 * value the reply did not change from `live`, so a friend's write during the
 * reply survives. Undefined when neither side has seats.
 */
export function reconcilePlayerSheets(live: unknown, base: unknown, turn: unknown): PlayerSheets | undefined {
  const pick = (v: unknown) => readPlayerSheets({ [PLAYERS_KEY]: v });
  const [l, b, t] = [pick(live), pick(base), pick(turn)];
  if (!l.host && !t.host && !Object.keys(l.seats).length && !Object.keys(t.seats).length) return undefined;
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const out: PlayerSheets = clone(l);
  if (!same(t.host, b.host)) out.host = clone(t.host);
  for (const [id, seat] of Object.entries(t.seats)) {
    const was = b.seats[id];
    const into = (out.seats[id] ??= { name: seat.name, ...(seat.role ? { role: seat.role } : {}), v: {} });
    if (!was || seat.name !== was.name) into.name = seat.name;
    if (!was || seat.role !== was.role) { if (seat.role) into.role = seat.role; else delete into.role; }
    for (const [key, value] of Object.entries(seat.v)) if (!same(value, was?.v[key])) into.v[key] = clone(value);
  }
  return out;
}

export function splitPlayerTarget(variableId: string): { base: string; who: string } | null {
  const at = variableId.lastIndexOf("@");
  if (at <= 0) return null;
  const base = variableId.slice(0, at).trim();
  const who = cleanName(variableId.slice(at + 1));
  return base && who ? { base, who } : null;
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const labels = (p: { name: string; role?: string }) => [p.name, p.role, p.role ? `${p.role} (${p.name})` : undefined].filter((x): x is string => !!x).map(norm);

/**
 * Who `[id@Name]` means: the host, a seat (by name, role, or "Role (Name)"),
 * or nobody. A name more than one player answers to changes nobody, unless
 * one of them is named exactly that way in full ("Role (Name)").
 */
export function findSeat(sheets: PlayerSheets, who: string): { kind: "host" } | { kind: "seat"; userId: string } | null {
  const want = norm(who);
  if (!want) return null;
  type Hit = { kind: "host" } | { kind: "seat"; userId: string };
  const all: Array<{ hit: Hit; p: { name: string; role?: string } }> = [
    ...(sheets.host ? [{ hit: { kind: "host" as const }, p: sheets.host }] : []),
    ...Object.entries(sheets.seats).map(([userId, seat]) => ({ hit: { kind: "seat" as const, userId }, p: seat })),
  ];
  const hits = all.filter((c) => labels(c.p).includes(want));
  if (hits.length === 1) return hits[0]!.hit;
  const exact = hits.filter((c) => norm(playerLabel(c.p)) === want);
  return exact.length === 1 ? exact[0]!.hit : null;
}

/**
 * One player's lines of a room round (`[Role (Name)]: …`, each line running
 * to the next speaker), joined. Null when the text has no speaker lines at
 * all (not a room round): read it whole.
 */
export function playerLines(content: string, label: string): string | null {
  const want = norm(label);
  const out: string[] = [];
  let mine = false;
  let anySpeaker = false;
  for (const line of content.split("\n")) {
    const m = /^\[([^\]\n]+)\]:\s?(.*)$/.exec(line);
    if (m) {
      anySpeaker = true;
      mine = norm(m[1]!) === want;
      if (mine) out.push(m[2]!);
    } else if (mine) out.push(line);
  }
  return anySpeaker ? out.join("\n").trim() : null;
}

/** How a player is named in the prompt: "Role (Name)" or "Name". */
export function playerLabel(p: { name: string; role?: string }): string {
  return p.role ? `${p.role} (${p.name})` : p.name;
}
