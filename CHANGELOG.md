# Changelog

This project follows [Semantic Versioning](https://semver.org/) and [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). Each milestone release has a dated `## [X.Y.Z] - YYYY-MM-DD` section; the release workflow publishes that section as the GitHub release notes. See [docs/releases.md](docs/releases.md).

## [Unreleased]

### Added

- A projector-ready live screen for each tournament (`/tournaments/<id>/live`): matches in play, up next, latest results and the bracket, updated from the event stream, with full-screen and keyboard support.
- Versioned, replayable result events: every organizer edit of a managed tournament is logged in the same transaction, and `GET /api/v1/tournaments/{id}/events` streams them as Server-Sent Events that resume after a disconnect.

## [0.1.0] - 2026-12-14

First tagged release. It carries the foundation milestone and the tournament-core work already reviewed and merged into `develop`: identity, the format engines and managed elimination brackets.

### Added

- T3 App Router foundation with Prisma/PostgreSQL, tRPC, Auth.js, Tailwind and shadcn/ui conventions.
- Public tournament list, accessible match schedule, health endpoint, and native Android client skeleton.
- Idempotent synthetic demo seed and a bounded match simulator.
- PR policy, required CI checks, Android APK artifacts, and separate staging/production deployment configuration.
- Contributor, user, architecture, connector, accessibility, and operations documentation.
- GitHub epics and user stories mapped to the deliverable requirements.
- Tag-driven release workflow: SemVer, web/Android version and changelog checks, a production-targeted APK and its checksum attached to each GitHub release.
- Email and password accounts with player or spectator sign-up, administrator role management, eight-hour sessions that can be revoked everywhere, and sign-in and sign-up attempt limits.
- Pure engines for single and double elimination, round robin, Swiss and free-for-all, with deterministic seeding, byes, tie-breaks and exposed unresolved ties.
- Administrator tournament management: create solo or team elimination tournaments, edit nickname rosters and seeds, start, then record and correct scores with automatic bracket progression and audit records.

### Hosting

- Replace the Render blueprint with Vercel configuration and two isolated Neon database targets.
- Run deployment as a reusable workflow after successful protected-branch CI, including the first staging merge.
- Use direct database connections for migrations and seed, and pooled connections for the application.
- Verify the exact revision on a staged deployment before promoting its public domain.
- Rehearse an emergency rollback and restore on a live environment with a manually dispatched workflow.

### Changed

- Android `versionCode` is derived from the version (`major × 10000 + minor × 100 + patch`, `100` for 0.1.0) so every release installs over the previous one.
