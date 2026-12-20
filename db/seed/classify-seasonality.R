# Paid OpenAI Batch job. Run from the repo root with approval.
# Rerun with the same inputs to resume from the gitignored batch cache.
library(ellmer)

recipes <- c(
  lapply(readLines("db/seed/recipes.jsonl"), jsonlite::fromJSON),
  lapply(list.files("db/cookbook-recipes", "[.]json$", recursive = TRUE,
                    full.names = TRUE), jsonlite::fromJSON)
)
slugs <- vapply(recipes, `[[`, "", "slug")
stopifnot(length(slugs) > 0, !anyDuplicated(slugs))
prompts <- lapply(recipes, function(x) {
  stopifnot(length(x$ingredients$name) > 0, length(x$instructions$text) > 0)
  paste(c(x$name, x$ingredients$name, x$instructions$text), collapse = "\n")
})

chat <- chat_openai(
  model = "gpt-6.2-sol",
  system_prompt = paste(
    "Would you rather prepare and eat this dinner on a 40°F or 95°F day? Ignore produce availability and calendar season. Assess three dimensions independently before returning one overall score:",
    "1. Serving temperature: chilled through room temperature to piping hot. Consider the entire plate; ordinary warm food is neutral.",
    "2. Richness: light and refreshing through everyday fare to hearty and comforting.",
    "3. Kitchen heat: no cooking through brief stovetop cooking to an hour of oven heat. Use the actual instructions. Outdoor grilling does not heat the kitchen.",
    "Balance these signals, allowing opposing cues to cancel. Start at 0 (equally appealing, e.g. everyday stir fry); move only for meaningful preferences. -1 strongly favors cold weather (hearty stew), -0.5 moderately favors cold, +0.5 moderately favors hot, +1 strongly favors hot (gazpacho). Return only one score in steps of 0.1.",
    sep = "\n"
  )
)
result <- batch_chat_structured(
  chat, prompts,
  path = "db/seed/seasonality.batch.json",
  type = type_object(score = type_number()),
  include_tokens = TRUE
)
score <- result$score
stopifnot(length(score) == length(slugs), all(is.finite(score)),
          all(abs(score) <= 1), all(score == round(score, 1)))
write.csv(data.frame(slug = slugs, score), "db/seed/seasonality.csv", row.names = FALSE)
print(table(score))
