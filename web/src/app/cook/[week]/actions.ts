"use server";

import { refresh } from "next/cache";
import type { Rating } from "@/lib/ratings";
import { setNote, type RecipeNote } from "@/lib/notes";
import {
  getCookEntries,
  setCooked,
  setRating,
  type CookEntry,
} from "@/lib/cook";

export async function toggleCooked(
  weekStart: string,
  entryId: number,
  cooked: boolean,
): Promise<CookEntry[]> {
  await setCooked(entryId, cooked);
  refresh();
  return getCookEntries(weekStart);
}

export async function rate(
  weekStart: string,
  recipeId: number,
  rating: Rating | null,
): Promise<CookEntry[]> {
  await setRating(recipeId, rating);
  refresh();
  return getCookEntries(weekStart);
}

// Save (or, with an empty note, remove) this cook's note. Returns the
// recipe's updated notes for the cook view.
export async function saveNote(
  weekStart: string,
  entryId: number,
  note: string,
): Promise<RecipeNote[]> {
  const notes = await setNote(weekStart, entryId, note);
  refresh();
  return notes;
}
