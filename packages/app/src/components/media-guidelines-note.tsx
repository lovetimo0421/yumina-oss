import { useId, useState } from "react";
import { ChevronDown, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DOCS_URLS } from "@/lib/docs-urls";
import { useFeature } from "@/edition/edition";
import { cn } from "@/lib/utils";

interface MediaGuidelinesNoteProps {
  usage?: "public" | "assets" | "profile";
  className?: string;
}

/**
 * The image rules at the point of upload, separate from upload errors. Closed, it is one line that names the
 * rules; a tap opens them. Shown in full it put about sixty words above every upload button on ten screens, and
 * the owner asked for the title alone until someone wants to read it (11/30).
 */
export function MediaGuidelinesNote({ usage = "public", className }: MediaGuidelinesNoteProps) {
  const { t } = useTranslation("common");
  const titleId = useId();
  const bodyId = useId();
  const hasHub = useFeature("hub");
  const [open, setOpen] = useState(false);

  if (!hasHub) return null;

  return (
    <aside
      role="note"
      aria-labelledby={titleId}
      className={cn("rounded-lg border border-amber-500/20 bg-amber-500/5 text-xs leading-5 text-muted-foreground", className)}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left"
      >
        <Info className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <span id={titleId} className="min-w-0 flex-1 font-medium text-foreground">
          {t(`mediaGuidelines.${usage}Title`)}
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform duration-200", open && "rotate-180")} aria-hidden="true" />
      </button>
      <div id={bodyId} hidden={!open} className="px-3 pb-3 pl-9">
        <p>{t("mediaGuidelines.effectiveNotice")}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {usage === "profile" ? (
            <>
              <li>{t("mediaGuidelines.profileSafe")}</li>
              <li>{t("mediaGuidelines.profileExplicit")}</li>
            </>
          ) : (
            <>
              <li>
                <strong className="font-medium text-foreground">{t("mediaGuidelines.limited")}</strong>{" "}
                {t("mediaGuidelines.limitedRule")}
              </li>
              <li>
                <strong className="font-medium text-foreground">{t("mediaGuidelines.limitless")}</strong>{" "}
                {t(usage === "assets" ? "mediaGuidelines.limitlessAssetsRule" : "mediaGuidelines.limitlessPublicRule")}
              </li>
            </>
          )}
        </ul>
        <p className="mt-1.5">
          {usage !== "assets" && <>{t("mediaGuidelines.blurRule")} </>}
          <a
            href={DOCS_URLS.publishingMedia}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-sm font-medium text-foreground underline decoration-foreground/40 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("mediaGuidelines.fullRules")}
          </a>
        </p>
      </div>
    </aside>
  );
}
