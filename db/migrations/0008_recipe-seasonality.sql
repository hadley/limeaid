-- Up Migration
alter table recipes add column seasonality real not null default 0
  check (seasonality between -1 and 1);

-- Down Migration
alter table recipes drop column seasonality;
