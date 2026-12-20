import { imageSrc } from "@/lib/images";
import type { Ingredient, Instruction, Recipe } from "@/lib/db";
import type { RecipeNote } from "@/lib/notes";
import { ratingLabel, type RecipeRating } from "@/lib/ratings";

// The single recipe view, shared by /recipes/[slug] and the cook mode page.
// Always render a recipe through these pieces — never re-create recipe
// markup on a page — so the two views can't drift apart. Keep this file
// free of server-only imports (pg etc.): cook mode is a client component.

export type RecipeHeaderData = Pick<
  Recipe,
  | "slug"
  | "name"
  | "proteins"
  | "total_time_minutes"
  | "yield"
  | "servings"
  | "cookbook_source"
  | "community_rating"
  | "community_rating_count"
>;

export function RecipeHeader({ recipe }: { recipe: RecipeHeaderData }) {
  const servings = recipe.servings;
  return (
    <>
      <h1>{recipe.name}</h1>
      <p className="muted">
        {[
          recipe.total_time_minutes ? `${recipe.total_time_minutes} min` : null,
          servings == null
            ? recipe.yield
            : `${servings} ${servings === 1 ? "serving" : "servings"}`,
          recipe.proteins.length ? recipe.proteins.join(", ") : "vegetarian",
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {recipe.cookbook_source && (
        <p className="muted">Adapted from {recipe.cookbook_source}</p>
      )}
      {recipe.community_rating != null && (
        <p className="muted">
          Mealime community: ★ {recipe.community_rating.toFixed(1)} (
          {recipe.community_rating_count} ratings)
        </p>
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={imageSrc(recipe)} alt={recipe.name} className="hero" />
    </>
  );
}

// A recipe's rating history, compactly summarized at the top. The latest
// row is the current rating. When ratings differ over time, the summary
// expands to show the full history; otherwise it stays compact. Display
// only — ratings are entered from the cook finish section.
export function RecipeRatings({ ratings }: { ratings: RecipeRating[] }) {
  if (ratings.length === 0) return null;
  const latest = ratings[0];
  const hasDifferent = ratings.some((r) => r.rating !== latest.rating);
  const current = (
    <>
      <span>{ratingLabel(latest.rating)}</span>
      <span className="muted"> · {latest.dateLabel}</span>
      {!hasDifferent && ratings.length > 1 && (
        <span className="muted"> · {ratings.length} ratings</span>
      )}
    </>
  );

  return (
    <section className="recipe-ratings" aria-label="Ratings">
      <h2>Ratings</h2>
      {hasDifferent ? (
        <details className="recipe-rating-details">
          <summary>{current}</summary>
          <ul className="recipe-rating-history">
            {ratings.map((r) => (
              <li key={r.id}>
                <span>{ratingLabel(r.rating)}</span>
                <span className="muted"> · {r.dateLabel}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p className="recipe-rating-current">{current}</p>
      )}
    </section>
  );
}

// Notes from previous cooks, shown at the top of the recipe so they're read
// before starting a new cook. Renders nothing when there are none.
export function RecipeNotes({ notes }: { notes: RecipeNote[] }) {
  if (notes.length === 0) return null;
  return (
    <section className="recipe-notes" aria-label="Notes">
      <h2>Notes</h2>
      {notes.map((n) => (
        <div key={n.id} className="recipe-note">
          <p className="recipe-note-text">{n.note}</p>
          <p className="muted recipe-note-date">{n.dateLabel}</p>
        </div>
      ))}
    </section>
  );
}

// A labelled group of ingredients. A null label renders no heading — used
// for the main shopping list and for ingredients of unknown location.
export type IngredientSection = { label: string | null; items: Ingredient[] };

export function RecipeIngredients({
  sections,
}: {
  sections: IngredientSection[];
}) {
  return (
    <>
      <h2>Ingredients</h2>
      <div className="ingredient-groups">
        {sections.map(({ label, items }) => (
          <div key={label ?? "ungrouped"}>
            {label && <h3 className="ingredient-label">{label}</h3>}
            <ul className="ingredient-list">
              {items.map((i) => (
                <li key={i.display}>{i.display}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}

// One instruction: the step text plus its per-step quantity "amounts".
export function StepBody({ step }: { step: Instruction }) {
  return (
    <>
      <p className="step-text">{step.text}</p>
      {step.amounts && step.amounts.length > 0 && (
        <ul className="amounts">
          {step.amounts.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
    </>
  );
}

export function RecipeSteps({ instructions }: { instructions: Instruction[] }) {
  return (
    <>
      <h2>Instructions</h2>
      <ol className="steps">
        {instructions.map((s, i) => (
          <li key={i}>
            <StepBody step={s} />
          </li>
        ))}
      </ol>
    </>
  );
}
