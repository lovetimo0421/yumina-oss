import { eq, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { agentRuns } from "../../db/schema.js";
import type { ChatMessage } from "../llm/types.js";

/**
 * When the Studio assistant may put a paid proposal in front of the creator. The prompt asks the
 * model to propose media only when asked; this file is the part that does not depend on the model
 * obeying: every rule here is checked by the server before a card is shown, and a refusal goes back
 * to the model as the tool's error, with the reason.
 *
 * Kept in the run's own `context` (JSON, no new column): how many proposals the run has made, and
 * the signatures of the ones the creator declined.
 */

/** Paid proposals one run (one creator message and its follow-through) may show. */
export const MEDIA_PROPOSALS_PER_RUN = 4;
/** Paid proposals one conversation may show. */
export const MEDIA_PROPOSALS_PER_CONVERSATION = 40;

// Words that say the creator wants something made or shown: pictures, video, voice, music, sound, 3D.
// Conservative on purpose: a miss blocks a proposal the creator wanted, so the list is wide and a
// short reply to an assistant that just offered media counts too (creatorAskedForMedia). Words that
// mostly mean something else on a card ("theme", "model", "scene", "narrative", "visual novel",
// 背景故事, 画布, 音量, 换模型) are left out or cut before the check (NOT_MEDIA).
//
// Latin and Cyrillic words: "stem*" matches any ending, a bare word matches itself with an optional
// plural. Either may follow Han, kana or Hangul directly (加个bgm, 做个PV, このキャラのBGM).
const LATIN = [
  // en
  "image*", "picture*", "pic", "photo*", "draw*", "art", "artwork*", "illustrat*", "cover", "portrait*", "avatar*", "sprite*",
  "background*", "backdrop*", "wallpaper*", "banner*", "icon*", "logo*", "map", "thumbnail*", "cg", "pv", "gif",
  "video*", "clip", "animat*", "movie*", "film", "trailer*", "cutscene*", "cinematic*",
  "voice*", "voiceover*", "speak*", "narration", "audio", "sound*", "sfx", "music*", "song", "bgm", "soundtrack*", "jingle", "ambien*",
  "3d", "mesh*", "media", "asset*", "paint*", "generat*", "render*",
  // es
  "imagen*", "imágen*", "foto*", "dibuj*", "ilustr*", "portada*", "retrato*", "fondo*", "miniatura*", "vídeo*", "animaci*",
  "tráiler*", "genera*", "voz", "voces", "doblaje", "narración", "sonido*", "música*", "musica*", "canción*", "cancion*",
  // id
  "gambar*", "sampul*", "potret*", "latar", "ilustrasi", "suara", "musik", "lagu", "animasi",
  // ru
  "изображ*", "картин*", "рисун*", "нарису*", "облож*", "портрет*", "фон", "фона", "фоне", "обои", "аватар*", "иконк*", "логотип*",
  "иллюстр*", "видео", "клип*", "трейлер*", "анимац*", "голос*", "озвуч*", "звук*", "музык*", "песн*", "мелоди*", "саундтрек*", "сгенер*",
];
const OTHER = [
  // zh, zh-Hant
  "图", "圖", "画", "畫", "绘", "繪", "封面", "立绘", "立繪", "头像", "頭像", "背景", "照片", "原画", "原畫", "表情包", "贴图", "貼圖",
  "视频", "視頻", "影片", "动画", "動畫", "片头", "片頭", "片尾", "宣传片", "宣傳片", "短片", "预告", "預告",
  "配音", "声音", "聲音", "语音", "語音", "朗读", "朗讀", "音乐", "音樂", "配乐", "配樂", "音效", "音频", "音頻", "歌", "曲子", "作曲",
  "素材", "插画", "插畫", "建模", "生成",
  // ja
  "画像", "絵", "イラスト", "表紙", "カバー", "サムネ", "挿絵", "立ち絵", "アイコン", "写真", "動画", "ビデオ", "ムービー", "映像", "アニメ",
  "声", "ボイス", "音声", "ナレーション", "音楽", "サウンド", "効果音", "描い",
  // ko
  "그림", "이미지", "사진", "일러스트", "표지", "커버", "썸네일", "아바타", "초상", "배경", "로고", "아이콘", "영상", "비디오", "애니메이션",
  "목소리", "음성", "내레이션", "더빙", "음악", "노래", "사운드", "배경음", "브금", "효과음", "그려", "생성",
];
/** Phrases that contain a media word but are about something else: cut before the check. */
const NOT_MEDIA = [
  "背景故事", "背景设定", "背景設定", "背景介绍", "背景介紹", "背景资料", "背景資料", "画布", "畫布", "音量", "发音", "發音",
  "배경 이야기", "배경 설정", "배경이야기", "배경설정",
  "visual novel", "cover letter", "background story", "backstory", "art style guide",
];
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const LETTER = String.raw`\p{Script=Latin}\p{Script=Cyrillic}`;
const LATIN_RE = new RegExp(
  `(?<![${LETTER}\\p{N}])(?:${LATIN.map((w) => w.endsWith("*") ? escape(w.slice(0, -1)) : `${escape(w)}(?:s|es)?(?![${LETTER}])`).join("|")})`,
  "iu",
);

/** Whether a text speaks of media at all (a conservative keyword check in en, zh, zh-Hant, ja, es, ko, ru, id). */
export function hasMediaIntent(text: string): boolean {
  if (!text) return false;
  let lower = text.toLowerCase();
  for (const phrase of NOT_MEDIA) lower = lower.split(phrase).join(" ");
  return LATIN_RE.test(lower) || OTHER.some((word) => lower.includes(word));
}

const textOf = (message: ChatMessage | undefined): string => {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return "";
  return (message.content as Array<{ type?: string; text?: string }>).map((part) => (part.type === "text" ? part.text ?? "" : "")).join(" ");
};

/** A reply this short answers what the assistant just said ("yes", "好", "go ahead"), so the assistant's words count. */
const SHORT_REPLY_CHARS = 40;

/**
 * Whether the creator asked for media: their latest words (the run's message and anything they sent
 * while it worked) speak of it, or they sent a picture, or they answered in a few words an
 * assistant turn that had offered it, or they started this task themselves (a job, or a build sheet
 * they confirmed: what it makes was agreed on the sheet, and each paid thing still waits on its card).
 */
export function creatorAskedForMedia(input: { creatorTexts: readonly string[]; attachedPicture?: boolean; previousAssistantText?: string; startedTask?: boolean }): boolean {
  if (input.attachedPicture || input.startedTask) return true;
  if (input.creatorTexts.some(hasMediaIntent)) return true;
  const last = input.creatorTexts.at(-1)?.trim() ?? "";
  return last.length > 0 && last.length <= SHORT_REPLY_CHARS && hasMediaIntent(input.previousAssistantText ?? "");
}

/** The last thing the assistant said to the creator before their latest message, from a run's message list. */
export function assistantTextBeforeLastUserMessage(messages: readonly ChatMessage[]): string {
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "user") { at = i; break; }
  for (let i = at - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "assistant" && textOf(message).trim()) return textOf(message);
    if (message.role === "user") break;
  }
  return "";
}

export interface ProposalHistory {
  /** Proposals this run has shown. */
  inRun: number;
  /** Proposals the whole conversation has shown, this run's included. */
  inConversation: number;
  /** Signatures declined in this run. */
  declinedHere: readonly string[];
  /** Signatures declined earlier in the conversation. */
  declinedBefore: readonly string[];
  /** The creator's own words in this run: the message that started it and anything sent while it worked. */
  creatorTexts: readonly string[];
  attachedPicture: boolean;
  /** The creator started this task themselves: a job, or a build sheet they confirmed. */
  startedTask?: boolean;
}

interface RunMediaContext { mediaProposals?: number; declinedMedia?: string[]; steers?: Array<{ text?: string }>; [key: string]: unknown }

/** What the conversation's runs recorded, read from the primary (a guard read before a spend decision). */
export async function loadProposalHistory(runId: string, conversationId: string | null | undefined): Promise<ProposalHistory> {
  const rows = await db.select({ id: agentRuns.id, context: agentRuns.context }).from(agentRuns)
    .where(conversationId ? eq(agentRuns.conversationId, conversationId) : eq(agentRuns.id, runId));
  let inRun = 0, inConversation = 0;
  const declinedHere: string[] = [], declinedBefore: string[] = [], creatorTexts: string[] = [];
  let attachedPicture = false, startedTask = false;
  for (const row of rows) {
    const context = (row.context ?? {}) as RunMediaContext;
    const made = Number(context.mediaProposals) || 0;
    inConversation += made;
    const declined = Array.isArray(context.declinedMedia) ? context.declinedMedia.filter((s): s is string => typeof s === "string") : [];
    if (row.id !== runId) { declinedBefore.push(...declined); continue; }
    inRun = made;
    declinedHere.push(...declined);
    startedTask = context.jobApproved === true || (context.mode === "build" && !!context.buildProposal && typeof context.buildProposal === "object");
    // The creator's message for this run is kept on its context (lib/studio-conversations.ts).
    const message = context.studioUserMessage as ChatMessage | undefined;
    if (message) {
      creatorTexts.push(textOf(message));
      attachedPicture = Array.isArray(message.content) && (message.content as Array<{ type?: string }>).some((part) => part.type === "image_url");
    }
    for (const steer of Array.isArray(context.steers) ? context.steers : []) if (typeof steer?.text === "string") creatorTexts.push(steer.text);
  }
  return { inRun, inConversation, declinedHere, declinedBefore, creatorTexts, attachedPicture, startedTask };
}

/** A proposal was shown: count it on the run. */
export async function recordProposalShown(runId: string): Promise<void> {
  await db.update(agentRuns).set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{mediaProposals}',
    to_jsonb(coalesce((${agentRuns.context}->>'mediaProposals')::int, 0) + 1))` }).where(eq(agentRuns.id, runId));
}

/** The creator said no: remember what to, for the rest of the conversation. */
export async function recordProposalDeclined(runId: string, signature: string): Promise<void> {
  await db.update(agentRuns).set({ context: sql`jsonb_set(coalesce(${agentRuns.context}, '{}'::jsonb), '{declinedMedia}',
    coalesce(${agentRuns.context}->'declinedMedia', '[]'::jsonb) || to_jsonb(${signature}::text))` }).where(eq(agentRuns.id, runId));
}

/** Set STUDIO_MEDIA_INTENT_CHECK=off to leave "only when asked" to the prompt alone. */
export function intentCheckEnabled(): boolean {
  return (process.env.STUDIO_MEDIA_INTENT_CHECK ?? "").toLowerCase() !== "off";
}

/**
 * Why a proposal may not be shown now, in words for the model; null when it may.
 *  1. one paid proposal a turn;
 *  2. the caps above;
 *  3. nothing the creator declined: never again in the run it was declined in, and later only when
 *     the creator's new message asks for media;
 *  4. only when the creator asked for media.
 */
export function proposalRefusal(input: {
  paidCallsThisTurn: number; signature: string; history: ProposalHistory; previousAssistantText: string; checkIntent?: boolean;
}): string | null {
  const { history } = input;
  if (input.paidCallsThisTurn > 1) {
    return "One paid proposal at a time: the creator answers one card before the next. None of these were shown. Propose the first alone; the rest after they answer (several different pictures at once go through generate_images).";
  }
  if (history.inRun >= MEDIA_PROPOSALS_PER_RUN) {
    return `This request has already shown ${MEDIA_PROPOSALS_PER_RUN} paid proposals, the most one request may. Do not propose more now: say what else you would make and let the creator ask.`;
  }
  if (history.inConversation >= MEDIA_PROPOSALS_PER_CONVERSATION) {
    return `This conversation has shown ${MEDIA_PROPOSALS_PER_CONVERSATION} paid proposals, the most one conversation may. Tell the creator they can make it themselves in the Atelier or on the spot on the canvas, or start a new chat.`;
  }
  const asked = creatorAskedForMedia({ creatorTexts: history.creatorTexts, attachedPicture: history.attachedPicture, previousAssistantText: input.previousAssistantText, startedTask: history.startedTask });
  if (history.declinedHere.includes(input.signature) || (history.declinedBefore.includes(input.signature) && !asked)) {
    return "The creator declined exactly this earlier in the conversation. It was not shown again. Do not propose it unless they ask for it.";
  }
  if (input.checkIntent !== false && !asked) {
    return "The creator's message did not ask for media, so no card was shown. Do not propose paid media on your own: finish what they asked, and if something made would help, say so in one short line and let them ask.";
  }
  return null;
}
