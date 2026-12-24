-- Hachime core tables for a new, empty MySQL 8 database.
-- For an existing instance, use the individual migration scripts instead.

CREATE TABLE `build_releases` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project` varchar(100) NOT NULL,
  `version` int NOT NULL,
  `previewId` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `legacyPreview` tinyint(1) NOT NULL DEFAULT 0,
  `requestKey` varchar(200) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `status` varchar(20) NOT NULL DEFAULT 'pending',
  `activationModeSnapshot` varchar(20) NOT NULL DEFAULT 'immediate',
  `ossPrefix` varchar(255) NOT NULL,
  `ossBucket` varchar(100) NULL,
  `ossRegion` varchar(255) NULL,
  `ossEndpoint` varchar(255) NULL,
  `publicUrl` varchar(255) NULL,
  `isCurrent` tinyint NOT NULL DEFAULT 0,
  `buildInfo` text NULL,
  `failureReason` text NULL,
  `activatedAt` datetime NULL,
  `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX `IDX_af2d851954d19f3ac5a3837e62` (`project`),
  UNIQUE INDEX `UQ_build_releases_project_request_key` (`project`, `requestKey`),
  UNIQUE INDEX `UQ_build_releases_preview_id` (`previewId`),
  UNIQUE INDEX `IDX_68e96ebec1e1290ac820cfa249` (`project`, `version`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `domain_bindings` (
  `id` int NOT NULL AUTO_INCREMENT,
  `host` varchar(255) NOT NULL,
  `project` varchar(100) NOT NULL,
  `enabled` tinyint NOT NULL DEFAULT 1,
  `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX `IDX_a97c66454467a78420a7fbd4ac` (`project`),
  UNIQUE INDEX `IDX_7a091c96de41a9bfc3a02954a7` (`host`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `project_runtime_configs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project` varchar(100) NOT NULL,
  `routingMode` varchar(20) NOT NULL DEFAULT 'history',
  `indexFile` varchar(120) NOT NULL DEFAULT 'index.html',
  `assetPrefixes` text NULL,
  `accessPolicy` varchar(20) NOT NULL DEFAULT 'public',
  `displayName` varchar(120) NULL,
  `description` text NULL,
  `analyticsConfig` text NULL,
  `gateBrand` text NULL,
  `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE INDEX `IDX_a1d7cfeb8d84ed00c986ee3b4c` (`project`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `project_environments` (
  `project` varchar(100) NOT NULL,
  `parentProject` varchar(100) NOT NULL,
  `label` varchar(63) NOT NULL,
  `environmentKey` varchar(32) NOT NULL,
  `runtimeId` int NOT NULL,
  PRIMARY KEY (`project`),
  UNIQUE INDEX `UQ_project_environments_label` (`parentProject`, `label`),
  UNIQUE INDEX `UQ_project_environments_key` (`environmentKey`),
  UNIQUE INDEX `UQ_project_environments_runtime` (`runtimeId`),
  CONSTRAINT `FK_project_environments_runtime`
    FOREIGN KEY (`runtimeId`) REFERENCES `project_runtime_configs` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `project_script_configs` (
  `id` int NOT NULL AUTO_INCREMENT,
  `project` varchar(100) NOT NULL,
  `scriptId` int NULL,
  `enabled` tinyint NOT NULL DEFAULT 1,
  `customInjectPosition` varchar(20) NULL,
  `variableValues` text NULL,
  `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX `IDX_0a72eb0f241001ea45de62781a` (`project`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `script_library` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `description` text NULL,
  `scriptContent` text NOT NULL,
  `scriptVariables` text NULL,
  `defaultInjectPosition` varchar(20) NOT NULL DEFAULT 'head-end',
  `defaultEnabled` tinyint NOT NULL DEFAULT 0,
  `isPublic` tinyint NOT NULL DEFAULT 1,
  `createdAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE INDEX `IDX_812f0912535505aba4cdbacd64` (`name`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `project_release_policies` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `project` VARCHAR(100) NOT NULL,
  `buildMode` VARCHAR(20) NOT NULL DEFAULT 'immediate',
  `candidateBuildId` INT NULL,
  `enabled` TINYINT(1) NOT NULL DEFAULT 0,
  `revision` INT UNSIGNED NOT NULL DEFAULT 0,
  `rules` JSON NOT NULL,
  `createdAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updatedAt` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `UQ_project_release_policies_project` (`project`),
  INDEX `IDX_project_release_policies_candidate_build_id` (`candidateBuildId`),
  CONSTRAINT `FK_project_release_policies_candidate_build_id`
    FOREIGN KEY (`candidateBuildId`) REFERENCES `build_releases` (`id`)
    ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE `preview_grants` (
  `ticketDigest` varchar(64) NOT NULL PRIMARY KEY,
  `audience` varchar(64) NOT NULL,
  `singleUse` tinyint(1) NOT NULL,
  `used` tinyint(1) NOT NULL DEFAULT 0,
  `redeemUntil` bigint NOT NULL,
  `expiresAt` bigint NOT NULL,
  INDEX IDX_grant_audience (audience),
  INDEX IDX_grant_expiry (expiresAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
