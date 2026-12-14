# User guide

## What works now

Open the home page to browse public tournaments. Managed tournaments show their entrants, bracket and scores. The seeded tournaments still show their original match schedule. Use nicknames when organizing a bracket, and keep personal information out of public descriptions and rosters.

## Spectators

Anyone can browse public tournaments without signing in. Select **Account** to sign in with your email and password. If you are new, select **Create an account** and choose a player or spectator account. Use a password of at least 12 characters. The Account page shows your role and lets you sign out here or on every device. When demo authentication is enabled, **Continue as demo spectator** is available on the sign-in page. Predictions, Pick'em answers, points, badges, friend groups and live updates are planned and are not yet available. Points will have no monetary value.

## Players

Your organizer can add your nickname as a solo entrant or put it on a team roster. Tournament entrants and roster members do not need an OpenBracket account. Self-service registration, team invitations, check-in and participant score reports are separate workflows tracked on the roadmap.

## Administrators

1. Sign in, open **Account → Manage tournaments**, and select **Create tournament**. Choose single or double elimination, solo players or teams, and a best-of-one, best-of-three or best-of-five series. The scheduled start uses your device timezone. Private tournaments are visible to signed-in administrators from **Manage tournaments**.
2. Add player nicknames or team names. For a team tournament, add player nicknames to each team and meet the roster limits before starting.
3. Preview the bracket. Drag a first-round seed onto another seed to swap them. You can also select one seed button and then another with a pointer, Enter or Space. A missing seed is a bye.
4. Select **Start tournament** when ready. Entries, rosters and seeding lock at that point. Double elimination uses a bracket reset if the lower-bracket winner takes the first grand final.
5. On each ready match, enter games won and select **Save score**. The winner must have exactly the required number of game wins. The bracket advances automatically. To correct a result, edit the scores and select **Update score**. If the correction invalidates later results, those matches need new scores before the tournament can complete.

A maintainer can appoint the first administrator with `npm run user:grant-admin -- <email>` on an existing account. Administrators can change other users' roles through `account.setRole`, which signs the affected user out.

## Android

The native demo client reads the same public tournament list and provides **Refresh tournaments**. Emulator setup is in [mobile.md](mobile.md). Predictions, groups and notifications are future mobile stories.

## Troubleshooting

If the list cannot load, reload after checking that the service and database are running. An empty list means there are no public tournaments in that environment. Use the bug issue template for errors or accessibility barriers; include device/browser and steps but no secrets.
