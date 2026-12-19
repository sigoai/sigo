ALTER TABLE `environment_links` ADD `generation` text;--> statement-breakpoint
ALTER TABLE `environment_links` ADD `unlinking` integer DEFAULT false NOT NULL;