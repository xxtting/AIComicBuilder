CREATE TABLE IF NOT EXISTS `props` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL REFERENCES projects(id) ON DELETE cascade,
  `episode_id` text REFERENCES episodes(id) ON DELETE cascade,
  `name` text NOT NULL,
  `aliases` text DEFAULT '[]' NOT NULL,
  `prop_type` text DEFAULT 'object' NOT NULL,
  `visual_prompt` text DEFAULT '' NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `owner_character_id` text,
  `reference_image` text,
  `marker_color` text DEFAULT '' NOT NULL,
  `scope` text DEFAULT 'episode' NOT NULL,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL,
  `updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `shot_props` (
  `id` text PRIMARY KEY NOT NULL,
  `shot_id` text NOT NULL REFERENCES shots(id) ON DELETE cascade,
  `episode_id` text REFERENCES episodes(id) ON DELETE cascade,
  `prop_id` text NOT NULL REFERENCES props(id) ON DELETE cascade,
  `prop_name` text NOT NULL,
  `state` text DEFAULT '' NOT NULL,
  `state_description` text DEFAULT '' NOT NULL,
  `created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_shot_props_shot` ON `shot_props` (`shot_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_props_project` ON `props` (`project_id`);
