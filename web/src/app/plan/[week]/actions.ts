"use server";

import { ensurePlan, getPicks, suggestionPage } from "@/lib/plan";
import { pool, type RecipeSummary } from "@/lib/db";
import { updateList } from "@/lib/shop";
import { isDate } from "@/lib/week";

export async function recordImpressions(week: string, ids: string[]) {
  if (
    typeof week !== "string" ||
    !isDate(week) ||
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 50 ||
    !ids.every(
      (id) =>
        typeof id === "string" &&
        /^[1-9][0-9]{0,18}$/.test(id) &&
        (id.length < 19 || id <= "9223372036854775807"),
    )
  ) {
    throw new Error("Invalid recipe impressions");
  }
  await pool.query(
    `insert into recipe_impressions (meal_plan_id, recipe_id)
     select p.id, r.id from meal_plans p cross join recipes r
     where p.week_start = $1 and r.id = any($2::bigint[])
     on conflict do nothing`,
    [week, [...new Set(ids)]],
  );
}

export async function togglePick(
  weekStart: string,
  recipeId: number,
): Promise<RecipeSummary[]> {
  const planId = await ensurePlan(weekStart);
  await pool.query(
    `with del as (
       delete from meal_plan_entries
       where meal_plan_id = $1 and recipe_id = $2
       returning 1
     )
     insert into meal_plan_entries (meal_plan_id, recipe_id)
     select $1, $2
     where not exists (select 1 from del)`,
    [planId, recipeId],
  );
  await updateList(weekStart);
  return getPicks(weekStart);
}

export async function loadMore(
  weekStart: string,
  novelty: number,
  weather: number,
  offset: number,
  q: string,
  protein: string,
): Promise<{ recipes: RecipeSummary[]; done: boolean }> {
  if (!Number.isFinite(weather) || Math.abs(weather) > 1)
    throw new Error("Invalid weather score");
  return suggestionPage(weekStart, novelty, weather, offset, q, protein);
}
