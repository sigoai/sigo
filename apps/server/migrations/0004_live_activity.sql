CREATE TABLE `live_activity_installations` (
	`installation` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`apns_environment` text NOT NULL,
	`start_token` text,
	`activity_token` text,
	`started_at` integer,
	`sent_state` text,
	`front_seen` text,
	`waiting_seen` integer NOT NULL,
	`zero_since` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_activity_installations_account_id_idx` ON `live_activity_installations` (`account_id`);--> statement-breakpoint
CREATE TABLE `live_activity_reports` (
	`environment_id` text PRIMARY KEY NOT NULL,
	`waiting` integer NOT NULL,
	`working` integer NOT NULL,
	`done_today` integer NOT NULL,
	`front_since` integer,
	`front_sealed` text,
	`reported_at` integer NOT NULL,
	FOREIGN KEY (`environment_id`) REFERENCES `environment_links`(`environment_id`) ON UPDATE no action ON DELETE cascade
);
