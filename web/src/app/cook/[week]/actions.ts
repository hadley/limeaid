"use server";

import { refresh } from "next/cache";
import type { Rating, RecipeRating } from "@/lib/ratings";
import { setNote, type RecipeNote } from "@/lib/notes";
import { setRating } from "@/lib/recipe-ratings";
import { getCookEntries, setCooked, type CookEntry } from "@/lib/cook";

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
  entryId: number,
  rating: Rating | null,
): Promise<RecipeRating[]> {
  const ratings = await setRating(weekStart, entryId, rating);
  refresh();
  return ratings;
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
