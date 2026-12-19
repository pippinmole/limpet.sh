ALTER TABLE report_schedules
    DROP CONSTRAINT report_schedules_cadence_check,
    DROP CONSTRAINT report_schedules_day_ck,
    ADD CONSTRAINT report_schedules_cadence_check CHECK (cadence IN ('daily', 'weekly', 'monthly')),
    ADD CONSTRAINT report_schedules_day_ck CHECK (
        (cadence = 'daily' AND weekday IS NULL AND day_of_month IS NULL)
        OR (cadence = 'weekly' AND weekday IS NOT NULL AND day_of_month IS NULL)
        OR (cadence = 'monthly' AND day_of_month IS NOT NULL AND weekday IS NULL));
