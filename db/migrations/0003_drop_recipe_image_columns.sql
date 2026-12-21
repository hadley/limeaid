-- Drop the obsolete image columns. Images moved to the blob store keyed by
-- slug in 3d23136, which removed them from schema.sql, but that file was
-- only ever re-applied to existing databases, so the columns lingered.

-- Up Migration
alter table recipes drop column if exists image_path;
alter table recipes drop column if exists image_url;

-- Down Migration
alter table recipes add column if not exists image_path text;
alter table recipes add column if not exists image_url text;
