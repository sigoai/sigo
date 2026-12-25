ALTER TABLE `environment_links` ADD `origin_conflict` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `environment_links` SET `origin_conflict` = true WHERE EXISTS (
	SELECT 1 FROM `environment_links` AS `earlier`
	WHERE `earlier`.`account_id` = `environment_links`.`account_id`
		AND `earlier`.`origin_kind` = `environment_links`.`origin_kind`
		AND `earlier`.`host_key` = `environment_links`.`host_key`
		AND `earlier`.`origin_label` IS `environment_links`.`origin_label`
		AND NOT `earlier`.`unlinking`
		AND (`earlier`.`linked_at`, `earlier`.`environment_id`) < (`environment_links`.`linked_at`, `environment_links`.`environment_id`)
);--> statement-breakpoint
CREATE UNIQUE INDEX `environment_links_installed_unique` ON `environment_links` (`account_id`,`host_key`) WHERE origin_kind = 'installed' and not origin_conflict and not unlinking;--> statement-breakpoint
CREATE UNIQUE INDEX `environment_links_development_unique` ON `environment_links` (`account_id`,`host_key`,`origin_label`) WHERE origin_kind = 'development' and not origin_conflict and not unlinking;