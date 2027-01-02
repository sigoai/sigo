CREATE TABLE `desktop_sign_in_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`service_origin` text NOT NULL,
	`challenge` text NOT NULL,
	`computer` text,
	`expires_at` integer NOT NULL,
	`state` text DEFAULT 'waiting' NOT NULL,
	`account_id` text,
	`pending_token` text,
	`completed_at` integer,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "desktop_sign_in_requests_state" CHECK("desktop_sign_in_requests"."state" IN ('waiting', 'approved', 'complete', 'canceled')),
	CONSTRAINT "desktop_sign_in_requests_completion" CHECK(("desktop_sign_in_requests"."state" = 'complete') = ("desktop_sign_in_requests"."completed_at" IS NOT NULL)),
	CONSTRAINT "desktop_sign_in_requests_account" CHECK(("desktop_sign_in_requests"."state" IN ('approved', 'complete')) = ("desktop_sign_in_requests"."account_id" IS NOT NULL)),
	CONSTRAINT "desktop_sign_in_requests_pending_token" CHECK("desktop_sign_in_requests"."pending_token" IS NULL OR "desktop_sign_in_requests"."state" = 'approved')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `desktop_sign_in_requests_pending_token_unique` ON `desktop_sign_in_requests` (`pending_token`);--> statement-breakpoint
CREATE INDEX `desktop_sign_in_requests_expiry_idx` ON `desktop_sign_in_requests` (`expires_at`);
--> statement-breakpoint
-- The same statement that commits the terminal result creates the only usable Account session.
CREATE TRIGGER activate_desktop_sign_in_session
AFTER UPDATE OF state ON desktop_sign_in_requests
WHEN NEW.state = 'complete' AND OLD.state = 'approved'
BEGIN
  INSERT INTO account_sessions (id, account_id, token, expires_at, app_session, created_at, updated_at)
  VALUES (
    NEW.id, NEW.account_id, OLD.pending_token,
    NEW.completed_at + 604800000, 1, NEW.completed_at, NEW.completed_at
  );
END;
