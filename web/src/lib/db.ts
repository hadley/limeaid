import { Pool } from "pg";
import type { Rating } from "./ratings";

const globalForPg = globalThis as unknown as { pool?: Pool };

const connectionString = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;

export const pool =
  globalForPg.pool ??
  new Pool({
    connectionString,
    ssl: connectionString?.includes("neon.tech")
      ? { rejectUnauthorized: false }
      : undefined,
  });

if (process.env.NODE_ENV !== "production") globalForPg.pool = pool;

export type Ingredient = {
  name: string;
  quantity: number | null;
  unit: string | null;
  display: string;
};

export type Instruction = {
  text: string;
  amounts: string[] | null;
};

export type RecipeSummary = {
  id: string;
  slug: string;
  name: string;
  proteins: string[];
  total_time_minutes: number | null;
  community_rating: number | null;
  community_rating_count: number | null;
  user_rating: Rating | null;
};

// Select list producing a RecipeSummary; expects `recipes r` and
// LATEST_RATING_JOIN.
export const RECIPE_SUMMARY_COLUMNS = `r.id, r.slug, r.name, r.proteins,
  r.total_time_minutes, r.community_rating,
  r.community_rating_count, rt.rating as user_rating`;

// The recipe's current rating: latest per-cook row, with an id tiebreak for
// rows written in the same transaction. Requires a table aliased `recipes r`.
export const LATEST_RATING_JOIN = `left join lateral (
  select rating from recipe_ratings rr
  where rr.recipe_id = r.id
  order by created_at desc, id desc
  limit 1
) rt on true`;

export type Recipe = RecipeSummary & {
  yield: string | null;
  servings: number | null;
  cookbook_source: string | null;
  source_url: string | null;
  category: string | null;
  ingredients: Ingredient[];
  instructions: Instruction[];
};

export { imageSrc } from "./images";
