# Testing Strategy

This document says what is tested, how, and where the gaps are. It follows the classes of the
[class diagrams](05-design.md) and the requirements of the [SRS](02-srs.md).

## 1. Goals

1. The rules that decide attendance (distance, accuracy, freshness) are correct, because a wrong rule rejects a
   student who is present or accepts one who is not.
2. Access rules hold on every route: a student cannot read lecturer data, other students' submissions or the
   author of an anonymous post.
3. The AI features can be tested without a model: the model is replaced by a fake, so tests are fast and
   repeatable.
4. What cannot be automated (a real phone, a real GPS, a real model) is tested by hand, in a written plan.

## 2. Levels and tools

| Level | What it covers | Tool |
|---|---|---|
| Unit | Pure logic: attendance rules, distance, roster parsing, transcript formats, poll validation and aggregation, schedule helpers, statistics, export builders, similarity and review helpers | Vitest |
| API integration | Every route through HTTP: roles, ownership, validation, status codes, side effects in the database | Vitest, supertest, in-memory MongoDB (tests never touch the real database or a real port) |
| Type checking | Strict TypeScript on client and server | `npm run typecheck` |
| Manual, on devices | Real GPS accuracy, push on iPhone and Android, QR join, HTTPS tunnel, real AI quality | Written plan in section 6 and [PHONE_TESTING.md](PHONE_TESTING.md) |

**Test doubles.** The language model is behind the `LlmClient` interface. Production code gets `ollamaClient`;
tests inject `FakeLlm` through `setReviewLlm` and `setSummaryEngines`. Transcription is replaced the same way.

**How to run.** `npm test` (server tests), `npm run typecheck` (client and server) from the repository root.
The suite has 25 test files and about 226 test cases (counted in the source).

## 3. Tests by class

The first column uses the names from the class diagrams in [05-design.md](05-design.md).

| Class or module | Tests | What is checked |
|---|---|---|
| `AttendanceRules` (shared) | `attendance.test.ts` | Range rule (distance minus both accuracies must be within the radius), freshness of a reading, the evaluation result |
| `Geo` | `geo.test.ts` | Haversine distance on known points |
| `SessionService`, `sessionsRouter` | `sessions.api.test.ts`, `checkin.api.test.ts`, `manual.api.test.ts` | Start with accuracy limit (400 if above 100 m, 409 if one is active), close, student range check without side effects, check-in recorded once (409 on repeat), manual marking, later check-in blocked after an absent mark, migration of old attendance records |
| `Stats` | `stats.test.ts`, `dashboard.test.ts`, `students.api.test.ts` | Active-session rule, per-student rows, percentages, dashboard history, students under the threshold, mandatory-attendance setting |
| `Export` | `export.test.ts` | Wall-clock conversion, sheet names, workbook content, the export route and its access rule |
| `RosterEntry`, roster parsing | `roster.test.ts`, `courses.api.test.ts` | Header matching in Hebrew and English, duplicate removal, skipped rows, committed sample rosters, preview and creation of a course |
| `Course`, `ScheduleSlot`, `CourseEvent` | `schedule.test.ts`, `schedule.api.test.ts`, `recap.api.test.ts` | Time helpers, slot and event validation, agenda building, cancelled occurrences, settings, overview recap |
| `User`, join codes | `auth.api.test.ts`, `join.api.test.ts` | Sign-up and login, university e-mail rule, token, join by code, demo course and demo actions |
| `Post` (questions feed) | `posts.api.test.ts` | Posting, idempotency per client id, rate limit, anonymity (the author is never sent to classmates), votes, lecturer moderation |
| `Poll`, `PollResponse` | `polls.test.ts`, `polls.api.test.ts` | Input validation, answer reading, aggregation, lifecycle (open closes another open poll), audience, scale and text polls, dashboard and export |
| `PushSubscription`, `Push` | `push.api.test.ts` | Endpoint allowlist, subscribe and unsubscribe, public key, notification when attendance opens |
| `LessonSummary`, `SummaryPipeline`, `Transcript`, `Summarizer`, `JobQueue` | `transcript.test.ts`, `summarize.test.ts`, `summaries.api.test.ts` | Time stamps, transcript formats, chunking of long text, summary building with the fake model, upload, edit, publish, retry |
| `Assignment`, `Submission`, `Review`, `Grade`, `Extractor`, `Reviewer`, `Similarity` | `homework.test.ts`, `assignments.api.test.ts` | Extraction of PDF and ZIP (limits), similarity, review helpers, comparison facts, grading, release of grades, comparison with the class and grade distribution |

## 4. Requirements to tests

| SRS group | Tests |
|---|---|
| AUTH (accounts, roles, join) | `auth.api`, `join.api` |
| CRS (courses, roster, schedule) | `courses.api`, `roster`, `schedule`, `schedule.api` |
| ATT (attendance, statistics, export) | `attendance`, `geo`, `sessions.api`, `checkin.api`, `manual.api`, `stats`, `dashboard`, `students.api`, `export` |
| FEED (questions and suggestions) | `posts.api` |
| POLL | `polls`, `polls.api` |
| SUM (lesson summaries) | `transcript`, `summarize`, `summaries.api` |
| ASG (homework review) | `homework`, `assignments.api` |
| HOME, PUSH | `recap.api`, `schedule.api`, `push.api` |
| NFR-2, NFR-3 (security, privacy) | Access and anonymity cases inside the `*.api` files |
| NFR-7 (testability) | The test setup itself: in-memory database, fake model |

## 5. Entry and exit criteria

- A change is ready when `npm test` and `npm run typecheck` pass.
- The project is ready for the demo when the manual plan in section 6 has been run once on the real phones and
  the results are written down.

## 6. Manual test plan (devices and real AI)

These tests need real hardware or a real model. Results are recorded after the class demo and added to this
file, with the date, the device and the place.

| # | Test | Pass condition | Result |
|---|---|---|---|
| M1 | Open the app through the HTTPS tunnel on an iPhone and an Android phone | The page loads and asks for location | _to be recorded_ |
| M2 | Location accuracy in the classroom (`/debug/location`) on three phones | Typical accuracy is below the allowed radius, or the failure is understood | _to be recorded_ |
| M3 | Start a session and check in from three phones, one of them outside the room | Two accepted, one rejected | _to be recorded_ |
| M4 | Join with the QR code on three phones | All three reach the course | _to be recorded_ |
| M5 | Push: turn it on from the home-screen app, open attendance | The notification arrives on both platforms | _to be recorded_ |
| M6 | Summary of a real recording (about 10 minutes) with the local model | A readable summary with time stamps; the time it took is noted | _to be recorded_ |
| M7 | Review of three real submissions, and a comparison with the class | Scores and comments are sensible; the time it took is noted | _to be recorded_ |
| M8 | Questions feed offline: write a post without a connection, then reconnect | The post arrives once | _to be recorded_ |
| M9 | Polls on the projector view during the demo | Results update while students answer | _to be recorded_ |

## 7. Known gaps

- The client has no automated tests; it is covered by strict type checking and by the manual plan.
- The real model is never run in the automated suite. Quality of the Hebrew output is judged by hand (M6, M7).
- Load is not tested. The server is expected to serve one class (up to about 100 students) from one machine.
- Browser and device differences (iOS Safari, Android Chrome) are covered only by the manual plan.
