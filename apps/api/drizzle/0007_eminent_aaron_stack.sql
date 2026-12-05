CREATE TABLE `entity_exposures` (
	`device_id` integer NOT NULL,
	`object_id` text NOT NULL,
	`exposed` integer NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`device_id`, `object_id`),
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
