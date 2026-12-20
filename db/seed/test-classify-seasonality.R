source("db/seed/classify-seasonality.R")

local({
  path <- tempfile(tmpdir = Sys.getenv("PA_SCRATCH_DIR", tempdir()))
  on.exit(unlink(path))
  old <- data.frame(slug = c("soup", "retired"), score = c(-0.8, 0))
  write.csv(old, path, row.names = FALSE)
  recipes <- list(
    list(slug = "soup"),
    list(slug = "salad", name = "Salad", ingredients = list(name = "lettuce"),
         instructions = list(text = "Toss."))
  )
  bad <- try(update_seasonality(recipes, path, function(x) 2), silent = TRUE)
  stopifnot(inherits(bad, "try-error"), identical(read.csv(path), old))
  update_seasonality(recipes, path, function(prompts) {
    stopifnot(identical(prompts, list("Salad\nlettuce\nToss.")))
    0.7
  })
  expected <- rbind(old, data.frame(slug = "salad", score = 0.7))
  stopifnot(identical(read.csv(path), expected))
  update_seasonality(recipes, path, function(x) stop("Unexpected paid batch"))
})
