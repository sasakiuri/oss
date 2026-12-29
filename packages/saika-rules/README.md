# @sasakiuri/saika-rules

Versioned competition definitions shared by Saika Lane and Saika Director. Each
Rule Pack identifies its authority, edition, effective dates and rule references.

Core capabilities define targets, scoring, courses of fire and ranking. Optional
capabilities cover verification, publication, command sequences, recovery and
malfunction procedures. They describe rule requirements; the applications choose
which capabilities to support and implement the controls, clocks, storage and UI.
Officials remain responsible for classifying incidents and authorizing firing and
score changes.

Target faces and scoring gauges, which Rule Packs name by ID, are in
`src/TargetScoringProfile.ts` and `src/ScoringGaugeProfile.ts`; `targetFaceGeometry`
gives a face's ring, aiming black, outer and gauge diameters.

The public `src/RulePack.ts` entry point exports the types and `defineRulePack`.
Validators import the contracts directly from `src/RulePackDefinition.ts` so they
do not depend on their own factory. The EST complaint policy can be checked
before a competition round and a pack identity are attached to a signal.
`defineRulePack` validates a supplied pack
and its capability references before freezing it. `identifyRulePack` returns a
pack's exact identity (ID, schema version and SHA-256 fingerprint);
`sameRulePackIdentity` compares two identities. The package has no application
or transport dependencies.

Lane and Director share `projectRulePackMetadata` for event identity, round
names, target defaults, timed targets and result projection. The adapters use
`ruleStageOverrides` and `ruleSeriesMetadata` to preserve explicit course
settings. Add new fields shared by both applications here and test their
presence and absence in `tests/RulePackMetadata.test.ts`. Each application's
`competitionTypeFromRulePack` still maps its timers, shot limits and operational
policies. See
[shared competition rules](../../ARCHITECTURE.md#shared-competition-rules) for
validation and fingerprint compatibility.

The local `BR60S` and `BP60` qualifications share their discipline, scoring mode,
shot counts and durations through `@sasakiuri/saika-rules/local-beam`. Lane and
Director map these values to their own labels, clocks and session boundaries.
These local courses have no Rule Pack identity. Only the versioned JRSF Finals
belong to the JRSF Rule Pack catalog.

`RulePackRegistry.register` validates and freezes the supplied definition in place.
Stage IDs must be unique. Effective dates and the date passed to `findForEvent`
use `YYYY-MM-DD` with inclusive boundaries. Omit `effectiveUntil` for an open-ended
definition. An invalid lookup date returns `null`.

An explicit Final ranking schedule ends with second place at the full match
shot count. When the pack also supplies a command script, the main sequence
needs one checkpoint per placing, even for two placings at the same count.
Any explicit shot count in the script must match the corresponding placing.

Final countback criteria must refer to scored series completed by the checkpoint.
Series indices include position changes and sighting periods, which have no
countback score. The number of tied athletes cannot exceed the number still
competing for that rank.

An RFPM or STDP malfunction repeat must match the full series and count one
score per shot. Both evidence rows use whole-ring scores from 0 to 10, stored
in tenths. RFPM takes the lower score for each target. STDP takes the lowest
scores across both rows.

The ISSF 10m Air Rifle and Air Pistol Qualification and Final definitions use
Edition 2025, Second Print 07/2026, effective 1 July 2026. Qualification includes
the ten-minute score-protest window; Final uses its own score-protest rules.
To change the preparation time, match series or timing of a 10m final, edit its course of fire.
`build10mFinalCommands` uses the opening stage timer for the preparation and sighting window
and schedules the warning relative to the end of that window in both ISSF and JRSF finals.
The ISSF 25m Pistol and 50m Rifle Final scripts also use the pack's stages and
ranking checkpoints. In 25m Pistol, the selected target program supplies
the delay from READY to ATTENTION and the preparation time used to schedule the first
competition READY before the start. The scripts retain their own firing order, commands and tie breaks.

From this package, run `npm test` for rule and compatibility tests and
`npm run depcruise` for dependency checks.
