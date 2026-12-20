-- Up Migration
alter table meal_plans
  add column average_high_f real,
  add column forecast_at timestamptz,
  add constraint forecast_complete check ((average_high_f is null) = (forecast_at is null));

-- Down Migration
alter table meal_plans drop column average_high_f, drop column forecast_at;
