// Words shared by the judge screens and the server (which says the same thing if it is asked).

/** Shown when "Allow this once" is pressed in judge mode. */
export const JUDGE_ALLOW_TEXT =
  "Allowing needs the owner's wallet: only the person who gave the permission can approve going over it. " +
  'This permission belongs to the Sayso team, so here you can only say no. With your own wallet you can try it.';

/** The /judge intro: two sentences, no jargon. */
export const JUDGE_INTRO = [
  "Sayso gives an AI shopping agent a spending limit it can't break, and lets anyone check afterwards that it kept to it.",
  "We've given your agent a permission to spend up to 50 CCD (test money) on wine, so you can send it shopping and see for yourself.",
] as const;
