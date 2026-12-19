CREATE TABLE `push_forwards` (
	`environment_id` text NOT NULL,
	`id` text NOT NULL,
	`device` text NOT NULL,
	`ticket` text,
	`forwarded_at` integer NOT NULL,
	PRIMARY KEY(`environment_id`, `id`),
	FOREIGN KEY (`environment_id`) REFERENCES `environment_links`(`environment_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `push_forwards_ticket_idx` ON `push_forwards` (`environment_id`,`ticket`);--> statement-breakpoint
CREATE INDEX `push_forwards_forwarded_at_idx` ON `push_forwards` (`forwarded_at`);--> statement-breakpoint
CREATE TABLE `push_registrations` (
	`environment_id` text NOT NULL,
	`device` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`registered_at` integer NOT NULL,
	PRIMARY KEY(`environment_id`, `device`),
	FOREIGN KEY (`environment_id`) REFERENCES `environment_links`(`environment_id`) ON UPDATE no action ON DELETE cascade
);
