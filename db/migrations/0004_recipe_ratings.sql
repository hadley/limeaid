-- Ratings become a per-cook history: one replaceable rating for each
-- meal-plan entry, plus seed/imported ratings with no entry. The latest row
-- for a recipe is its current rating.
--
-- The old `ratings` table is intentionally kept until 0005 so the previous
-- app version keeps working between this migration and the new deployment.

-- Up Migration
create table recipe_ratings (
  id         bigint generated always as identity primary key,
  recipe_id  bigint not null references recipes (id) on delete cascade,
  entry_id   bigint unique references meal_plan_entries (id) on delete set null,
  rating     text not null check (rating in ('disliked', 'liked', 'loved')),
  created_at timestamptz not null default now()
);

create index recipe_ratings_recipe_idx
  on recipe_ratings (recipe_id, created_at desc, id desc);

-- Preserve the existing one-rating-per-recipe data. These ratings have no
-- associated cook, so entry_id stays null.
insert into recipe_ratings (recipe_id, rating, created_at)
select recipe_id, rating, updated_at from ratings;

-- Down Migration
-- Bring the legacy table up to date with the latest per-cook ratings, then
-- remove the history.
insert into ratings (recipe_id, rating, updated_at)
select distinct on (recipe_id) recipe_id, rating, created_at
from recipe_ratings
order by recipe_id, created_at desc, id desc
on conflict (recipe_id) do update
set rating = excluded.rating, updated_at = excluded.updated_at;

delete from ratings
where recipe_id not in (select recipe_id from recipe_ratings);

drop table recipe_ratings;