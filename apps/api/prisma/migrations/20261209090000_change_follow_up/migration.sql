-- 変更の対応 (12/9): モ変 / 先変 that are handled later.
--   予定     (PENDING): the date stays on the calendar with a mark.
--   調整待ち (ON_HOLD): the date is given up — off the calendar, the slot is free, not counted.
--   済み     (DONE) / 元の日程で確定 (KEPT).
ALTER TYPE "AppointmentStatus" ADD VALUE IF NOT EXISTS 'ON_HOLD';

CREATE TYPE "FollowUpState" AS ENUM ('PENDING', 'ON_HOLD', 'DONE', 'KEPT');

ALTER TABLE "appointments"
  ADD COLUMN "follow_up_state"  "FollowUpState",
  ADD COLUMN "follow_up_reason" "ChangeReason",
  ADD COLUMN "follow_up_since"  TIMESTAMPTZ(6),
  ADD COLUMN "follow_up_by_id"  UUID,
  ADD COLUMN "follow_up_note"   VARCHAR(1000);

CREATE INDEX "appointments_follow_up_state_idx" ON "appointments"("follow_up_state");

ALTER TABLE "appointments" ADD CONSTRAINT "appointments_follow_up_by_id_fkey"
  FOREIGN KEY ("follow_up_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- N21: every change of 変更の対応, on screen to all telemarketers.
-- N22: 調整待ち still open 3, 5 and 10 days later, to all telemarketers.
-- N23: the same change for the rep (予定 / 調整待ち / 元の日程で確定), on screen and by e-mail
--      so nobody visits by mistake (12/9: e-mail to sales too). 済み reaches the rep as N6.
INSERT INTO "notice_settings" ("code", "name", "is_enabled", "sends_email", "send_time", "days_before", "updated_at") VALUES
  ('N21', '変更の対応（モ変・先変）',       true,  false, NULL,    '{}',    now()),
  ('N22', '調整待ちのリマインド',           true,  false, '09:00', '{}',    now()),
  ('N23', '変更の対応（営業へ）',           true,  true,  NULL,    '{}',    now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "notice_recipients" ("id", "notice_code", "field", "kind", "value") VALUES
  (gen_random_uuid(), 'N21', 'TO', 'ROLE',    'TELEMA'),
  (gen_random_uuid(), 'N22', 'TO', 'ROLE',    'TELEMA'),
  (gen_random_uuid(), 'N23', 'TO', 'CONTEXT', 'ASSIGNED_REP')
ON CONFLICT DO NOTHING;
