import { pool } from "./db";
import type { Rating, RecipeRating } from "./ratings";

// A rating from a recipe's history, shown at the top of the recipe.
// dateLabel is formatted server-side so the shared recipe-view component
// renders the same text during SSR and hydration.
const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

// Newest first: the latest row is the recipe's current rating.
export async function getRecipeRatings(
  recipeId: number,
): Promise<RecipeRating[]> {
  const { rows } = await pool.query<{
    id: string;
    rating: Rating;
    created_at: Date;
  }>(
    `select id, rating, created_at
     from recipe_ratings
     where recipe_id = $1
     order by created_at desc, id desc`,
    [recipeId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    rating: r.rating,
    dateLabel: dateFormat.format(new Date(r.created_at)),
  }));
}

// Insert or replace this cook's rating. Clearing deletes just this entry's
// row, leaving earlier cooks' ratings intact. created_at stays tied to when
// this cook was first rated, so a newer cook remains the current rating.
export async function setRating(
  weekStart: string,
  entryId: number,
  rating: Rating | null,
): Promise<RecipeRating[]> {
  const { rows } = await pool.query<{ recipe_id: string }>(
    `select e.recipe_id
     from meal_plan_entries e
     join meal_plans p on p.id = e.meal_plan_id
     where p.week_start = $1 and e.id = $2`,
    [weekStart, entryId],
  );
  if (rows.length === 0) return [];
  const recipeId = Number(rows[0].recipe_id);

  if (rating === null) {
    await pool.query("delete from recipe_ratings where entry_id = $1", [
      entryId,
    ]);
  } else {
    await pool.query(
      `insert into recipe_ratings (recipe_id, entry_id, rating)
       values ($1, $2, $3)
       on conflict (entry_id) do update
       set rating = excluded.rating`,
      [recipeId, entryId, rating],
    );
  }
  return getRecipeRatings(recipeId);
}
