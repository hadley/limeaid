-- Up Migration
alter table recipes
  add column cookbook_book text,
  add column cookbook_source text,
  add column servings integer constraint recipes_servings_check check (servings > 0);

-- Down Migration
alter table recipes
  drop column cookbook_book,
  drop column cookbook_source,
  drop column servings;
