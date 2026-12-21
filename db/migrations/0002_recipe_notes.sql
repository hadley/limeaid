-- Notes written after cooking, shown at the top of the recipe next time.
-- (This migration was applied by hand to the live database before migrations
-- existed; it is faked there.)

-- Up Migration
create table if not exists recipe_notes (
  id         bigint generated always as identity primary key,
  recipe_id  bigint not null references recipes (id) on delete cascade,
  entry_id   bigint unique references meal_plan_entries (id) on delete set null,
  note       text not null,
  created_at timestamptz not null default now()
);

create index if not exists recipe_notes_recipe_idx
  on recipe_notes (recipe_id, created_at desc);

-- Down Migration
drop table if exists recipe_notes;
