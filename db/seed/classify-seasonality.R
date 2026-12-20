# Paid OpenAI Batch job. Run from the repo root with approval.
# Rerun with the same inputs to resume from the gitignored batch cache.
classify <- function(prompts) {
  model <- "gpt-6.2-sol"
  system_prompt <- paste(
    "Would you rather prepare and eat this dinner on a 40°F or 95°F day? Ignore produce availability and calendar season. Assess three dimensions independently before returning one overall score:",
    "1. Serving temperature: chilled through room temperature to piping hot. Consider the entire plate; ordinary warm food is neutral.",
    "2. Richness: light and refreshing through everyday fare to hearty and comforting.",
    "3. Kitchen heat: no cooking through brief stovetop cooking to an hour of oven heat. Use the actual instructions. Outdoor grilling does not heat the kitchen.",
    "Balance these signals, allowing opposing cues to cancel. Start at 0 (equally appealing, e.g. everyday stir fry); move only for meaningful preferences. -1 strongly favors cold weather (hearty stew), -0.5 moderately favors cold, +0.5 moderately favors hot, +1 strongly favors hot (gazpacho). Return only one score in steps of 0.1.",
    sep = "\n"
  )
  key <- rlang::hash(list(model, system_prompt, prompts))
  chat <- ellmer::chat_openai(model = model, system_prompt = system_prompt)
  result <- ellmer::batch_chat_structured(
    chat, prompts,
    path = paste0("db/seed/seasonality-", key, ".batch.json"),
    type = ellmer::type_object(score = ellmer::type_number()),
    include_tokens = TRUE
  )
  result$score
}

validate_scores <- function(score, n) {
  stopifnot(length(score) == n, all(is.finite(score)),
            all(abs(score) <= 1), all(score == round(score, 1)))
}

update_seasonality <- function(recipes, path, predict = classify) {
  old <- read.csv(path, colClasses = c("character", "numeric"))
  stopifnot(identical(names(old), c("slug", "score")), !anyDuplicated(old$slug))
  validate_scores(old$score, nrow(old))

  slugs <- vapply(recipes, `[[`, "", "slug")
  stopifnot(length(slugs) > 0, !anyNA(slugs), all(nzchar(slugs)), !anyDuplicated(slugs))
  missing <- !slugs %in% old$slug
  if (!any(missing)) {
    message("All recipes already have seasonality scores.")
    return(invisible(NULL))
  }

  prompts <- lapply(recipes[missing], function(x) {
    stopifnot(length(x$ingredients$name) > 0, length(x$instructions$text) > 0)
    paste(c(x$name, x$ingredients$name, x$instructions$text), collapse = "\n")
  })
  score <- predict(prompts)
  validate_scores(score, sum(missing))
  updated <- rbind(old, data.frame(slug = slugs[missing], score))
  tmp <- tempfile(tmpdir = dirname(path))
  on.exit(unlink(tmp))
  write.csv(updated, tmp, row.names = FALSE)
  stopifnot(file.rename(tmp, path))
  print(table(score))
}

if (sys.nframe() == 0) {
  recipes <- c(
    lapply(readLines("db/seed/recipes.jsonl"), jsonlite::fromJSON),
    lapply(list.files("db/cookbook-recipes", "[.]json$", recursive = TRUE,
                      full.names = TRUE), jsonlite::fromJSON)
  )
  update_seasonality(recipes, "db/seed/seasonality.csv")
}
