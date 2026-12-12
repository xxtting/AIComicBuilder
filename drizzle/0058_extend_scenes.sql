ALTER TABLE scenes ADD COLUMN aliases TEXT DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN scene_type TEXT DEFAULT 'interior' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN base_scene_id TEXT;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN variant_id TEXT DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN time_of_day TEXT DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN environment_prompt TEXT DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN variant_prompt TEXT DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN reference_image TEXT;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN notes TEXT DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE scenes ADD COLUMN updated_at INTEGER DEFAULT (unixepoch()) NOT NULL;
