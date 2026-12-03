// First lines of the two prompts Sullam writes for its own housekeeping calls. They live here, apart
// from the loop, so the offline demo model can recognise each call and answer it without a real model.

/** The check of finished work before it is reported as done. */
export const CHECK_HEAD = 'You are checking finished work before it is reported as done.';

/** The notes written at the end of a meeting, from its transcript. */
export const MEETING_HEAD = 'You are writing the notes of a meeting from its transcript.';

/** The summary that makes room in long work: what the steps between the request and the latest ones did. */
export const COMPACT_HEAD = 'You are summarising the earlier steps of work in progress, so the work can carry on in less room.';

/** The running summary that stands in for the older part of a long conversation. */
export const SUMMARY_HEAD = 'You are keeping the running summary of a long conversation between a person and their assistant, Sullam.';
