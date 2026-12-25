ALTER TABLE `environment_links` ADD `default_name` text;--> statement-breakpoint
ALTER TABLE `environment_links` ADD `user_name` text;--> statement-breakpoint
-- Nobody recorded whether the user or the daemon wrote a name, so every one is kept as the user's: no rename is lost.
UPDATE `environment_links` SET `user_name` = `name` WHERE `name` IS NOT NULL;--> statement-breakpoint
-- A later link with the same name in an account gets the first free number, as a new one does from now on.
WITH RECURSIVE
  `numbers`(`n`) AS (
    SELECT 2
    UNION ALL
    SELECT `n` + 1 FROM `numbers`
    WHERE `n` <= (SELECT coalesce(max(`links`), 0) FROM (SELECT count(*) AS `links` FROM `environment_links` GROUP BY `account_id`))
  ),
  `ranked` AS (
    SELECT `environment_id`, `account_id`, `name`,
      row_number() OVER (PARTITION BY `account_id`, `name` ORDER BY `linked_at`, `environment_id`) AS `position`
    FROM `environment_links` WHERE `name` IS NOT NULL
  ),
  `candidates` AS (
    SELECT `account_id`, `name`, `n`, rtrim(substr(`name`, 1, 63 - length(`n`))) || ' ' || `n` AS `numbered`
    FROM (SELECT `account_id`, `name` FROM `ranked` WHERE `position` = 2) JOIN `numbers`
  ),
  `free` AS (
    SELECT `account_id`, `name`, `numbered`,
      row_number() OVER (PARTITION BY `account_id`, `name` ORDER BY `n`) AS `position`
    FROM `candidates`
    WHERE NOT EXISTS (
      SELECT 1 FROM `environment_links` AS `other`
      WHERE `other`.`account_id` = `candidates`.`account_id` AND `other`.`name` = `candidates`.`numbered`
    )
  )
UPDATE `environment_links` SET `name` = `later`.`numbered`
FROM (
  SELECT `ranked`.`environment_id`, `free`.`numbered`
  FROM `ranked` JOIN `free`
    ON `free`.`account_id` = `ranked`.`account_id` AND `free`.`name` = `ranked`.`name` AND `free`.`position` = `ranked`.`position` - 1
) AS `later`
WHERE `environment_links`.`environment_id` = `later`.`environment_id`;
