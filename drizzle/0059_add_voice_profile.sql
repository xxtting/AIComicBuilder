ALTER TABLE characters ADD COLUMN voice_id TEXT;
--> statement-breakpoint
ALTER TABLE characters ADD COLUMN voice_style TEXT;
--> statement-breakpoint
ALTER TABLE characters ADD COLUMN voice_provenance TEXT;
--> statement-breakpoint
ALTER TABLE dialogues ADD COLUMN audio_duration REAL;
