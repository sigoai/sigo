CREATE TABLE `push_credential_forwards` (
	`registration` text NOT NULL,
	`id` text NOT NULL,
	`ticket` text,
	`forwarded_at` integer NOT NULL,
	PRIMARY KEY(`registration`, `id`),
	FOREIGN KEY (`registration`) REFERENCES `push_credentials`(`registration`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `push_credential_forwards_ticket_idx` ON `push_credential_forwards` (`registration`,`ticket`);--> statement-breakpoint
CREATE INDEX `push_credential_forwards_forwarded_at_idx` ON `push_credential_forwards` (`forwarded_at`);--> statement-breakpoint
CREATE TABLE `push_credential_reports` (
	`registration` text PRIMARY KEY NOT NULL,
	`waiting` integer NOT NULL,
	`working` integer NOT NULL,
	`done_today` integer NOT NULL,
	`front_since` integer,
	`front_sealed` text,
	`reported_at` integer NOT NULL,
	FOREIGN KEY (`registration`) REFERENCES `push_credentials`(`registration`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `push_credentials` (
	`registration` text PRIMARY KEY NOT NULL,
	`installation` text NOT NULL,
	`secret_hash` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`issued_at` integer NOT NULL,
	`window_start` integer NOT NULL,
	`window_count` integer NOT NULL,
	FOREIGN KEY (`installation`) REFERENCES `push_installations`(`installation`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_credentials_secret_hash_idx` ON `push_credentials` (`secret_hash`);--> statement-breakpoint
CREATE INDEX `push_credentials_installation_idx` ON `push_credentials` (`installation`);--> statement-breakpoint
CREATE TABLE `push_installations` (
	`installation` text PRIMARY KEY NOT NULL,
	`secret_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_live_activity_installations` (
	`installation` text PRIMARY KEY NOT NULL,
	`account_id` text,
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
INSERT INTO `__new_live_activity_installations`("installation", "account_id", "apns_environment", "start_token", "activity_token", "started_at", "sent_state", "front_seen", "waiting_seen", "zero_since", "updated_at") SELECT "installation", "account_id", "apns_environment", "start_token", "activity_token", "started_at", "sent_state", "front_seen", "waiting_seen", "zero_since", "updated_at" FROM `live_activity_installations`;--> statement-breakpoint
DROP TABLE `live_activity_installations`;--> statement-breakpoint
ALTER TABLE `__new_live_activity_installations` RENAME TO `live_activity_installations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `live_activity_installations_account_id_idx` ON `live_activity_installations` (`account_id`);