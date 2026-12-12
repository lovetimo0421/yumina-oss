export { getAiAudioTracks, filterAiAudioEffects, isLoopingTrack, filterResumableAudioEffects } from "./audio/ai-audio.js";

// Types
export type {
  Variable,
  VariableSet,
  VariableField,
  VariableActivation,
  Condition,
  Rule,
  RuleTrigger,
  RuleNotification,
  Effect,
  EffectOperation,
  Character,
  WorldDefinition,
  WorldSettings,
  WorldMultiplayerSettings,
  WorldMultiplayerRole,
  ImageLoraBinding,
  GameState,
  AudioTrack,
  AudioEffect,
  ContinuityConfig,
  ContinuityMusicConfig,
  SceneImage,
  BackgroundImage,
  BGMPlaylist,
  ConditionalBGM,
  BGMTriggerType,
  LorebookEntry,
  WorldEntry,
  EntryLink,
  EntryLinkKind,
  LiveCanonBasePatch,
  LiveCanonCreatedEntry,
  LiveCanonOverlay,
  LoreUiBinding,
  Worldbook,
  WorldbookActivation,
  ModuleStation,
  AiSees,
  AiPromptPiece,
  AiOutputField,
  AiOutputRoute,
  AiOnError,
  ModuleContextInput,
  WorkerTrigger,
  EntryFolder,
  InstalledBundle,
  CustomComponent,
  CustomUIComponent,
  StateChannel,
  RootComponent,
  UIBlueprint,
  UIBlueprintTheme,
  UIBlueprintLayout,
  UIBlueprintLayoutType,
  UIBlueprintComponent,
  UIBlueprintComponentType,
  UIBlueprintBinding,
  UIBindingTransform,
  UIBlueprintTrigger,
  UIBlueprintCondition,
  UIBlueprintInteraction,
  UIBlueprintInteractionAction,
  UIBlueprintInteractionEvent,
  UIBlueprintTriggerStatus,
  UIBlueprintTriggerTrace,
  UIBlueprintNodeTrace,
  UIPackageFormat,
  UIPackageUIType,
  UIPackageImplementation,
  UIPackageAuthoringMode,
  UIPackageMetadata,
  UIPackageSummary,
  UIPackageMessageRenderer,
  UIPackageDisplaySettings,
  UIPackage,
  UIPackageValidationResult,
  UIPackageCollectionDiff,
  UIPackageDiff,
  UIPackageExportSeed,
  UIPackageValidationOptions,
  UIPackageVariableRef,
  UIPackageWorldValidationContext,
  YuminaBundle,
  BundleSettingField,
  // Rules 2.0
  TriggerType,
  TriggerConfig,
  RuleAction,
  DirectivePosition,
  NotificationStyle,
  Directive,
  RuleRuntimeState,
  WorldGame,
} from "./types/index.js";

// Component types
export type {
  ComponentType,
  GameComponent,
  StatBarComponent,
  TextDisplayComponent,
  ImagePanelComponent,
  InventoryGridComponent,
  WebPanelComponent,
  StatBarConfig,
  TextDisplayConfig,
  ImagePanelConfig,
  InventoryGridConfig,
  WebPanelConfig,
  ComponentTypeMeta,
} from "./types/index.js";

export { COMPONENT_TYPE_META, COVER_BACKGROUND_URL } from "./types/index.js";

// Schemas
export {
  variableSchema,
  variableSetSchema,
  memoryNameSchema,
  conditionSchema,
  effectSchema,
  ruleSchema,
  characterSchema,
  gameComponentSchema,
  worldSettingsSchema,
  multiplayerSettingsSchema,
  worldDefinitionSchema,
  gameStateSchema,
  audioTrackSchema,
  audioEffectSchema,
  sceneImageSchema,
  backgroundImageSchema,
  bgmPlaylistSchema,
  conditionalBGMSchema,
  lorebookEntrySchema,
  worldEntrySchema,
  entryLinkSchema,
  entryFolderSchema,
  customComponentSchema,
  customUIComponentSchema,
  stateChannelSchema,
  rootComponentSchema,
  uiBlueprintSchema,
  uiPackageSchema,
  // Rules 2.0 schemas
  triggerConfigSchema,
  directivePositionSchema,
  ruleActionSchema,
  directiveSchema,
  ruleRuntimeStateSchema,
  // Event system schemas
  eventMatchConditionSchema,
  eventPatternSchema,
  reactionEffectSchema,
  reactionSchema,
  // 模块总控
  moduleStationSchema,
  moduleContextInputSchema,
  workerTriggerSchema,
  MODULE_TRANSCRIPT_MAX,
} from "./world/schema.js";

// State
export { GameStateManager } from "./state/game-state-manager.js";

// Rules
export { createEmptyRuleState } from "./rules/rule-state.js";

// Prompts
export { PromptBuilder } from "./prompts/prompt-builder.js";
export { assembleActorContext, ActorContextLimitError, ACTOR_CONTEXT_MAX_CHARS } from "./prompts/actor-context.js";
export type { ActorContextInput, ActorContextResult, ActorContextReceipt, ContextActor } from "./prompts/actor-context.js";
export {
  NARRATOR_SPEAKER,
  portraitCharacters,
  displayCharacterName,
  isPlaceholderCharacterName,
  speakerTagEnabled,
  speakerRoster,
  aiVoiceCharacters,
  parseLeadingSpeakerTag,
  isPartialLeadingSpeakerTag,
  buildSpeakerFormatBlock,
  hasLivePortrait,
  liveCharacters,
  stripFaceLines,
  LIVE_FACES,
  buildLiveFaceBlock,
} from "./prompts/speaker-tag.js";
export type { SpeakerTagParse } from "./prompts/speaker-tag.js";
export type { ChatMessage, UserPrompt, PromptCostBreakdown, PromptCostBlock } from "./prompts/prompt-builder.js";
export { expandMacros, primaryCharacterEntry } from "./prompts/macros.js";
export type { MacroContext } from "./prompts/macros.js";
export { estimateTokens, estimateTokensFromMetrics, isTokenizerReady, preloadTokenizer } from "./prompts/token-utils.js";

// Components
export { resolveUIBlueprint } from "./components/index.js";
export type {
  ResolvedComponent,
  ResolvedStatBar,
  ResolvedTextDisplay,
  ResolvedImagePanel,
  ResolvedInventoryGrid,
  ResolvedWebPanel,
  ResolvedError,
  ResolvedUIBlueprintResult,
} from "./components/index.js";

// Entries
export { deriveSectionDefaults, deriveSectionDefaultsForEntry, keywordAutoFilePatch } from "./entries/section-defaults.js";
export {
  OFFICIAL_PRESETS,
  OFFICIAL_PRESET_LANGUAGES,
  officialPresetsFor,
  isOfficialPresetContent,
  type OfficialPresetLanguage,
} from "./entries/official-presets.js";
export {
  MECHANIC_PACK_IDS,
  mechanicPack,
  mechanicPackSummaries,
} from "./bundles/mechanic-packs.js";
export type { MechanicPackId, MechanicPackSummary } from "./bundles/mechanic-packs.js";
export {
  USER_ROOT_PATH,
  COMPOSED_MARKER,
  BUNDLE_NS_RE,
  generateComposedIndex,
  readComposedLayout,
} from "./bundles/composed-index.js";
export type { ComposedLayout } from "./bundles/composed-index.js";
export {
  APP_PACK_IDS,
  appPack,
  appPackSummaries,
  appPackSource,
  appPackLanguage,
  appPackSample,
  appPackSets,
  appPackVariableId,
} from "./bundles/app-packs.js";
export type { AppPackId, AppPackSummary, AppPackLanguage, AppPackSet } from "./bundles/app-packs.js";
export type { OfficialPreset } from "./entries/official-presets.js";
// Per-model prompt binding: model → family classifier, shared by server + app.
export { MODEL_FAMILIES, familyOf, isModelFamily } from "./entries/model-families.js";
export type { ModelFamily } from "./entries/model-families.js";
// Source texts for the seeded 解除限制 presets (the per-model prompt packs the
// seed script bakes into the 提示词广场). No assembly/options layer any more.
export {
  UNRESTRICT_TEXT_VERSION,
  UNRESTRICT_TEXT_VERIFIED_AT,
  UNRESTRICT_TEXTS,
} from "./entries/unrestrict-preset-texts.js";
export type {
  UnrestrictVariantTexts,
  UnrestrictVariant,
  UnrestrictStrength,
  UnrestrictExplicitness,
} from "./entries/unrestrict-preset-texts.js";

// Lorebook
export { LorebookMatcher } from "./lorebook/lorebook-matcher.js";
export type { LorebookMatchResult, EntryLinkTrace } from "./lorebook/lorebook-matcher.js";
export {
  ENTRY_LINK_KINDS,
  ENTRY_LINKS_MAX,
  entryLinksOf,
  hasEntryLinks,
  isLinkGatedEntry,
  resolveEntryLinks,
  orderEntriesByLinks,
  setEntryLink,
  removeEntryLink,
  reverseEntryLink,
  removeLinksTo,
  linkedEntriesOf,
  remapLinkTargets,
  parseEntryLinks,
} from "./lorebook/entry-links.js";
export type { LinkedEntry } from "./lorebook/entry-links.js";
export {
  classifyEntryTriggerCategory,
  getActiveLoreSlots,
  getEntryBoundSlotId,
  getUiBoundEntryIds,
  isLoreSlotActive,
  isStandbyOn,
  sendsEveryTurn,
  isUiBoundEntry,
  isVariableBoundEntry,
  isAlwaysSendEntry,
} from "./lorebook/entry-triggers.js";
export type { EntryTriggerCategory } from "./lorebook/entry-triggers.js";
export { checkConditions, evaluateCondition } from "./state/condition-evaluator.js";
export type { AiDropReason } from "./state/variable-activation.js";
export { preserveSetupScopedVariables } from "./state/setup-scope.js";
export { expandVariableRefs, setOfVariable, variablesOfSet } from "./state/variable-sets.js";
export { memoriesOf, CONVERSATION_MEMORY, MEMORY_DEFAULT_NAMES, threadMemoryId, notesMemoryId } from "./room/memories.js";
export type { CardMemory, CardMemoryKind } from "./room/memories.js";
export {
  PLAYERS_KEY,
  findSeat,
  hasPlayerSeats,
  perPlayerVariables,
  playerLabel,
  playerLines,
  SEAT_RULES_KEY,
  readPlayerSheets,
  reconcilePlayerSheets,
  routeGuestWrite,
  splitPlayerTarget,
  viewForPlayer,
  withSeatNames,
  type PlayerSeat,
  type PlayerSheets,
} from "./state/player-sheets.js";
export {
  isVariableActive,
  isAiReadable,
  isAiWritable,
  resolveActiveVariableIds,
  filterAiEffects,
  writesOf,
  mayChange,
  resolveEffectVariable,
  aiDropReason,
  isContinuityEnabled,
  isContinuityEligible,
  isContinuityOwned,
  isSceneImageJudgeOn,
  CONTINUITY_MAX_OPTIONS,
  suggestedContinuityDelta,
  withPreciseTrackingDefault,
} from "./state/variable-activation.js";
export {
  buildContinuityPlan,
  applyContinuityPlan,
  CONTINUITY_THRESHOLDS,
  CONTINUITY_KEEP,
  CONTINUITY_EMPTY,
  CONTINUITY_NONE,
  CONTINUITY_PLAYLIST,
} from "./continuity/index.js";
export type {
  ContinuityPlan,
  ContinuityInput,
  ContinuityMemory,
  ContinuityResult,
  ContinuityDecision,
  JevQuestion,
  JevAnswer,
} from "./continuity/index.js";
export { keywordMatches } from "./lorebook/keyword-matcher.js";
export { setPatternRunner, authorPatternTest, authorPatternProbe } from "./parser/pattern-runner.js";
export type { PatternRunner } from "./parser/pattern-runner.js";
export { stripClosingFence, stripClosingFenceLoose, fencedBody, stripStandaloneWrapperTags } from "./parser/fence-strip.js";
export {
  LIVE_CANON_ENTRY_PREFIX,
  resolveLiveCanonOverlay,
} from "./lorebook/live-canon.js";
export {
  extractLoreSlotsFromFiles,
} from "./lorebook/lore-slot-scan.js";
export type { LoreSlotDescriptor } from "./lorebook/lore-slot-scan.js";
export {
  resolveLoreSlotContent,
  filterEntriesByActiveLoreSlots,
} from "./lorebook/lore-slot.js";
export type { ResolvedLoreSlot } from "./lorebook/lore-slot.js";
export {
  computeActiveWorldbookIds,
  isMemberActive,
  filterEntriesByActiveWorldbooks,
  UNPLACED_WORLDBOOK_ID,
} from "./lorebook/worldbook.js";
export { loreFor, chosenLore, OWN_LORE_CHARS, CARD_LORE_CHARS, PLACE_LORE_CHARS, WORKER_LORE_CHARS, CHOSEN_LORE_CHARS, CARD_LOREBOOK } from "./lorebook/lore-for.js";
export type { LoreAsker, LoreEntries, LoreText } from "./lorebook/lore-for.js";
export {
  matchWorldbookSwitches,
  applyWorldbookSwitches,
  type WorldbookSwitchResult,
} from "./lorebook/worldbook-switch.js";
export {
  resolveStation,
  isArchivingModule,
  isRunTrackedModule,
  memoryPoolMembers,
  ownMemoryPool,
  activeNarrator,
  replyRoom,
  followingVoices,
  workerModules,
  resolveInputs,
  ANY_MODULE,
  CARD_AI,
  isAnyModule,
  WILDCARD_INPUT_KINDS,
  type ResolvedStation,
  type ReplyRoom,
} from "./lorebook/station.js";
export {
  diagnoseStation,
  diagnoseAllStations,
  type StationDiagnostic,
} from "./lorebook/station-diagnostics.js";

// Parser
export { ResponseParser } from "./parser/response-parser.js";
export { cleanDisplayText } from "./parser/display-text.js";
export type { DisplayTextOptions } from "./parser/display-text.js";
export { stripBookkeepingLines, classifyBracketSpan, findBracketLines } from "./parser/directive-lines.js";
export type { BracketLineContext } from "./parser/directive-lines.js";
export { applyReplyRules, readPairs, replyRouteOps, replyRuleMatcher } from "./parser/reply-rules.js";
export type { ReplyRule, ReplyRuleRoute, ReplyRulesResult } from "./parser/reply-rules.js";
export type { ParseResult, ParseOptions, UnappliedDirective } from "./parser/response-parser.js";
export { StructuredResponseParser } from "./parser/structured-response-parser.js";
export { IncrementalSegmentExtractor } from "./parser/incremental-segment-extractor.js";
export type { ExtractedSegment, ExtractionResult } from "./parser/incremental-segment-extractor.js";
export { parseImageEmbeds, renderImageEmbedHtml, isImageEmbedSource } from "./parser/image-embed-parser.js";
export {
  getAiSceneImages,
  resolveSceneImageDirectives,
  hasImageVariable,
  sceneImageEmbed,
  buildSceneImagePromptBlock,
  hasSceneImageHandle,
  reclaimCopiedSceneImages,
} from "./parser/scene-image-directives.js";
export type { ResolvedSceneImages } from "./parser/scene-image-directives.js";
export {
  resolveBackgroundDirectives,
  buildBackgroundPromptBlock,
} from "./parser/background-directives.js";
export type { ResolvedBackgroundDirectives } from "./parser/background-directives.js";
export { ThinkingTagFilter } from "./parser/thinking-tag-filter.js";
export type { ImageEmbed, ImageEmbedPlacement, ImageEmbedSize, ParsedImageEmbeds } from "./parser/image-embed-parser.js";

// Migration
export {
  migrateWorldDefinition,
  migrateV18ToV19,
  migrateV19ToV20,
  migrateV20ToV21,
  makeDefaultRootComponent,
  customUIToRootFiles,
  DEFAULT_CHAT_ROOT,
} from "./migration/migrate-v1-to-v2.js";

// Validation
export { validateWorld } from "./validation/world-validator.js";
export type { WorldWarning } from "./validation/world-validator.js";

// World schema diff
export { diffWorldSchemas } from "./diff/world-diff.js";
export type { WorldDiff, WorldChange, WorldChangeKind, WorldFieldChange } from "./diff/world-diff.js";

// Entry → folder referential-integrity heal (prevents orphaned/hidden entries)
export { normalizeFolders } from "./world/normalize-folders.js";
export type { NormalizeFoldersResult } from "./world/normalize-folders.js";

// 3-way world merge (conflict resolution for the editor↔agent save race)
export {
  activeBackgroundId,
  aiSelectableBackgrounds,
  backgroundById,
  nextBackgroundId,
  resolveBackground,
  BACKGROUND_VARIABLE,
  BACKGROUND_METADATA_KEY,
  DEFAULT_BLUR as DEFAULT_BACKGROUND_BLUR,
  DEFAULT_DIM as DEFAULT_BACKGROUND_DIM,
  DEFAULT_OPACITY as DEFAULT_BACKGROUND_OPACITY,
} from "./world/background.js";
export type { ResolvedBackground } from "./world/background.js";
export { mergeWorldDefinition, mergeWorldValue, deepEqual } from "./world/merge.js";
export { diffWorld, applyWorldChanges, applyWorldChangesChecked, annotateChangeBase, rebaseWorld, rebaseWorldDetailed, isWorldChangeList, WORLD_ROW_COLLECTIONS, type WorldEdit, type PathStep, type MissingChange, type ChangeConflict, type CheckedChanges } from "./world/changes.js";
export { textHunks, applyHunks, mergeText, stableHash, type TextHunk } from "./world/text-merge.js";
export { textFieldKey, parseTextFieldKey, readTextField, writeTextField, type TextFieldRef } from "./world/text-fields.js";
export { revertTurn } from "./world/revert-turn.js";
export type { TurnRevertResult } from "./world/revert-turn.js";
export type { WorldMergeResult, WorldMergeConflict } from "./world/merge.js";

// Material-change detection (edit re-review gate for published worlds)
export { detectMaterialChange } from "./diff/material-change.js";
export type { MaterialChangeReason, MaterialSnapshot, MaterialChangeResult } from "./diff/material-change.js";

// UI package tools
export {
  validateUIPackage,
  diffUIPackageAgainstWorld,
  exportUIPackageFromWorld,
} from "./ui-package/tools.js";

// Import (ST card importer removed — only native Yumina JSON import supported)

// ── Event System (extensible engine core) ──

// Event types
export type {
  GameEvent,
  EventPattern,
  EventMatchOperator,
  EventMatchCondition,
  Reaction,
  ReactionEffect,
  RandomSpec,
  EventHandler,
} from "./events/types.js";

// Event bus
export { EventBus } from "./events/event-bus.js";

// Event matching
export { matchesEventPattern } from "./events/event-matcher.js";

// ── Reaction System (evolution of Rules) ──

export { ReactionEvaluator, sampleRandomSpec } from "./reactions/reaction-evaluator.js";
export type { ReactionEvalResult } from "./reactions/reaction-evaluator.js";
export { runReactionChain } from "./reactions/reaction-runner.js";
export type { ReactionRunResult, ReactionPlayers, ReactionRunOptions } from "./reactions/reaction-runner.js";

// Rule → Reaction compiler (backward compat migration)
export {
  compileRuleToReaction,
  compileRulesToReactions,
  compileTriggerToPattern,
  compileActionsToEffects,
  buildTurnCompleteEvent,
  buildMessageUserEvent,
  buildMessageAIEvent,
  buildSessionStartEvent,
  buildActionFiredEvent,
  buildStateChangedEvent,
  buildStateCrossedEvent,
} from "./reactions/compile-rule.js";

// Reaction id remapping (bundle import into a world with different ids)
export { remapReactionReferences } from "./reactions/remap.js";
export type { ReactionIdRemap } from "./reactions/remap.js";

// ── System Registry (plugin infrastructure) ──

export type {
  SystemDefinition,
  EventDefinition,
  EventFieldDefinition,
  StatePathDefinition,
} from "./systems/types.js";

export { SystemRegistry, BUILT_IN_SYSTEMS } from "./systems/registry.js";

// ── Card graph (canvas projection of the world definition) ──
export { toGraph, applyGraphEdit, seedKeyOf, WORLD_LOGIC_KEYS, packMembership, entryLinkEdgeId, parseEntryLinkEdgeId } from "./graph/compiler.js";
export { CONCEPT_KINDS, normalizeConceptData, editableConceptData, isConceptKind, describeConcept } from "./graph/concepts.js";
export type { ConceptKind, ConceptBoard, ConceptBoardData, ConceptSpark, ConceptDirection, ConceptLoopStep, ConceptValue, ConceptPerson, ConceptLink, ConceptScreenRegion, ConceptPicture, ScreenRegionKind } from "./graph/concepts.js";
export type { ToGraphOptions } from "./graph/compiler.js";
export { extractVariableReadsFromFiles } from "./graph/variable-read-scan.js";
export { uiDocVariableRefs, pageVariableRefs, pageBehaviorRefs, remapUiVariable, remapPageVariable, remapDocVariable } from "./ui-doc/variable-refs.js";
export { contentChangedNodeIds, diffGraphs } from "./graph/graph-diff.js";
export type { GraphDiff, GraphDiffContent } from "./graph/graph-diff.js";
export type { VariableReadScan } from "./graph/variable-read-scan.js";
export { extractAiCallsFromFiles, liveVoiceCalls } from "./graph/ai-call-scan.js";
export {
  AUTHOR_SAMPLING_LIMITS, STATION_DEFAULT_TEMPERATURE, STATION_TEMPERATURE_LIMITS, STATION_MAX_TOKENS_LIMITS,
  clampAuthorSampling, clampToRange, resolveStorySampling,
} from "./ai/sampling-policy.js";
export type { SamplingKey, SamplingParams } from "./ai/sampling-policy.js";
export type { FrontendAiCall, FrontendAiCallKind, LiveVoiceCall } from "./graph/ai-call-scan.js";
export { frontendManifest, frontendFileFacts, interfaceSendsChat, firstMatchIn } from "./graph/frontend-manifest.js";
export type { FrontendManifest, FrontendFileFacts, FrontendApiFamily } from "./graph/frontend-manifest.js";
export { summarizeCustomization } from "./world/customization-summary.js";
export type { CustomizationSummary } from "./world/customization-summary.js";
export { canConnect } from "./graph/legality.js";
export {
  BLOCK_ROW_LIMIT,
  ENTRY_TRIGGER_ORDER,
  blockHostMap,
  blockHostsMap,
  blockId,
  blockIdForNode,
  buildBoard,
  buildFrames,
  frameIdForNode,
  entryTrigger,
  isBlockId,
  isLoreSection,
  isPackOwner,
  LORE_SECTION_ORDER,
  loreSectionOfBlockId,
  PACK_OWNER_PREFIX,
  packInstallIdOf,
  packOf,
  packOwnerId,
  parseRowHandle,
  portHandleId,
  rowHandleId,
  wiredNodeIds,
} from "./graph/board.js";
export type {
  Block, BlockHost, BlockKind, BlockSlot, BoardRow, BuildBoardOptions, EntryTrigger, Frame, LoreGrouping, LoreSection,
} from "./graph/board.js";

export { NODE_TYPES, paletteNodeTypes } from "./graph/registry.js";
export type { NodeTypeDef } from "./graph/registry.js";
export type {
  PortType, NodeKind, GraphPort, GraphNode, GraphEdge, CardGraph, GraphPatch, GraphLayout, NoteAuthor,
} from "./graph/types.js";

// System effect processing (@ variable → side effect bridge)
export { processSystemEffects, applySystemEffects } from "./systems/effect-processor.js";
export type { SystemEffectResult } from "./systems/effect-processor.js";

// ── Spatial System (plugin) ──

export type { Scene, Zone, SceneEntity, SceneExit, SpatialState } from "./spatial/types.js";
export { SpatialRuntime } from "./spatial/runtime.js";
export { SPATIAL_SYSTEM } from "./spatial/system.js";
export { sceneSchema, zoneSchema, sceneEntitySchema, sceneExitSchema } from "./spatial/schemas.js";

// ── Timer System (plugin) ──

export type { Timer, TimerState } from "./timer/types.js";
export { TimerRuntime } from "./timer/runtime.js";
export { TIMER_SYSTEM } from "./timer/system.js";

// Combat
export { resolveCombatTurn } from "./combat/resolve-turn.js";
export type {
  PlayerStats,
  EnemyStats,
  CombatAction,
  CombatLogEntry,
  TurnResult,
} from "./combat/resolve-turn.js";

// ── Interface document (uiDoc) ──
//
// The no-code tier: a card's interface as a document, compiled to the TSX the
// sandbox already runs. See ui-doc/types.ts for why it exists.

export {
  UI_DOC_VERSION,
  UI_CANVAS_W,
  UI_DESKTOP_H,
  UI_DESKTOP_W,
  UI_CHAT_STARTED,
  buttonActionsOf,
} from "./ui-doc/types.js";
export type {
  UiDoc,
  UiPage,
  UiElement,
  UiElementType,
  UiElementBase,
  UiElementBody,
  UiAction,
  UiText,
  UiNumber,
  UiImageSrc,
  UiBackground,
  UiFit,
  UiAnimation,
  UiTextStyle,
  UiBoxStyle,
  UiMeterStyle,
  UiButtonStyle,
  UiFill,
  UiGradientStop,
  UiShadow,
  UiRadius,
  UiTheme,
  UiFontFace,
  UiKnob,
  UiKnobGroup,
  UiChoiceOption,
  UiChoiceStyle,
  UiFieldKind,
  UiFieldStyle,
  UiPopupStyle,
  UiListCard,
  UiListSource,
  UiEditorSample,
  UiMessageStyle,
  UiChatDesign,
  UiMessageRoleStyle,
  UiMessageRule,
  UiMessageRuleOptions,
  UiMessageMatch,
  UiMessageShow,
} from "./ui-doc/types.js";
export { configurePlaySettings } from "./ui-doc/play-settings.js";
export { compileUiDoc, uiDocEditCss, uiDocInk, UI_THEME_TOKENS, uiDocDrawsChat } from "./ui-doc/compile.js";
export type { InkPlan, ElementInk } from "./ui-doc/ink.js";
export {
  layoutMessage,
  stripChoiceText,
  activeRules as activeMessageRules,
  boxCss as messageBoxCss,
  textCss as messageTextCss,
  speakerColor,
  hasMessageDesign,
  isMessageDesign,
  stockChatDesign,
  adoptStockChatDesign,
  docMessageRules,
  defaultAiHint,
  ruleExample,
  messageRulesPrompt,
  syncMessageRulesEntry,
  sampleConversation,
  MESSAGE_RULE_PRESETS,
  MESSAGE_STYLE_PRESETS,
  UI_RULES_ENTRY_ID,
  UI_RULES_ENTRY_TAG,
} from "./ui-doc/message-rules.js";
export type { MessageLayout, MsgBlock, MsgInline, CssObject } from "./ui-doc/message-rules.js";
export type { CompiledUi } from "./ui-doc/compile.js";
export { uiDocSchema, uiKnobGroupsSchema, validateUiDoc } from "./ui-doc/schema.js";
export { UI_THEMES, UI_THEME_FONTS, buildUiTheme, getUiThemePreset, resolveUiThemeChoice } from "./ui-doc/themes.js";
export type { UiThemeChoice, UiThemeFont, UiThemePreset, UiThemeRadius } from "./ui-doc/themes.js";
export { readableThemeTokens, contrastRatio, parseCssColor, readableOn, resolveCssColor, MIN_TEXT_CONTRAST } from "./ui-doc/contrast.js";
export { UI_TEMPLATES, getUiTemplate, detectUiTemplate, fillTemplateMacros } from "./ui-doc/templates.js";
export {
  METER_ROW_H, METER_TRACK_FILLS, ungroupElements, addMeterRow, addStackedRow, boundVariableOf, boxOn, canReflow, duplicateGroup,
  fillColorOf, findElementPage, groupOf, meterFillsFor, rebindVariable, reflow,
  removeGroup, updateElements, withFillColor,
  addElement, addPage, duplicatePage, newElement, removePage, renamePage, elementActions, mapElementActions, syncGreetingActions,
  freeSpotOn, coveredOn, isOnCanvas, presenceOf, setEntryPage, movePage, withAutoVariable, withoutAutoVariables, nameFromQuestion,
  fitTextBox, fitTextOnPage, fitTextsOnPage, followResized, pushBelowGrown, textHeightNeeded, textWidthNeeded, textStyleAffectsHeight,
  THEME_TEXT,
} from "./ui-doc/edit.js";
export type { NewElementInput, NewMeterRow, UiAddableType, UiCanvas, UiEditTarget } from "./ui-doc/edit.js";
export {
  alignElements, alignUnits, copyElements, distributeElements, distributeUnits, marqueeHits, moveUnits,
  nudgeElements, paintOrder, pasteElements, pasteOffset, reorderElements, snapMove, snapResize, unitsOf,
} from "./ui-doc/arrange.js";
export type { UiAlignMode, UiArrangeUnit, UiBox, UiDelta, UiGuide, UiResizeEdges, UiZOrderOp } from "./ui-doc/arrange.js";
export { UI_WEB_FONTS, fitFontWeight, fontWeightsOf, primaryFamily, webFontOf, webFontsHref } from "./ui-doc/fonts.js";
export type { UiWebFont } from "./ui-doc/fonts.js";
export type { UiTemplateInput, UiTemplateNeed, UiTemplatePreset, UiTemplateStrings, UiTemplateVariableIds } from "./ui-doc/templates.js";
export { UI_LOOKS, applyUiLook, currentUiLook, getUiLook, uiLookPartOf, uiLooksFor } from "./ui-doc/looks.js";
export type { UiLook, UiLookPart, UiLookSwatch } from "./ui-doc/looks.js";
export { UI_STARTERS, getUiStarter } from "./ui-doc/starters.js";
export { UI_PAGE_TEMPLATES, getUiPageTemplate, insertPageTemplate, openingChain, refreshConfirmSummary, carryOpeningChain } from "./ui-doc/page-templates.js";
export type { UiPageTemplate, UiPageTemplateId, UiPageTemplateInput, UiPageTemplateGreeting, UiPageTemplateVariable } from "./ui-doc/page-templates.js";
export type { UiStarter, UiStarterInput } from "./ui-doc/starters.js";
export { parseGuardedResponse, validateAiBatch } from "./parser/guarded-response.js";
export type { GuardedParseResult, StateDiagnostic } from "./parser/guarded-response.js";
export { StateReceiptFilter, stripStateReceipts } from "./parser/state-receipt.js";
export { resolveHistoryLimit, applyHistoryLimit, resolveRequestedMaxContext, HISTORY_LIMIT_MAX } from "./lorebook/history-window";
export * from "./social/simulator.js";

// Runtime — the engine as a library for hosts that are not yumina.io
// (desktop app, game mods): open a session, run a turn around your own LLM call.
export { startSession, applyVariables, buildTurnPrompt, finishTurn, runTurn } from "./runtime/index.js";
export type {
  StartSessionInput,
  StartedSession,
  RuntimeMessage,
  TurnPromptInput,
  TurnPrompt,
  FinishTurnInput,
  RuntimeTurnResult,
  RunTurnInput,
} from "./runtime/index.js";

// Characters in games: the game's manifest, the action checks, and one whole turn with no server.
export {
  RESERVED_VARIABLE_IDS, gameManifestSchema, reasonLanguage, REASONS, failedCondition, turnActions, availableActions,
  overlayManifest, gameInputValues, outputDefaults, readAction, readTurnOutputs,
} from "./game/manifest.js";
export type {
  GameManifest, ManifestAction, ManifestOutput, ManifestCondition, ActionResult, RejectCode, ProposedAction,
  ReasonLanguage, AllowEntry, UnavailableAction, TurnActions, ActionUsage, TurnOutputs,
} from "./game/manifest.js";
export {
  GAME_CARD_MAX_BYTES, GAME_MEMORY_TURNS_PER_CHARACTER, GAME_STATE_MAX_BYTES, GameTurnError, droppedTurns,
  defaultManifest, parseGameManifest, gameCard, historyMessages, refusedNote, resultsNote, actionUsage, replyLanguageEntry,
  prepareGameTurn, finishGameTurn, runGameTurn, characterMemory, applyGameRecap, recapEntry,
} from "./game/turn.js";
export {
  GAME_RECAP_FILL, GAME_RECAP_FOLD_SHARE, GAME_RECAP_KEEP_NEWEST, GAME_RECAP_MAX_UNCOVERED, GAME_RECAP_MAX_TURNS_PER_CALL,
  gameRecapDue, buildGameRecapPrompt, readGameRecap, recapApplies, uncoveredTurns, recapPromptText,
} from "./game/recap.js";
export type { GameRecap, GameRecapDue, RecapTurn, RecapPressure } from "./game/recap.js";
// The evidence rules every memory writer follows (chat summaries on the server, a game character's recap here).
export { NARRATIVE_EVIDENCE_RULES, stripNarrativeReasoning } from "./memory/narrative-evidence.js";
export type {
  GameTurnErrorCode, GameTurnRecord, GameSaveMemory, GameTurnInput, PreparedGameTurn, GameTurn,
} from "./game/turn.js";

// A room and its voices: several AIs answering one player, the live scene and the story events it offers.
export { render, normalizeLiveScene, liveSceneMessage, takeStoryEvents } from "./room/live-scene.js";
export type { LiveScene, LiveSceneEvent } from "./room/live-scene.js";
export { stripStageNotes, voiceTag, nextVoice, readVoiceAnswer, buildGroupReplyPrompt, stripOwnName } from "./room/voices.js";

// A whole world as the brain of a game: every AI in the room answers, and the game gets a list of events.
export {
  WORLD_CARD_MAX_BYTES, WORLD_VOICE_HISTORY_LINES, WORLD_SESSION_MAX_LINES, WORLD_VOICE_MAX_TOKENS,
  openWorld, startWorldTurn, continueWorldTurn, runWorldTurn,
} from "./game/world-turn.js";
export type { WorldLine, WorldSession, WorldEvent, WorldCall, WorldTurnInput, WorldTurnStep } from "./game/world-turn.js";

// An AI a card calls by name: find it, write its prompt, check its answer, route its fields.
export { findCalledAi, buildAiCallPrompt, extractJson, validateFields, routeFields, randomFields } from "./room/ai-call.js";
export type { AiCallAnswer } from "./room/ai-call.js";

// Every AI in a work as one kind of thing: a function the card declares and code calls by name.
export { STORY_AI, worldAis, startAiCall, continueAiCall, runAiCall } from "./game/ai-function.js";
export { MEDIA_PRODUCTS, mediaProductOf, makeEventFor } from "./game/media-ai.js";
export type { MediaProduct, MakeEvent, MadeEvent } from "./game/media-ai.js";
export type { AiWhen, AiReturn, AiFunction, AiCallInput, AiModelCall, AiCallStep } from "./game/ai-function.js";

// The standard memory (Story Summary, Session Memory, layered summaries): the database-free core.
// Hosts add storage, model calls and billing around it.
export {
  STORY_COMPACTION_TRIGGER_TOKENS,
  STORY_COMPACTION_MIN_TRIGGER_TOKENS,
  STORY_COMPACTION_MAX_TRIGGER_TOKENS,
  STORY_COMPACTION_RECENT_TAIL_TOKENS,
  STORY_COMPACTION_MIN_RECENT_TAIL_TOKENS,
  STORY_COMPACTION_MAX_RECENT_TAIL_TOKENS,
  STORY_COMPACTION_DEFAULT_CONTEXT_TOKENS,
  STORY_COMPACTION_OVERFLOW_MIN_CHUNK_TOKENS,
  STORY_COMPACTION_MIN_CHUNK_TOKENS,
  STORY_COMPACTION_TARGET_CHUNK_TOKENS,
  STORY_SUMMARY_MAX_CHARS,
  STORY_COMPACTION_SOFT_CALL_BUDGET,
  STORY_COMPACTION_MAX_MESSAGES_PER_RUN,
  STORY_COMPACTION_MAX_EPISODE_CHUNKS_PER_RUN,
  STORY_COMPACTION_MAX_PROVIDER_ATTEMPTS_PER_RUN,
  STORY_COMPACTION_BUDGET_ERROR,
  STORY_COMPACTION_HARD_BUDGET_ERROR,
  LEGACY_STORY_COMPACTION_BUDGET_ERROR,
  STORY_COMPACTION_ATTEMPT_BUDGET_ERROR,
  isStoryCompactionSoftBudgetError,
  createStoryCompactionAttemptBudget,
  resolveStoryCompactionBudgetDecision,
  resolveStoryCompactionBudgetWindowStart,
  estimateTextTokens,
  normalizeSessionSummaryMode,
  normalizeSessionSummaryTriggerTokens,
  normalizeSessionSummaryRecentTailTokens,
  resolveThresholdTriggerTokens,
  getStoryCompactionTargets,
  estimateMessageTokens,
  estimateMessagesTokens,
  normalizeStorySummaryText,
  StorySummaryTooLongError,
  storySummaryEmptyOutputMessage,
  finalizeStorySummaryOutput,
  summarizeStoryEpisodeTranscripts,
  hasStorySummary,
  formatStorySummaryForPrompt,
  formatMessagesForStoryCompaction,
  selectCompactionWindow,
  selectForcedManualCompactionWindow,
  splitMessagesIntoCompactionChunks,
  selectStoryCompactionRunSlice,
  getStoryCompactionProgress,
} from "./memory/session-compaction-core.js";
export type {
  StoryMessageSizing,
  StoryMessageRow,
  CompactionWindow,
  StoryCompactionProgress,
  StoryCompactionBudgetDecision,
  StoryCompactionAttemptBudget,
} from "./memory/session-compaction-core.js";
export {
  SUMMARYCEPTION_SNIPPETS_PER_LAYER,
  SUMMARYCEPTION_SNIPPETS_PER_PROMOTION,
  SUMMARYCEPTION_MAX_LAYERS,
  STALE_SNIPPET_PREFIX,
  LEGACY_SNIPPET_PREFIX,
  isStaleSnippet,
  staleSnippetMessageIds,
  markSnippetStale,
  pickLayerToShrink,
  isMergeableSnippet,
  normalizeSessionSummaryImplementation,
  assembleSummaryceptionText,
  formatSummaryceptionForPrompt,
  assembleRecapContext,
  endAtLastSentence,
} from "./memory/summaryception-core.js";
export type {
  SummaryceptionSnippetLike,
} from "./memory/summaryception-core.js";
export {
  MAX_MEMORY_CHARS,
  MEMORY_TARGET_CHARS,
  MEMORY_WRITE_TARGET_CHARS,
  MEMORY_RECOVERY_TARGET_CHARS,
  MEMORY_RECOVERY_TARGET_TOKENS,
  MAX_MEMORY_OUTPUT_TOKENS,
  MAX_PINNED_MEMORY_CHARS,
  emptySessionMemory,
  hasUncertainMemoryCoverage,
  isTruncatedMemoryOutput,
  classifyMemoryOutput,
  MEMORY_UPDATE_MIN_TURNS,
  MEMORY_UPDATE_MIN_CHARS,
  MEMORY_BATCH_MAX_CHARS,
  selectPendingMemoryBatch,
  memoryBatchTurnLimit,
  shouldUpdateSessionMemory,
  generateCompleteMemory,
  memoryBudgetInstruction,
  TruncatedSessionMemoryError,
  normalizePinnedMemory,
  clampMemoryText,
  normalizeSessionMemory,
  hasSessionMemory,
  isDegenerateSessionMemoryText,
  DegenerateSessionMemoryError,
  generateHealthySessionMemory,
  sanitizeSessionMemoryForGeneration,
  selectLaggedIncrementalTurn,
  selectLaggedRebuildWindow,
  formatPinnedNotesForPrompt,
  formatSessionMemoryForPrompt,
} from "./memory/session-memory-core.js";
export type {
  MemoryTranscriptRow,
  LaggedIncrementalTurn,
  LaggedRebuildWindow,
} from "./memory/session-memory-core.js";
export {
  getMemorySystemSettings,
  shouldUseRawHistoryMessage,
} from "./memory/memory-systems-core.js";
export type {
  SessionMemorySystemRow,
  MemorySystemSettings,
  MessageCompactionFlags,
} from "./memory/memory-systems-core.js";
export {
  withStoryMergeBudget,
  STORY_MERGE_TARGET_TOKENS,
  STORY_MERGE_RECOVERY_TARGET_TOKENS,
  recoverStoryMerge,
  buildEpisodeSummaryPrompt,
} from "./memory/story-summary-prompts.js";
export {
  memoryPromptWithBudget,
} from "./memory/session-memory-prompts.js";
export {
  buildSummaryLanguageInstruction,
  detectSummaryLanguageFromText,
  resolveSummaryOutputLanguage,
  correctSummaryLanguageOnce,
} from "./memory/summary-language.js";
export type { MemoryPromptMessage } from "./memory/story-summary-prompts.js";
export { StorySummaryTruncatedError } from "./memory/story-summary-errors.js";
export {
  SESSION_SUMMARY_LANGUAGES,
  SESSION_SUMMARY_LANGUAGE_PROMPT_NAMES,
  normalizeSessionSummaryLanguage,
} from "./memory/types.js";
export type {
  SessionSummaryMode,
  SessionSummaryImplementation,
  SessionMemory,
  SessionSummaryLanguage,
} from "./memory/types.js";
// An AI as a first-class item of the card: the shape, and the way there and back.
export { WORLD_AIS_VERSION, storyAi, defaultAiRole, readAis, stationsToAis, aisToStations, migrateV21ToV22, aiRoundTripDiff } from "./world/ais.js";
export { AI_ROLES, AI_PRODUCTS } from "./types/index.js";
export type { WorldAi, WorldAiWhen, WorldAiKnows, WorldAiSource } from "./types/index.js";
export { worldAiSchema, worldAiWhenSchema, worldAiSourceSchema, aiOutputFieldSchema, aiPromptPieceSchema } from "./world/schema.js";

// Run scopes: a module's activation span as one run, folded into a summary once it closes; the
// wires one module reads another through; what a behind-the-scenes AI wrote. Database-free.
export {
  DEFAULT_SUBSCRIPTION_LIMIT,
  advanceRunMemories,
  applyRunTransitions,
  attachRunSummary,
  buildContextInputBlocks,
  buildInputBlocksFor,
  closeInactiveRunMemories,
  detectRunTransitions,
  ensureActiveRunMemories,
  foldClosedRuns,
  formatRunMemoryBlock,
  invalidateRunMemoryText,
  promptHistory,
  rebuildRunMemories,
  restoreRunMemories,
  scopeRowsToOwnRuns,
  scopeRowsToRuns,
} from "./room/run-scopes.js";
export type {
  ContextInputSources,
  FoldResult,
  FoldableRow,
  RunMemories,
  RunRecord,
  RunTransitions,
  WorkerOutput,
} from "./room/run-scopes.js";

// Behind-the-scenes AIs: which ones a turn wakes, why, and what each is asked.
export { MAX_WORKER_TOKENS, dueWorkers, workerCauseText, buildWorkerPrompt, workerPersona, workerLore } from "./room/workers.js";
export type { WorkerCause } from "./room/workers.js";
// The Story Summary run: episodes, then the merge. A host supplies the model calls and its cache.
export {
  STORY_EPISODE_MAX_OUTPUT_TOKENS,
  STORY_MERGE_MAX_OUTPUT_TOKENS,
  STORY_EPISODE_CONCURRENCY,
  STORY_SUMMARY_STATE_MAX_CHARS,
  buildStoryMergePrompt,
  planStoryEpisodes,
  recoverSummaryEpisode,
  extractEpisodeEndingOneLine,
  runStorySummary,
} from "./memory/story-summary-run.js";
export type {
  StorySummaryInput,
  StoryEpisodeCheckpoint,
  StoryEpisodeCall,
  StoryMergeCall,
  StorySummaryRunResult,
} from "./memory/story-summary-run.js";


// Quiet AIs: who can speak up when nothing has happened, who is due, and what each is asked.
export {
  MAX_QUIET_TOKENS, QUIET_EVENT_REPEAT_MS, QUIET_HISTORY_TAIL, QUIET_SILENT,
  quietSpeakers, calledSpeaker, worldHasQuietStations, dueQuietSpeaker, buildQuietPrompt,
} from "./room/quiet.js";
export type { QuietSpeaker } from "./room/quiet.js";

// A quiet turn: nothing happened, and the world gets a chance to speak (a game's own idle clock calls it).
export { startQuietTurn, continueQuietTurn, runQuietTurn } from "./game/quiet-turn.js";
export type { QuietTurnInput, QuietTurnStep } from "./game/quiet-turn.js";

// The run summary: what a finished scenario's memory is asked of the model.
export { MAX_RUN_SUMMARY_TOKENS, buildRunSummaryPrompt, runSummaryTranscript } from "./room/run-summary.js";
