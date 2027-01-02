CREATE TABLE `cloud_account_deletion_objects` (
	`account_id` text NOT NULL,
	`object_key` text NOT NULL,
	PRIMARY KEY(`account_id`, `object_key`)
);
