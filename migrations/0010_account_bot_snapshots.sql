CREATE TABLE `account_bot_presence_snapshots` (
	`environment_id` text NOT NULL,
	`account_id` text NOT NULL,
	`snapshot_seq` integer NOT NULL,
	`key_id` text,
	`ciphertext` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `environment_id`)
);
--> statement-breakpoint
CREATE TABLE `account_bot_read_snapshots` (
	`environment_id` text NOT NULL,
	`account_id` text NOT NULL,
	`bot_id` text NOT NULL,
	`snapshot_seq` integer NOT NULL,
	`r2_key` text NOT NULL,
	`content_hash` text NOT NULL,
	`byte_length` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `environment_id`, `bot_id`)
);
