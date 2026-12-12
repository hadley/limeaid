import { pool } from "./db";

// A note written after cooking, shown at the top of the recipe on the next
// visit. dateLabel is formatted server-side so the shared recipe-view
// component renders the same text during SSR and hydration.
export type RecipeNote = {
  id: number;
  note: string;
  dateLabel: string;
};

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

// Newest first: the most recent cook's notes are what you want before
// starting the next one.
export async function getRecipeNotes(recipeId: number): Promise<RecipeNote[]> {
  const { rows } = await pool.query<{
    id: string;
    note: string;
    created_at: Date;
  }>(
    `select id, note, created_at
     from recipe_notes
     where recipe_id = $1
     order by created_at desc, id desc`,
    [recipeId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    note: r.note,
    dateLabel: dateFormat.format(new Date(r.created_at)),
  }));
}

// Insert or replace the note for this cook. An empty note deletes it.
// Returns the recipe's updated notes so the cook view can show the saved
// note at the top without a round trip.
export async function setNote(
  weekStart: string,
  entryId: number,
  note: string,
): Promise<RecipeNote[]> {
  const { rows } = await pool.query<{ recipe_id: string }>(
    `select e.recipe_id
     from meal_plan_entries e
     join meal_plans p on p.id = e.meal_plan_id
     where p.week_start = $1 and e.id = $2`,
    [weekStart, entryId],
  );
  if (rows.length === 0) return [];
  const recipeId = Number(rows[0].recipe_id);

  const text = note.trim();
  if (text === "") {
    await pool.query("delete from recipe_notes where entry_id = $1", [entryId]);
  } else {
    await pool.query(
      `insert into recipe_notes (recipe_id, entry_id, note)
       values ($1, $2, $3)
       on conflict (entry_id) do update set note = excluded.note`,
      [recipeId, entryId, text],
    );
  }
  return getRecipeNotes(recipeId);
}
