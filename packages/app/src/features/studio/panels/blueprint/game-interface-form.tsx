import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";
import { useEditorStore } from "@/stores/editor";
import { GameSummaryView, loadGameOptions, withGame, type GameOption } from "@/edition/slots";
import { useFeature } from "@/edition/edition";
import { HOSTED_ROUTES } from "@/edition/routes";
import { declaresGameInterface, gameInterfaceOf, gameNameOf, gameSide, withGameSide, worldGameOf } from "@/features/editor/lib/game-interface";
import { Check, DraftInput, Field, Group, Row, Segmented, inputClass } from "./controls";

type Translate = (key: string, opts?: Record<string, unknown>) => string;

/** `steam:<appid>` (a bare Steam app id or store link becomes that) or a lowercase slug; anything else is dropped. */
export function normalizeGameId(raw: string): string {
  const text = raw.trim();
  const steam = /store\.steampowered\.com\/app\/(\d+)/i.exec(text) ?? /^(?:steam:)?(\d{1,12})$/i.exec(text);
  if (steam) return `steam:${steam[1]}`;
  const slug = text.toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,63}$/.test(slug) ? slug : "";
}

/**
 * 游戏接口, on the card's own form: whether this card is a character inside
 * a game that a mod runs, and the game's name. Which variables the game
 * writes and which it reads back are set on each variable (GameSideControl):
 * that is where the creator is when they make one.
 *
 * A SpireTalk card's interface is the mod's own and only described here; a
 * card that opens a game page of ours (PvZ) is a game in another sense and
 * shows nothing.
 */
export function GameInterfaceGroup() {
  const { t } = useTranslation("editor");
  const world = useEditorStore((s) => s.worldDraft);
  const setField = useEditorStore((s) => s.setField);
  const game = worldGameOf(world);
  if (typeof game?.path === "string") return null;
  const iface = gameInterfaceOf(world);
  const declared = declaresGameInterface(game);
  const [options, setOptions] = useState<GameOption[] | null>(null);
  const [manual, setManual] = useState(false);
  // The list of games lives on yumina.io; without it a card names its game by hand.
  const hasGameDirectory = useFeature("hub");
  useEffect(() => { if (declared) void loadGameOptions().then(setOptions); }, [declared]);
  const picked = game?.id ? options?.find((o) => o.summary.gameId === game.id) ?? null : null;
  // A game typed by hand (not registered, or registered elsewhere) keeps the name and ID fields.
  const showManual = manual || (!!game?.id && !picked && options !== null);
  return (
    <Group title={t("blueprint.gameIface.title")} hint={t("blueprint.gameIface.hint")}>
      {iface && !iface.declared ? (
        <p className="text-[11.5px] leading-relaxed text-foreground/70" data-game-iface-builtin="" title={t("blueprint.gameIface.builtin", { game: gameNameOf(iface, t as Translate), inputs: iface.inputs.size, outputs: iface.outputs.size })}>
          {t("blueprint.gameIface.builtinShort", { game: gameNameOf(iface, t as Translate), inputs: iface.inputs.size, outputs: iface.outputs.size })}
        </p>
      ) : (
        <>
          <Check
            label={t("blueprint.gameIface.on")}
            checked={declared}
            // Off is null, not absent: the database keeps a `game` key that a
            // save leaves out.
            onChange={(on) => setField("game", on ? { name: game?.name ?? "", inputs: game?.inputs ?? [], outputs: game?.outputs ?? [] } : null)}
          />
          {declared && iface && (
            <div className="space-y-2 pt-1" data-game-iface="">
              <Field label={t("blueprint.gameIface.pick")}>
                <select
                  className={inputClass}
                  value={showManual ? "__other" : game?.id ?? ""}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === "__other") { setManual(true); return; }
                    setManual(false);
                    const option = options?.find((o) => o.summary.gameId === value);
                    if (option) {
                      const next = withGame(world, game, option.summary, option.summary.gameName || option.name);
                      setField("variables", next.variables);
                      setField("game", next.game);
                    } else {
                      const { id: _old, ...rest } = game!;
                      setField("game", rest);
                    }
                  }}
                >
                  <option value="">{t("blueprint.gameIface.pickNone")}</option>
                  {(options ?? []).map((o) => (
                    <option key={o.summary.gameId} value={o.summary.gameId}>
                      {o.live ? o.name : t("blueprint.gameIface.pickOwn", { name: o.name })}
                    </option>
                  ))}
                  <option value="__other">{t("blueprint.gameIface.pickOther")}</option>
                </select>
              </Field>
              {picked && (
                <div className="space-y-2 rounded-lg border border-white/10 bg-black/10 p-2.5" data-game-iface-summary="">
                  <GameSummaryView summary={picked.summary} />
                  <p className="text-[11px] leading-relaxed text-foreground/55">
                    {t("blueprint.gameIface.pickedHint", { example: `{{${picked.summary.inputs[0]?.id ?? "hearts"}}}` })}
                  </p>
                </div>
              )}
              {showManual && (<>
              <Field label={t("blueprint.gameIface.name")}>
                <DraftInput
                  value={game?.name ?? ""}
                  placeholder={t("blueprint.gameIface.namePlaceholder")}
                  onCommit={(name) => setField("game", { ...game!, name: name.trim() })}
                  className={inputClass}
                />
              </Field>
              <Field label={t("blueprint.gameIface.id")}>
                <DraftInput
                  value={game?.id ?? ""}
                  placeholder="steam:413150"
                  onCommit={(raw) => {
                    const id = normalizeGameId(raw);
                    const { id: _old, ...rest } = game!;
                    setField("game", id ? { ...rest, id } : rest);
                  }}
                  className={`${inputClass} font-mono`}
                />
              </Field>
              <p className="text-[11px] leading-relaxed text-foreground/55">{t("blueprint.gameIface.idHint")}</p>
              </>)}
              {hasGameDirectory && (
              <Link to={HOSTED_ROUTES.mods} className="inline-block text-[11px] font-semibold text-foreground/55 transition-colors hover:text-foreground">
                {t("blueprint.gameIface.manage")}
              </Link>
              )}
              <p className="text-[11px] leading-relaxed text-foreground/55" title={t("blueprint.gameIface.counts", { inputs: iface.inputs.size, outputs: iface.outputs.size })}>
                {t("blueprint.gameIface.countsShort", { inputs: iface.inputs.size, outputs: iface.outputs.size })}
              </p>
            </div>
          )}
        </>
      )}
    </Group>
  );
}

/** On a variable of a card that declares a game: which side of the game it is on. */
export function GameSideControl({ variableId }: { variableId: string }) {
  const { t } = useTranslation("editor");
  const world = useEditorStore((s) => s.worldDraft);
  const setField = useEditorStore((s) => s.setField);
  const game = worldGameOf(world);
  const iface = gameInterfaceOf(world);
  if (!game || !iface?.declared) return null;
  const side = gameSide(iface, variableId) ?? "none";
  return (
    <Row label={t("blueprint.gameIface.side")} hint={t("blueprint.gameIface.sideHint", { game: gameNameOf(iface, t as Translate) })} wide>
      <Segmented<"none" | "in" | "out">
        label={t("blueprint.gameIface.side")}
        value={side}
        onChange={(next) => setField("game", withGameSide(game, variableId, next === "none" ? null : next))}
        options={[
          { value: "none", label: t("blueprint.gameIface.sideNone") },
          { value: "in", label: t("blueprint.game.in") },
          { value: "out", label: t("blueprint.game.out") },
        ]}
      />
    </Row>
  );
}
