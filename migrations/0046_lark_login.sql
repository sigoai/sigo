PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_lark_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text,
	`connection` text,
	`web_proof` text,
	`pending_hash` text,
	`target` text NOT NULL,
	`client` text NOT NULL,
	`intent` text NOT NULL,
	`region` text NOT NULL,
	`app_id` text NOT NULL,
	`encrypted_secret` text NOT NULL,
	`expires_at` integer NOT NULL,
	`launch_hash` text,
	`state_hash` text,
	`browser_hash` text,
	`encrypted_verifier` text,
	`failure` text,
	`tenant_key` text,
	`open_id` text,
	`company` text,
	FOREIGN KEY (`owner`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_lark_attempts`("id", "owner", "target", "client", "intent", "region", "app_id", "encrypted_secret", "expires_at", "launch_hash", "state_hash", "browser_hash", "encrypted_verifier", "failure", "tenant_key", "open_id", "company") SELECT "id", "owner", "target", "client", "intent", "region", "app_id", "encrypted_secret", "expires_at", "launch_hash", "state_hash", "browser_hash", "encrypted_verifier", "failure", "tenant_key", "open_id", "company" FROM `lark_attempts`;--> statement-breakpoint
DROP TABLE `lark_attempts`;--> statement-breakpoint
ALTER TABLE `__new_lark_attempts` RENAME TO `lark_attempts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `lark_attempts_pending_hash_unique` ON `lark_attempts` (`pending_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `lark_attempts_launch_hash_unique` ON `lark_attempts` (`launch_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `lark_attempts_state_hash_unique` ON `lark_attempts` (`state_hash`);--> statement-breakpoint
CREATE INDEX `lark_attempt_expiry_idx` ON `lark_attempts` (`expires_at`);