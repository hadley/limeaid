-- GENERATED FILE — do not edit.
-- Schema snapshot of the database after all migrations in db/migrations/.
-- Regenerate with `npm run db:snapshot` from web/ after adding a migration.

--
-- PostgreSQL database dump
--


-- Dumped from database version 14.20 (Homebrew)
-- Dumped by pg_dump version 14.20 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: grocery_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grocery_items (
    id bigint NOT NULL,
    meal_plan_id bigint NOT NULL,
    name text NOT NULL,
    display text NOT NULL,
    quantity numeric,
    unit text,
    checked boolean DEFAULT false NOT NULL,
    "position" smallint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: grocery_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.grocery_items ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.grocery_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: ingredient_departments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ingredient_departments (
    name text NOT NULL,
    department text NOT NULL
);


--
-- Name: ingredient_locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ingredient_locations (
    name text NOT NULL,
    location text NOT NULL
);


--
-- Name: meal_plan_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meal_plan_entries (
    id bigint NOT NULL,
    meal_plan_id bigint NOT NULL,
    recipe_id bigint NOT NULL,
    cooked boolean DEFAULT false NOT NULL,
    cooked_at timestamp with time zone
);


--
-- Name: meal_plan_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.meal_plan_entries ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.meal_plan_entries_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: meal_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meal_plans (
    id bigint NOT NULL,
    week_start date NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    average_high_f real,
    forecast_at timestamp with time zone,
    CONSTRAINT forecast_complete CHECK (((average_high_f IS NULL) = (forecast_at IS NULL)))
);


--
-- Name: meal_plans_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.meal_plans ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.meal_plans_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: recipe_impressions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipe_impressions (
    meal_plan_id bigint NOT NULL,
    recipe_id bigint NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: recipe_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipe_notes (
    id bigint NOT NULL,
    recipe_id bigint NOT NULL,
    entry_id bigint,
    note text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: recipe_notes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.recipe_notes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recipe_notes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: recipe_ratings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipe_ratings (
    id bigint NOT NULL,
    recipe_id bigint NOT NULL,
    entry_id bigint,
    rating text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT recipe_ratings_rating_check CHECK ((rating = ANY (ARRAY['disliked'::text, 'liked'::text, 'loved'::text])))
);


--
-- Name: recipe_ratings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.recipe_ratings ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recipe_ratings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: recipes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipes (
    id bigint NOT NULL,
    slug text NOT NULL,
    mealime_id integer,
    name text NOT NULL,
    source_url text,
    category text,
    proteins text[] DEFAULT '{}'::text[] NOT NULL,
    total_time_minutes integer,
    yield text,
    community_rating real,
    community_rating_count integer,
    ingredients jsonb NOT NULL,
    instructions jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    cookbook_book text,
    cookbook_source text,
    servings integer,
    seasonality real DEFAULT 0 NOT NULL,
    CONSTRAINT recipes_seasonality_check CHECK (((seasonality >= ('-1'::integer)::double precision) AND (seasonality <= (1)::double precision))),
    CONSTRAINT recipes_servings_check CHECK ((servings > 0))
);


--
-- Name: recipes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.recipes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.recipes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.settings (
    key text NOT NULL,
    value jsonb NOT NULL
);


--
-- Name: grocery_items grocery_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grocery_items
    ADD CONSTRAINT grocery_items_pkey PRIMARY KEY (id);


--
-- Name: ingredient_departments ingredient_departments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ingredient_departments
    ADD CONSTRAINT ingredient_departments_pkey PRIMARY KEY (name);


--
-- Name: ingredient_locations ingredient_locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ingredient_locations
    ADD CONSTRAINT ingredient_locations_pkey PRIMARY KEY (name);


--
-- Name: meal_plan_entries meal_plan_entries_meal_plan_id_recipe_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_meal_plan_id_recipe_id_key UNIQUE (meal_plan_id, recipe_id);


--
-- Name: meal_plan_entries meal_plan_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_pkey PRIMARY KEY (id);


--
-- Name: meal_plans meal_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plans
    ADD CONSTRAINT meal_plans_pkey PRIMARY KEY (id);


--
-- Name: meal_plans meal_plans_week_start_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plans
    ADD CONSTRAINT meal_plans_week_start_key UNIQUE (week_start);


--
-- Name: recipe_impressions recipe_impressions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_impressions
    ADD CONSTRAINT recipe_impressions_pkey PRIMARY KEY (meal_plan_id, recipe_id);


--
-- Name: recipe_notes recipe_notes_entry_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_notes
    ADD CONSTRAINT recipe_notes_entry_id_key UNIQUE (entry_id);


--
-- Name: recipe_notes recipe_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_notes
    ADD CONSTRAINT recipe_notes_pkey PRIMARY KEY (id);


--
-- Name: recipe_ratings recipe_ratings_entry_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_ratings
    ADD CONSTRAINT recipe_ratings_entry_id_key UNIQUE (entry_id);


--
-- Name: recipe_ratings recipe_ratings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_ratings
    ADD CONSTRAINT recipe_ratings_pkey PRIMARY KEY (id);


--
-- Name: recipes recipes_mealime_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes
    ADD CONSTRAINT recipes_mealime_id_key UNIQUE (mealime_id);


--
-- Name: recipes recipes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes
    ADD CONSTRAINT recipes_pkey PRIMARY KEY (id);


--
-- Name: recipes recipes_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes
    ADD CONSTRAINT recipes_slug_key UNIQUE (slug);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (key);


--
-- Name: grocery_items_meal_plan_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX grocery_items_meal_plan_idx ON public.grocery_items USING btree (meal_plan_id);


--
-- Name: recipe_impressions_recipe_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recipe_impressions_recipe_idx ON public.recipe_impressions USING btree (recipe_id);


--
-- Name: recipe_notes_recipe_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recipe_notes_recipe_idx ON public.recipe_notes USING btree (recipe_id, created_at DESC);


--
-- Name: recipe_ratings_recipe_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recipe_ratings_recipe_idx ON public.recipe_ratings USING btree (recipe_id, created_at DESC, id DESC);


--
-- Name: grocery_items grocery_items_meal_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grocery_items
    ADD CONSTRAINT grocery_items_meal_plan_id_fkey FOREIGN KEY (meal_plan_id) REFERENCES public.meal_plans(id) ON DELETE CASCADE;


--
-- Name: meal_plan_entries meal_plan_entries_meal_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_meal_plan_id_fkey FOREIGN KEY (meal_plan_id) REFERENCES public.meal_plans(id) ON DELETE CASCADE;


--
-- Name: meal_plan_entries meal_plan_entries_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes(id);


--
-- Name: recipe_impressions recipe_impressions_meal_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_impressions
    ADD CONSTRAINT recipe_impressions_meal_plan_id_fkey FOREIGN KEY (meal_plan_id) REFERENCES public.meal_plans(id) ON DELETE CASCADE;


--
-- Name: recipe_impressions recipe_impressions_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_impressions
    ADD CONSTRAINT recipe_impressions_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes(id) ON DELETE CASCADE;


--
-- Name: recipe_notes recipe_notes_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_notes
    ADD CONSTRAINT recipe_notes_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.meal_plan_entries(id) ON DELETE SET NULL;


--
-- Name: recipe_notes recipe_notes_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_notes
    ADD CONSTRAINT recipe_notes_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes(id) ON DELETE CASCADE;


--
-- Name: recipe_ratings recipe_ratings_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_ratings
    ADD CONSTRAINT recipe_ratings_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.meal_plan_entries(id) ON DELETE SET NULL;


--
-- Name: recipe_ratings recipe_ratings_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_ratings
    ADD CONSTRAINT recipe_ratings_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


