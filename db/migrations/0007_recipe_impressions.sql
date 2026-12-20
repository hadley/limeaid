-- Up Migration
create table recipe_impressions (
  meal_plan_id bigint not null references meal_plans(id) on delete cascade,
  recipe_id bigint not null references recipes(id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  primary key (meal_plan_id, recipe_id)
);

create index recipe_impressions_recipe_idx on recipe_impressions (recipe_id);

-- Down Migration
drop table recipe_impressions;
