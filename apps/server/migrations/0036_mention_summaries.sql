CREATE TABLE `workspace_mention_summaries` (
	`workspace_id` text NOT NULL,
	`account_id` text NOT NULL,
	`revision` integer NOT NULL,
	`mention` text,
	PRIMARY KEY(`workspace_id`, `account_id`)
);
--> statement-breakpoint
CREATE INDEX `workspace_mention_summaries_account_idx` ON `workspace_mention_summaries` (`account_id`);