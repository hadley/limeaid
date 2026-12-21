-- Drop the legacy one-rating-per-recipe table after the new app is live.
-- 0004 creates and populates recipe_ratings while leaving this table in place
-- so the old deployment keeps working during the rollout.
--
-- Rollout: apply only 0004 first (`npm run migrate:prod -- 1` from web/),
-- deploy the new app, then run `npm run migrate:prod` to apply this migration.

-- Up Migration
drop table ratings;

-- Down Migration
create table ratings (
  recipe_id  bigint not null references recipes (id) on delete cascade,
  rating     text not null check (rating in ('disliked', 'liked', 'loved')),
  updated_at timestamptz not null default now(),
  primary key (recipe_id)
);

insert into ratings (recipe_id, rating, updated_at)
select distinct on (recipe_id) recipe_id, rating, created_at
from recipe_ratings
order by recipe_id, created_at desc, id desc;
