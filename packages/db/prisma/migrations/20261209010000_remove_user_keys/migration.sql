-- User BYOK credentials must remain in browser storage and request memory only.
-- Drop legacy server-side encrypted API key material and its enum type.
DROP TABLE IF EXISTS "UserKey";
DROP TYPE IF EXISTS "KeyProvider";
