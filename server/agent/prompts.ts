// First lines of the two prompts Sullam writes for its own housekeeping calls. They live here, apart
// from the loop, so the offline demo model can recognise each call and answer it without a real model.

/** The check of finished work before it is reported as done. */
export const CHECK_HEAD = 'You are checking finished work before it is reported as done.';

/** The second check on one step that reaches outside, at "Act and report" (server/agent/reviewer.ts). */
export const REVIEW_HEAD = 'You are the second check on one step an AI assistant is about to take for a person.';

/** The notes written at the end of a meeting, from its transcript. */
export const MEETING_HEAD = 'You are writing the notes of a meeting from its transcript.';

/** The summary that makes room in long work: what the steps between the request and the latest ones did. */
export const COMPACT_HEAD = 'You are summarising the earlier steps of work in progress, so the work can carry on in less room.';

/** The running summary that stands in for the older part of a long conversation. */
export const SUMMARY_HEAD = 'You are keeping the running summary of a long conversation between a person and their assistant, Sullam.';

/** Sorting what one person's watch found, before work starts (server/resident/sort.ts). */
export const SORT_HEAD = 'You sort new items that one person\'s watch found, so only what matters reaches them.';
