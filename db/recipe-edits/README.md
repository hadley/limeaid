# Recipe edits

Commit one JSON file per edited or new recipe, named `<slug>.json`.
The generated catalog in `db/seed/recipes.jsonl` stays unchanged.

An edit replaces only the fields present in the file. Arrays such as
`ingredients` and `instructions` are replaced whole. For example:

```json
{
  "name": "Weeknight chicken and rice"
}
```

For a new recipe, use an existing seed record as the template and set
`slug` to match the filename. Keep recipe slugs stable: renaming or removing
an edit file does not delete a recipe from the deployed catalog.
