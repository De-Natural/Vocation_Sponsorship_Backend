-- Rebrand: "Vocation Movement" -> "Vocation Sponsorship"
ALTER TABLE "platform_settings" ALTER COLUMN "organizationName" SET DEFAULT 'Vocation Sponsorship';
ALTER TABLE "platform_settings" ALTER COLUMN "supportEmail" SET DEFAULT 'support@vocationsponsorship.org';

-- Update the existing settings row only where the old default was never customised
UPDATE "platform_settings" SET "organizationName" = 'Vocation Sponsorship' WHERE "organizationName" = 'Vocation Movement';
UPDATE "platform_settings" SET "supportEmail" = 'support@vocationsponsorship.org' WHERE "supportEmail" = 'support@vocationmovement.org';
