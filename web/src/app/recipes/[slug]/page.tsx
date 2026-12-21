import Link from "next/link";
import { notFound } from "next/navigation";
import {
  LATEST_RATING_JOIN,
  pool,
  RECIPE_SUMMARY_COLUMNS,
  type Recipe,
} from "@/lib/db";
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
    `select ${RECIPE_SUMMARY_COLUMNS}, r.yield, r.servings, r.source_url,
            r.cookbook_source, r.category, r.ingredients, r.instructions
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
