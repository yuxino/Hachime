-- Run by a database administrator in the existing mofu database.
-- Additive tables only; does not modify historical counters or account grants.
-- Generated from src/migrations/analytics-behavior.ts.

CREATE TABLE IF NOT EXISTS `analytics_events` (
  `project` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `eventHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sessionHash` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `sequence` int unsigned NOT NULL,
  `day` date NOT NULL,
  `occurredAt` bigint unsigned NOT NULL,
  `type` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `eventName` varchar(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `path` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `referrer` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `country` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `region` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `city` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `operator` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `device` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `browser` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `os` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `language` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (`project`, `eventHash`),
  UNIQUE KEY `IDX_analytics_event_sequence` (`project`, `sessionHash`, `sequence`),
  KEY `IDX_analytics_event_range` (`project`, `day`, `occurredAt`),
  KEY `IDX_analytics_event_retention` (`day`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `analytics_event_budgets` (
  `project` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `day` date NOT NULL,
  `storedEvents` int unsigned NOT NULL DEFAULT 0,
  `limited` tinyint unsigned NOT NULL DEFAULT 0,
  `firstEventAt` bigint unsigned NOT NULL,
  PRIMARY KEY (`project`, `day`),
  KEY `IDX_analytics_event_budget_retention` (`day`)
) ENGINE=InnoDB;
