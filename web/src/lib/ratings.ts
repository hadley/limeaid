// The user's three-level recipe rating, mirroring the check constraint on
// recipe_ratings.rating in db/schema.sql. pg-free so client components can
// import this.
export type Rating = "disliked" | "liked" | "loved";

// One rating from a recipe's cook history. dateLabel is formatted on the
// server (see recipe-ratings.ts) so shared client/server views agree.
export type RecipeRating = {
  id: number;
  rating: Rating;
  dateLabel: string;
};

// Worst to best; the order rating buttons are shown in.
export const RATINGS: Rating[] = ["disliked", "liked", "loved"];

export const RATING_EMOJI: Record<Rating, string> = {
  disliked: "👎",
  liked: "👍",
  loved: "❤️",
};

export const RATING_NAME: Record<Rating, string> = {
  disliked: "Disliked",
  liked: "Liked",
  loved: "Loved",
};

// Emoji plus name, e.g. "👍 Liked", for buttons and menus.
export const ratingLabel = (r: Rating) =>
  `${RATING_EMOJI[r]} ${RATING_NAME[r]}`;
