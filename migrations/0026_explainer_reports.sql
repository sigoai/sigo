CREATE TABLE `explainer_report_limits` (
	`source` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `explainer_report_limits_expiry_idx` ON `explainer_report_limits` (`expires_at`);--> statement-breakpoint
CREATE TABLE `explainer_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`explainer_id` text NOT NULL,
	`slug` text NOT NULL,
	`version` integer NOT NULL,
	`reason` text NOT NULL,
	`details` text NOT NULL,
	`created_at` integer NOT NULL,
	`intake_completed_at` integer,
	`operator_id` text,
	`decision` text,
	`decided_at` integer,
	`completed_at` integer
);
--> statement-breakpoint
CREATE INDEX `explainer_reports_queue_idx` ON `explainer_reports` (`completed_at`,`created_at`);