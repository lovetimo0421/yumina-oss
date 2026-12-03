import { useLayoutEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, AudioLines, Heart, Maximize, BookOpen, BookOpenCheck, Brain, BrainCircuit, ChevronRight, CirclePlus, Cpu, FastForward, Search, Film, GitBranch, Image, ImagePlus, Keyboard, MessageSquareDashed, Mic, Palette, Puzzle, RotateCcw, ScrollText, Settings, Share2, ShieldCheck, SlidersHorizontal, Sparkles, User, Users, X, type LucideIcon } from "lucide-react";

export type MenuRow = {id: string; label: string; extension?: boolean; disabled?: boolean};
type Group = "composer" | "extensions";
const icons: Record<string, LucideIcon> = {
  fullscreen: Maximize, support: Heart,
  model: Cpu, generation: BrainCircuit, "compose-model": Sparkles, prompts: ScrollText, persona: User, memory: Brain,
  search: Search, "extension:live-canon": BookOpenCheck, shortcuts: Keyboard, reading: BookOpen, audio: AudioLines,
  voice: Mic, illustrations: Image, "scene-video": Film, sessions: GitBranch, account: Settings,
  image: ImagePlus, assist: Sparkles, note: MessageSquareDashed, continue: FastForward, restart: RotateCcw,
  share: Share2, friends: Users, branches: GitBranch, "button-color": Palette,
  "extension:state-update-guard": ShieldCheck,
};
const composerIds = new Set(["compose-model","prompts","persona","memory","search","shortcuts","illustrations","scene-video","sessions","image","assist","note","continue","restart","share","friends","branches","button-color"]);

export function PlaySettingsMenu({rows, title, composerLabel, extensionsLabel, closeLabel, backLabel, model, onSelect, onClose}: {
  rows: MenuRow[]; title: string; composerLabel: string; extensionsLabel: string; closeLabel: string; backLabel: string;
  model: string; onSelect: (id: string) => void; onClose: () => void;
}) {
  const [group, setGroup] = useState<Group>();
  const flyoutId = useId();
  const root = useRef<HTMLDivElement>(null);
  const isExtension = (row: MenuRow) => row.extension || row.id.startsWith("extension:");
  const sections = {
    composer: rows.filter(row => composerIds.has(row.id) && !isExtension(row)),
    extensions: rows.filter(isExtension),
  };
  const direct = rows.filter(row => !composerIds.has(row.id) && !isExtension(row));
  const active = group && sections[group].length ? group : undefined;
  useLayoutEffect(() => {
    if (!active || !root.current) return;
    const layout = root.current;
    const place = () => {
      const trigger = layout.querySelector<HTMLElement>(`[data-group="${active}"]`);
      const panel = layout.querySelector<HTMLElement>(".ps-fly");
      if (!trigger || !panel) return;
      const offset = trigger.getBoundingClientRect().top - layout.getBoundingClientRect().top;
      const room = window.innerHeight * .82 - panel.offsetHeight;
      layout.style.setProperty("--ps-offset", Math.max(0, Math.min(offset, room)) + "px");
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [active, rows.length]);
  const labels = { composer: composerLabel, extensions: extensionsLabel };
  const back = () => {
    setGroup(undefined);
    window.requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>(`[data-group="${group}"]`)?.focus());
  };
  const open = (target: Group) => {
    setGroup(target);
    window.requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>(".ps-fly button[data-row]:not(:disabled)")?.focus());
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key === "Escape" || event.key === "ArrowLeft") && active) {
      event.preventDefault(); event.stopPropagation(); back(); return;
    }
    const target = event.target as HTMLButtonElement;
    if (event.key === "ArrowRight" && target.dataset.group) {
      event.preventDefault(); open(target.dataset.group as Group);
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const buttons = Array.from(target.closest("section")?.querySelectorAll<HTMLButtonElement>("button[data-row]:not(:disabled)") ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      buttons[(buttons.indexOf(target) + direction + buttons.length) % buttons.length]?.focus();
    }
  };
  const rowButton = (row: MenuRow) => {
    const Icon = icons[row.id] ?? (row.id.startsWith("extension:") ? Puzzle : SlidersHorizontal);
    return <button type="button" key={row.id} data-row="" className="ps-row" disabled={row.disabled} onClick={() => onSelect(row.id)}>
      <Icon aria-hidden="true"/><span>{row.label}</span>{row.id === "model" && model && <small title={model}>{model.split("/").pop()}</small>}
    </button>;
  };
  return <div ref={root} className="ps-layout" data-expanded={active ? "true" : undefined} onKeyDown={keys}>
    <style>{menuStyles}</style>
    <section className="ps-card ps-main" aria-label={title}>
      <header><SlidersHorizontal aria-hidden="true"/><h2>{title}</h2><button type="button" aria-label={closeLabel} onClick={onClose}><X/></button></header>
      <div className="ps-list">{direct.filter(row => row.id !== "account").map(rowButton)}
        <hr/>{(["composer", "extensions"] as const).filter(key => sections[key].length).map(key => {
          const Icon = key === "composer" ? CirclePlus : Puzzle;
          return <button key={key} type="button" data-row="" data-group={key} className="ps-row" aria-expanded={active === key} aria-controls={active === key ? flyoutId : undefined}
            onClick={() => active === key ? back() : open(key)}>
            <Icon aria-hidden="true"/><span>{labels[key]}</span><ChevronRight className="ps-arrow" aria-hidden="true"/>
          </button>;
        })}
        {direct.some(row => row.id === "account") && <><hr/>{direct.filter(row => row.id === "account").map(rowButton)}</>}
      </div>
    </section>
    {active && <section className="ps-card ps-fly" id={flyoutId} aria-label={labels[active]}>
      <header><button type="button" aria-label={backLabel} onClick={back}><ArrowLeft/></button><h3>{labels[active]}</h3></header>
      <div className="ps-list">{sections[active].map(rowButton)}</div>
    </section>}
  </div>;
}

export const menuStyles = `
.ps-layout {--ps-card:var(--color-popover,#211f26);--ps-ink:var(--color-popover-foreground,#f3eff7);--ps-line:color-mix(in srgb,currentColor 14%,transparent);--ps-gold:var(--color-primary,#dcb984);color:var(--ps-ink);display:grid;grid-template-columns:minmax(0,19rem) minmax(0,18rem);align-items:start;gap:.5rem;width:min(38rem,94vw);height:min(34rem,82dvh);font-family:inherit;text-align:start}
.ps-card {background:var(--ps-card);border:1px solid var(--ps-line);border-radius:16px;box-shadow:0 16px 48px #0005;min-width:0;overflow:hidden;display:flex;flex-direction:column;max-height:82dvh}
.ps-card header {display:flex;align-items:center;gap:10px;min-height:55px;padding:4px 10px 4px 17px;border-bottom:1px solid var(--ps-line)}
.ps-card header>svg {color:var(--ps-gold)} .ps-card h2,.ps-card h3 {line-height:1.3;font-family:inherit;font-weight:600;font-size:1.04rem;margin:0;flex:1}
.ps-card svg {width:18px;height:18px;stroke-width:1.65;flex:none}
.ps-card button {font:inherit;color:inherit;background:transparent;border:0;cursor:pointer}
.ps-card header button {display:grid;place-items:center;width:44px;height:44px;border-radius:8px}
.ps-list {padding:6px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.ps-list hr {border:0;border-top:1px solid var(--ps-line);margin:5px 8px}
.ps-row {box-sizing:border-box;display:flex;align-items:center;gap:12px;width:100%;min-height:44px;padding:8px 11px;text-align:start;border-radius:8px;font-size:.91rem!important;line-height:1.35}
.ps-row>svg {color:color-mix(in srgb,currentColor 70%,transparent)} .ps-row span {flex:1} .ps-row small {max-width:45%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:.73rem;opacity:.72}
.ps-row:hover,.ps-card header button:hover {background:color-mix(in srgb,currentColor 7%,transparent)} .ps-row[aria-expanded=true] {background:color-mix(in srgb,var(--ps-gold) 13%,transparent)}
.ps-row[aria-expanded=true]>svg {color:var(--ps-gold)} .ps-row .ps-arrow {width:15px}.ps-card button:focus-visible {outline:2px solid var(--ps-gold);outline-offset:-3px}.ps-row:disabled {opacity:.42;cursor:default}
.ps-fly {margin-top:var(--ps-offset,0px);max-height:82dvh} .ps-fly header {padding-left:4px}.ps-fly h3 {font-size:.92rem}
@media(max-width:640px){.ps-layout{display:block;width:min(22rem,94vw)}.ps-layout[data-expanded] .ps-main{display:none}.ps-fly{margin:0;max-height:82dvh}}
`;
