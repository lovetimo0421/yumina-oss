import {
  ArrowLeft,
  Brain,
  Cpu,
  Film,
  Images,
  Maximize,
  MoreHorizontal,
  Search,
  ShieldCheck,
  Settings,
  Users,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const toolbarButtonClass = "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/[0.035] text-muted-foreground transition-all hover:-translate-y-px hover:bg-gold/[0.10] hover:text-action-primary-hover";

interface GalleryAction {
  label: string;
  revealed: number;
  total: number;
  onSelect: () => void;
}

interface FullscreenFloatingControlsProps {
  backLabel?: string;
  moreLabel: string;
  settingsLabel?: string;
  onSettings?: () => void;
  /** Absent on a read-only record, where no reply will be written. */
  modelLabel?: string;
  gallery?: GalleryAction;
  memoryLabel?: string;
  /** Chat-history search; absent where the player cannot search (not their session). */
  searchLabel?: string;
  onSearch?: () => void;
  stateGuardLabel?: string;
  onStateGuard?: () => void;
  sceneVideoLabel?: string;
  onSceneVideo?: () => void;
  storyRoomLabel?: string;
  onStoryRoom?: () => void;
  fullscreenLabel: string;
  /** Moderation restricts general actions; Scene video retains its own explicit access. */
  showActions: boolean;
  onBack: () => void;
  onModel: () => void;
  onMemory: () => void;
  onFullscreen: () => void;
  onInteractionStart: () => void;
  onMenuOpenChange: (open: boolean) => void;
}

export function shouldPauseFloatingBarAutoHide(pointerOverBar: boolean, menuOpen: boolean) {
  return pointerOverBar || menuOpen;
}

export function FullscreenFloatingControls({
  backLabel,
  moreLabel,
  settingsLabel,
  onSettings,
  modelLabel,
  gallery,
  memoryLabel,
  searchLabel,
  onSearch,
  stateGuardLabel,
  onStateGuard,
  sceneVideoLabel,
  onSceneVideo,
  storyRoomLabel,
  onStoryRoom,
  fullscreenLabel,
  showActions,
  onBack,
  onModel,
  onMemory,
  onFullscreen,
  onInteractionStart,
  onMenuOpenChange,
}: FullscreenFloatingControlsProps) {
  return (
    <>
      {backLabel && (
        <button
          onPointerDown={onInteractionStart}
          onClick={onBack}
          className={toolbarButtonClass}
          title={backLabel}
          aria-label={backLabel}
        >
          <ArrowLeft className="h-[18px] w-[18px]" />
        </button>
      )}
      {(showActions || (sceneVideoLabel && onSceneVideo)) && (
        <>
          {settingsLabel && onSettings && (
            <button
              type="button"
              onPointerDown={onInteractionStart}
              onClick={onSettings}
              className={toolbarButtonClass}
              title={settingsLabel}
              aria-label={settingsLabel}
            >
              <Settings className="h-[18px] w-[18px]" />
            </button>
          )}
          <DropdownMenu onOpenChange={onMenuOpenChange}>
            <DropdownMenuTrigger asChild>
              <button
                onPointerDown={onInteractionStart}
                className={`${toolbarButtonClass} data-[state=open]:bg-gold/[0.12] data-[state=open]:text-action-primary-hover`}
                title={moreLabel}
                aria-label={moreLabel}
              >
                <MoreHorizontal className="h-[18px] w-[18px]" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="center"
              sideOffset={8}
              className="min-w-52 rounded-xl border-gold/25 bg-popover/95 p-1.5 text-foreground shadow-[0_18px_45px_rgba(0,0,0,0.5)] backdrop-blur-xl"
            >
              {showActions && modelLabel && (
                <DropdownMenuItem
                  onSelect={onModel}
                  className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground"
                >
                  <Cpu className="h-4 w-4 text-gold" />
                  {modelLabel}
                </DropdownMenuItem>
              )}
              {showActions && gallery && (
                <DropdownMenuItem
                  onSelect={gallery.onSelect}
                  className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground"
                >
                  <Images className="h-4 w-4 text-gold" />
                  <span className="flex-1">{gallery.label}</span>
                  <span className="rounded-full bg-gold/15 px-1.5 text-[11px] tabular-nums text-foreground/60">
                    {gallery.revealed}/{gallery.total}
                  </span>
                </DropdownMenuItem>
              )}
              {showActions && searchLabel && onSearch && (
                <DropdownMenuItem
                  onSelect={onSearch}
                  className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground"
                >
                  <Search className="h-4 w-4 text-gold" />
                  {searchLabel}
                </DropdownMenuItem>
              )}
              {showActions && memoryLabel && (
                <DropdownMenuItem
                  onSelect={onMemory}
                  className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground"
                >
                  <Brain className="h-4 w-4 text-gold" />
                  {memoryLabel}
                </DropdownMenuItem>
              )}
              {showActions && stateGuardLabel && onStateGuard && (
                <DropdownMenuItem onSelect={onStateGuard} className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground">
                  <ShieldCheck className="h-4 w-4 text-gold" />
                  {stateGuardLabel}
                </DropdownMenuItem>
              )}
              {showActions && storyRoomLabel && onStoryRoom && (
                <DropdownMenuItem onSelect={onStoryRoom} className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground">
                  <Users className="h-4 w-4 text-gold" />
                  {storyRoomLabel}
                </DropdownMenuItem>
              )}
              {sceneVideoLabel && onSceneVideo && (
                <DropdownMenuItem onSelect={onSceneVideo} className="min-h-11 gap-2.5 rounded-lg px-3 focus:bg-gold/[0.10] focus:text-foreground">
                  <Film className="h-4 w-4 text-gold" />
                  {sceneVideoLabel}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {showActions && (
            <button
              onPointerDown={onInteractionStart}
              onClick={onFullscreen}
              className="flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-0 text-[0.9rem] font-semibold text-primary-foreground shadow-[0_10px_26px_rgba(0,0,0,0.32),0_0_18px_rgba(201,162,94,0.16)] transition-all hover:-translate-y-px hover:bg-primary-hover hover:text-primary-foreground sm:w-auto sm:px-3.5"
              title={fullscreenLabel}
              aria-label={fullscreenLabel}
            >
              <Maximize className="h-[18px] w-[18px]" />
              <span className="hidden whitespace-nowrap sm:inline">{fullscreenLabel}</span>
            </button>
          )}
        </>
      )}
    </>
  );
}
