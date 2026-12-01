import type { Migration } from './Migration';

export const migration091IdentityLinkCorrections: Migration = {
  version: 91,
  name: 'identity_link_corrections',
  up(db) {
    db.exec(`
      ALTER TABLE athlete_identity_link_entries ADD COLUMN corrects_link_id TEXT
        REFERENCES athlete_identity_link_entries(id)
        CHECK(corrects_link_id IS NULL OR entry_type = 'LINKED');

      CREATE UNIQUE INDEX uq_athlete_identity_link_correction
        ON athlete_identity_link_entries(corrects_link_id) WHERE corrects_link_id IS NOT NULL;

      CREATE TRIGGER trg_athlete_identity_correction_matches_reversal
      BEFORE INSERT ON athlete_identity_link_entries
      WHEN NEW.corrects_link_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM athlete_identity_link_entries reversal
        WHERE reversal.reverses_link_id = NEW.corrects_link_id
          AND reversal.participant_id = NEW.participant_id
          AND reversal.athlete_identity_id <> NEW.athlete_identity_id
          AND reversal.statement = NEW.statement AND reversal.official_name = NEW.official_name
      )
      BEGIN
        SELECT RAISE(ABORT, 'Identity correction requires the matching reversal on the same entry');
      END;
    `);
  },
};
