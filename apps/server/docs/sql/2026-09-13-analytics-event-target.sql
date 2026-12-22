-- Run with the database administrator in the Mofu database, before deploying
-- the click-target collector. The runtime account does not need DDL privileges.
-- Prerequisite: the existing analytics_events table from the behavior migration.
-- Additive and repeatable: old events retain target = '' (unknown), with no backfill.

SET @mofu_event_target_ddl = (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE `analytics_events` ADD COLUMN `target` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '''' AFTER `eventName`',
    'SELECT ''analytics_events.target already exists'' AS migration_status')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'analytics_events' AND COLUMN_NAME = 'target'
);
PREPARE mofu_event_target_statement FROM @mofu_event_target_ddl;
EXECUTE mofu_event_target_statement;
DEALLOCATE PREPARE mofu_event_target_statement;

-- Expected: varchar(512), utf8mb4_bin, Null=NO, Default=''.
SHOW FULL COLUMNS FROM `analytics_events` LIKE 'target';
