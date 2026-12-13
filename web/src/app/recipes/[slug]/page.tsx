import Link from "next/link";
import { notFound } from "next/navigation";
import { LATEST_RATING_JOIN, pool, type Recipe } from "@/lib/db";
import { groupIngredientsByLocation } from "@/lib/ingredients";
import { getRecipeNotes } from "@/lib/notes";
import { getRecipeRatings } from "@/lib/recipe-ratings";
import {
  RecipeHeader,
  RecipeIngredients,
  RecipeNotes,
  RecipeRatings,
  RecipeSteps,
} from "@/components/recipe-view";

export default async function RecipePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { rows } = await pool.query<Recipe>(
    `select r.id, slug, name, proteins, total_time_minutes,
            community_rating, community_rating_count, yield, source_url,
            category, ingredients, instructions, rt.rating as user_rating
     from recipes r
     ${LATEST_RATING_JOIN}
     where slug = $1`,
    [slug],
  );
  const recipe = rows[0];
  if (!recipe) notFound();

  const [sections, notes, ratings] = await Promise.all([
    groupIngredientsByLocation(recipe.ingredients),
    getRecipeNotes(Number(recipe.id)),
    getRecipeRatings(Number(recipe.id)),
  ]);

  return (
    <main className="container">
      <p>
        <Link href="/recipes">← All recipes</Link>
      </p>
      <RecipeHeader recipe={recipe} />
      <RecipeRatings ratings={ratings} />
      <RecipeNotes notes={notes} />
      <RecipeIngredients sections={sections} />
      <RecipeSteps instructions={recipe.instructions} />
    </main>
  );
}
