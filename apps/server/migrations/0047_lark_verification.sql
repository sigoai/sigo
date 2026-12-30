ALTER TABLE `lark_identities` ADD `tenant_key` text;--> statement-breakpoint
ALTER TABLE `workspace_lark_apps` ADD `enabled_at` integer;--> statement-breakpoint
ALTER TABLE `workspace_memberships` ADD `verified_at` integer;