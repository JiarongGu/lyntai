// A model reads what was said, and proposes what follows from several entries together. `dreaming` keeps that in the memory itself,
// and `dreamJournal` beside originals of any store. Both read, ask and check alike.

export { dreaming, dreamOf } from './memory.ts'
export type { Accepted, Dream, Dreaming, DreamingOptions, DreamMark, DreamSettings, Dropped, Finding } from './memory.ts'
export { dreamJournal } from './journal.ts'
export type { DreamJournal, DreamJournalOptions, DreamMessage, DreamSourcePolicy } from './journal.ts'
export { dreamPresets, dreamRecipes, displayText, keyOf, outputsOf, tiersOf } from './records.ts'
export type { DreamCall, DreamChange, DreamCheck, DreamEvidence, DreamFeedback, DreamGeneration, DreamOptions, DreamPreset, DreamRebuild, DreamRecipe, DreamSource, DreamUsage } from './records.ts'
export type { DreamPlan, DreamSnapshot, DreamEntry, DreamIntuition, IntuitionScore } from './snapshot.ts'
export type { DreamGraph, DreamArrangement, DreamAssociation, DreamPage, DreamReading, DreamStep } from './graph.ts'
export type { DreamScope } from './state.ts'
export type { DreamWording } from './words.ts'
