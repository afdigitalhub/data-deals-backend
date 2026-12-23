-- Referral join bonus: discount codes can now come from the referral programme.
DO $$
DECLARE c TEXT;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'promo_codes'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%source%' LOOP
    EXECUTE format('ALTER TABLE promo_codes DROP CONSTRAINT %I', c);
  END LOOP;
  ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_source_check CHECK (source IN ('admin','claim','spin','referral'));
END $$;
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS join_bonus_label TEXT;
