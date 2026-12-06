# 🧑‍🏫 Class Companion

A mobile-first web app (installable PWA) for classroom attendance and participation, built for the
Introduction to Software Engineering course at Ariel University.

- **Attendance:** location-verified check-in from the phone, manual marking, statistics and Excel export.
- **Questions and suggestions:** a course feed with votes, anonymity towards classmates, replies and a projector view.
- **Polls:** live polls of several types with results on the projector.
- **Lesson summaries:** local transcription and a local model turn a lesson recording into a summary.
- **Homework review:** a local model reviews PDF/ZIP submissions against the lecturer's criteria, with practice
  reviews, grading and an anonymous comparison with the class.
- Also: home pages and schedules, push notifications, join with a QR code, and a demo mode.

Everything runs locally with no paid services: the AI features use whisper.cpp and Ollama on the host machine.

<img width="1288" height="906" alt="Screenshot 2026-11-29 at 10 26 37" src="https://github.com/user-attachments/assets/722838d3-b5ca-486a-ba0d-270bcfa70c1f" />


## The problem

Tools used for teaching today are not "doing it". Attendance is taken on paper or by reading names aloud, which
wastes class time and is easy to fake. Students rarely ask in a room of 100 people, so the lecturer cannot tell
whether the class is following. Students who missed a lesson have no summary, and homework feedback arrives days
or weeks after the submission. We want tools that are simpler, faster and LLM-ready.

## Goal

An end-to-end web application for teaching in class. Students need only a smartphone browser (no app store, the
app installs from the browser). The lecturer needs one screen. The project is treated as a design challenge: the
design documents are the main result, and the working app is a demo that shows the design can be built.

## Scope

**In scope (the five requested features):**

| # | Feature | What it gives |
|---|---|---|
| 1 | Attendance (main feature) | Location-verified check-in from the phone, manual marking, statistics, Excel export |
| 2 | Comments and suggestions | A course feed in real time, also written offline, optionally anonymous |
| 3 | Polls | The lecturer launches a poll in seconds and sees live results, with a history |
| 4 | Lesson summary | A structured summary made by AI from a lesson recording or transcript |
| 5 | Homework review | An AI review of each submission and an anonymous comparison with the class |

**Out of scope:** integration with Moodle, Zoom or the university's student system, personal identification
numbers (the sample data is fake), native iOS and Android apps, and public cloud hosting in this version.

Details: [Statement of Work](docs/01-sow.md) and [SRS](docs/02-srs.md).

## Documents

Statement of Work, SRS, use cases, components, class and sequence diagrams, the [testing strategy](docs/06-testing-strategy.md) and the [results summary](docs/07-results.md) are in [docs/](docs/README.md).

## Stack

| Part | Tech |
|---|---|
| `client/` | React, Vite, TypeScript, Tailwind CSS, React Router (Hebrew, RTL UI) |
| `server/` | Node.js, Express, TypeScript (run with `tsx`), MongoDB + Mongoose, JWT auth, Vitest |
| `shared/` | Pure logic used by both sides (attendance rules, Haversine distance) |
| AI | ffmpeg, whisper.cpp, Ollama (`aya-expanse:8b`) |

## Setup

Requires Node.js 22+ and MongoDB. Everything runs locally; settings live in `server/.env`, so moving
to a hosted server / cloud database later is a configuration change.

1. **MongoDB (macOS):**
   ```bash
   brew tap mongodb/brew && brew install mongodb-community
   brew services start mongodb/brew/mongodb-community   # runs in the background, starts at login
   ```
2. **Env:** `cp server/.env.example server/.env` and set `JWT_SECRET` (`openssl rand -hex 32`).
   The default `MONGODB_URI` points at the local database.
3. **Install and seed:**

```bash
npm install          # from the repo root — installs client and server
npm run seed         # wipes the DB and creates demo data, prints the logins
```

## Run

```bash
npm run dev:server   # terminal 1 — API on http://localhost:3000
npm run dev:client   # terminal 2 — app on http://localhost:5173 (proxies /api to the server)
npm test             # server tests (in-memory MongoDB, no Atlas needed)
```

Geolocation on a phone requires HTTPS — see [docs/PHONE_TESTING.md](docs/PHONE_TESTING.md).

## Demo data

`npm run seed` creates (password for all: `demo1234`):

- lecturer `lecturer@demo.test` with one course and a 10-student roster (`student1…10@demo.test`)
- students 1–7 already have accounts; 8–10 are on the roster but haven't signed up (try `/signup`)

`samples/roster-sample.xlsx` / `.csv` are ready-made roster files for the **New course** form
(regenerate with `npm run samples -w server`).

## How enrollment works

- A lecturer creates a course and uploads a roster file (`.xlsx` or `.csv`) with the columns
  **שם פרטי, שם משפחה, דוא״ל**. Headers are matched in Hebrew or English, in any order; a preview shows
  the parsed students, skipped rows and removed duplicates before the course is saved.
- Students sign up with email + password only. Their name is taken from the roster.
- A student sees every course whose roster contains their email (case-insensitive). There is no separate
  enrollment step: adding an email to a roster makes the course appear for that student.
- Lecturer accounts are created by the seed script; public signup always creates students.

## API

| Method | Path | Role | Purpose |
|---|---|---|---|
| POST | `/api/auth/signup` | public | student signup → `{ token, user }` |
| POST | `/api/auth/login` | public | → `{ token, user }` |
| GET | `/api/auth/me` | any | current user |
| GET | `/api/courses` | any | lecturer: own courses · student: courses listing their email |
| POST | `/api/courses/preview` | lecturer | parse a roster file `{ fileName, fileBase64 }` without saving |
| POST | `/api/courses` | lecturer | create course `{ name, defaultRadiusM, fileName, fileBase64 }` |
| GET | `/api/courses/:id/dashboard` | lecturer (own course) | counts, average attendance % and per-session history (finished sessions, last 12), live session count, up to 5 students under 70% |
| GET | `/api/courses/:id/export` | lecturer (own course) | `.xlsx` download: summary sheet (per student: attended, %, last seen) + one sheet per session (present, source, time, distance, accuracy); times in `TIME_ZONE` (default Asia/Jerusalem) |
| GET | `/api/courses/:id/students` | lecturer (own course) | roster with signup status, attendance count / %, last seen, present in active session |
| GET | `/api/courses/:id/sessions` | lecturer (own course) | all sessions, newest first, with present counts |
| GET | `/api/courses/:id/sessions/active` | lecturer (own) / student (on roster) | the active session or `null` |
| POST | `/api/courses/:id/sessions` | lecturer (own course) | start a session from `{ lat, lng, accuracy }`; 400 if accuracy > 100 m, 409 if one is active; notifies the course's students (push) |
| GET | `/api/sessions/:id` | lecturer (own) | session + `checkedInCount` / `rosterCount` (polled every 3 s) |
| POST | `/api/sessions/:id/close` | lecturer (own) | close early (`endsAt` = close time) |
| GET | `/api/sessions/:id/roster` | lecturer (own) | session summary + every roster student: present, source (`gps` / `manual`), check-in time, distance |
| PUT | `/api/sessions/:id/attendance` | lecturer (own) | `{ email, present }` — mark a roster student present/absent, live or after the session |
| POST | `/api/sessions/:id/range` | student (on roster) | `{ lat, lng, accuracy, timestamp }` → `{ inRange, distanceM, alreadyCheckedIn }`; no side effects |
| POST | `/api/sessions/:id/check-in` | student (on roster) | re-validates range with a fresh reading (≤ 30 s) and records attendance once (409 if already) |
| GET | `/api/courses/:id/posts` | lecturer (own) / student (on roster) | course feed; students never receive the author of others' anonymous posts, nor posts the lecturer hid |
| POST | `/api/courses/:id/posts` | student (on roster) | `{ kind: question\|suggestion, text ≤ 500, anonymous, clientId }`; idempotent per `clientId`; 5/min; tagged "during class" if attendance is open |
| POST | `/api/posts/:id/vote` | student | `{ up }` — one 👍 per student, not on your own post |
| PATCH | `/api/posts/:id` | lecturer (own course) | `{ status?, pinned?, hidden?, reply? }`; a reply marks it answered; the author gets a push |
| DELETE | `/api/posts/:id` | author / lecturer | delete a post |
| GET | `/api/courses/:id/polls` | lecturer (own) / student (on roster) | lecturer: all polls with live results · student: opened polls, own answer, results only once revealed |
| GET | `/api/courses/:id/polls/active` | course member | the open poll (`answered`, `canAnswer` for students) or `null` |
| POST | `/api/courses/:id/polls` | lecturer | create `{ question, type: choice\|yesno\|scale\|text, multiple, options[], correct[], audience: roster\|present, showTextOnScreen, open? }` |
| PUT | `/api/polls/:id` | lecturer | edit a draft |
| POST | `/api/polls/:id/open` · `/close` · `/reveal` · `/duplicate` | lecturer | opening closes the course's other open poll and notifies eligible students |
| DELETE | `/api/polls/:id` | lecturer | delete with its answers |
| PUT | `/api/polls/:id/response` | eligible student | answer or change the answer while open |
| GET | `/api/me/overview` | lecturer | home page: live sessions & polls, totals, top open questions, low-attendance counts, per-course cards (trend, average, last session) |
| GET | `/api/me/agenda?from&days` | any | classes and events of all my courses (lecturer: own; student: roster), with local `now` |
| GET · PATCH | `/api/courses/:id/settings` · `/api/courses/:id` | lecturer (own) | settings view; rename / change default radius |
| DELETE | `/api/courses/:id` | lecturer (own) | delete the course with its sessions, posts, polls, summaries, assignments and files |
| POST · DELETE · PUT | `/api/courses/:id/roster[/:email]` | lecturer (own) | add one student · remove one · re-upload a file (`mode: merge\|replace`) |
| GET · PUT | `/api/courses/:id/schedule` | member · lecturer | weekly slots (`weekday`, `start`, `end`, `title`, `place`) and semester dates; changes notify students |
| POST · PUT · DELETE | `/api/courses/:id/events` · `/api/events/:id` | lecturer (own) | one-off events: extra lesson, office hours, meeting, exam, other, or `cancelled` (one occurrence of a slot); upcoming changes notify students |
| GET | `/api/push/public-key` | public | VAPID public key for subscribing (`null` if push isn't configured) |
| POST | `/api/push/subscribe` | any | save this device's push subscription (`PushSubscription.toJSON()`); endpoint must be a known push service |
| POST | `/api/push/unsubscribe` | any | `{ endpoint }` — remove one of your own devices |
| POST | `/api/push/test` | any | send a test notification to all of your devices |
| GET · POST | `/api/courses/:id/summaries` | member · lecturer | list summaries (students: published only) · upload a recording or transcript (raw body) |
| GET · PUT · DELETE | `/api/summaries/:id` | member · lecturer | read · edit the draft · delete |
| POST | `/api/summaries/:id/publish` · `/retry` | lecturer | publish (students notified) · retry a failed job |
| GET · POST | `/api/courses/:id/assignments` | member · lecturer | list (lecturer: counts · student: own status) · create `{ …, publish }` |
| GET · PUT · DELETE | `/api/assignments/:id` | member · lecturer | lecturer: submissions, missing, class overview, grade stats · student: own final, drafts, class shares, grade stats |
| POST | `/api/assignments/:id/release` · `/overview` | lecturer | release or hide grades (students notified) · generate a class overview |
| GET | `/api/assignments/:id/similarity` | lecturer | pairs of similar submissions |
| POST | `/api/assignments/:id/submissions?kind=final\|practice&fileName=` | student | upload a PDF or ZIP (raw body) |
| GET | `/api/submissions/:id` · `/file` | lecturer · own student | submission with extracted text · original file |
| PUT | `/api/submissions/:id/grade` | lecturer | `{ criteria[], comment }` or `{ points }` |
| POST | `/api/submissions/:id/review` | lecturer | run the AI review again |
| POST | `/api/submissions/:id/submit` | own student | submit a reviewed draft as the final submission |
| POST | `/api/submissions/:id/compare` | own student | compare with the class (after the deadline) |
| GET · POST | `/api/join/:code` | public | course name · join with `{ firstName, lastName, email, password? }` → `{ token, user, courseId }` |
| GET · POST | `/api/courses/:id/join` | lecturer (own) | who joined · `{ open?, regenerate? }` |
| POST | `/api/courses/demo` | lecturer | create a demo course with the join link open |

Authenticated requests send `Authorization: Bearer <token>`. The full list is also in
[docs/04-components.md](docs/04-components.md#5-main-rest-endpoints).

## Questions & suggestions (feed)

Each course has a feed where students post ❓ questions and 💡 suggestions, during class or any time, and
upvote each other's posts. **Anonymous** posts hide the author from other students only; the lecturer always
sees who wrote them. The lecturer marks posts answered, replies (the student gets a push notification),
pins and hides them, and can open a full-screen **projector view** (`/courses/:id/feed/present`) with open
questions and suggestions, each labelled, sorted by votes, and a QR code to join. Posts written without a connection are kept on the phone
and sent automatically when it reconnects (safe to retry: the server de-duplicates by `clientId`). The
export adds a *שאלות והערות* sheet.

## Lesson summaries (local AI)

The lecturer uploads a lesson recording (mp4/m4a/mp3/…) or a Zoom transcript (vtt/srt/txt). Everything runs on
the server machine, free and offline: **ffmpeg** + **whisper.cpp** transcribe Hebrew audio, and a local model
through **Ollama** (default `aya-expanse:8b`) summarizes it in parts that fit the model's context, then writes an overview,
review questions and "where students struggled" (using that lesson's feed questions and poll results).
Topic timestamps come from the transcript. Results are drafts: the lecturer edits and publishes; students get a
push notification and a "סיכומים" tab. Recordings are deleted after transcription.

One-time setup (macOS): `brew install ffmpeg whisper-cpp ollama && brew services start ollama`,
`ollama pull aya-expanse:8b`, and download `ggml-large-v3-turbo.bin` from the whisper.cpp models repository into
`~/.cache/class-companion/whisper/`. Settings: `OLLAMA_MODEL`, `OLLAMA_URL`, `WHISPER_MODEL`, `MEDIA_DIR`,
`MAX_UPLOAD_MB` in `server/.env`.

## Assignments & AI homework review (local AI)

- The lecturer creates assignments (instructions, due date, review criteria with points, practice-review limit) and
  publishes them; due dates appear in the agenda.
- Students submit a **PDF or ZIP** (code projects: text/code files and PDFs inside are read; junk folders,
  binaries and hidden files skipped; size and file-count limits). Any PDF is accepted: a scan or photo with no
  text is stored for the lecturer and its AI review is skipped. Late submissions are accepted and marked
  with how late they were. Resubmitting replaces the previous final submission.
- **Practice reviews:** before submitting, a student can upload drafts for private AI feedback (limited per
  assignment); the lecturer doesn't see drafts. A reviewed draft can be submitted as the final submission
  without uploading it again (its review carries over). A draft with no text doesn't use up a practice review.
- **AI review** (the local model through Ollama, `OLLAMA_MODEL` / `OLLAMA_CODE_MODEL`): per criterion met /
  partial / missing with feedback and a suggestion, strengths and improvements. Suggested points come from the
  verdict (full / half / zero), not from the model. Students also see how the class did on each criterion once
  at least 5 classmates were reviewed (anonymous aggregates only).
- **Compare with the class** (students, after the deadline, 5+ reviewed classmates): the model groups the class
  into anonymous approach patterns (from the reviews only, never submission text), and the student gets a summary
  plus three factual lists from the per-criterion numbers: like most of the class, what most did that you didn't,
  where you stand out. After grades are released (5+ graded), students see the grade distribution with their own
  position.
- **Lecturer:** grading prefilled with the suggestion, comment, original file download, release grades
  (students notified), class overview of common mistakes, and **similar submissions** (shared 5-word
  sequences, works across renamed files) with a side-by-side view. Grades are in the export (*ציונים* sheet).

## Home pages & schedule

- **Lecturer home:** what's live now (open attendance / polls), **today** from the schedule (with a one-tap
  "start attendance" for the class in progress), totals, what needs attention (top open questions, students
  under 70%), and course cards with an attendance trend.
- **Student home:** the week's classes and events of their courses (from the roster), with "check in" for the
  class in progress, plus their courses.
- Each course has a **schedule** (weekly slots + optional semester dates) and **one-off events**; students get
  push notifications when upcoming items are added, changed or cancelled. Times are local (`TIME_ZONE`).
- **Course settings:** rename, default radius, mandatory attendance, join link (on/off, new code), add/remove
  students, re-upload the roster (merge or replace).
- **Mandatory attendance** (per course, default on): only mandatory courses flag students under 70% in
  "needs attention" (course dashboard and lecturer home).
- **Student signup** requires a university email (`SIGNUP_EMAIL_DOMAINS`, default `msmail.ariel.ac.il`), or any
  email the lecturer put on a course roster.

## Polls

The lecturer creates on-the-spot polls and chooses per poll: the **type** (multiple choice with one or
several answers, yes/no, 1–5 scale, short text), an optional **correct answer**, and **who can answer**
(everyone on the roster, or only students present in the open attendance session). Quick polls
(*הבנתם?*, *קצב השיעור*) open with one tap; drafts can be prepared ahead and reused. Opening a poll notifies
students and shows a banner on their course pages; they can change their answer until it closes. Students
see results (and the correct answer) only when the lecturer reveals them; the projector view
(`/courses/:id/polls/present`) shows live results and a QR code. The export adds *סקרים* and
*תשובות לסקרים* sheets.

## Push notifications

Users turn notifications on per device (from the home page). Notifications are sent when:

- attendance opens (opens the check-in page) or a poll opens;
- the lecturer replies to a post or marks it answered (to its author);
- the schedule changes, or a lesson summary or assignment is published;
- an AI review is ready, or grades are released (to the student).

- Needs VAPID keys in `server/.env` (`npx web-push generate-vapid-keys`). Keep the same pair when moving
  servers, or every device must subscribe again.
- **iPhone:** iOS 16.4+, and only from the home-screen app (Safari → Share → Add to Home Screen). The app
  is installed per address, so it must be served from a **fixed** HTTPS URL (Tailscale Funnel, see
  [docs/PHONE_TESTING.md](docs/PHONE_TESTING.md)); a changing tunnel URL breaks installed apps.
- Android Chrome and desktop browsers work without installing.
- Expired subscriptions are removed automatically; logging out unsubscribes the device.

## Attendance rules

- Attendance is stored per **roster email**, so the lecturer can mark students who never signed up; it
  counts for them once they do.
- The lecturer can mark anyone present or absent (live screen or *מפגשים* page), including overriding a GPS
  check-in. A student marked absent can't check in to that session by GPS.

Defined once in `shared/attendance.ts` and used by both server and client:

- **In range** ⇔ `distance(student, center) − studentAccuracy − centerAccuracy ≤ radius`
  (Haversine distance in a pure, unit-tested function; `$geoNear` was not used because the rule needs both
  accuracy circles, and only one point is ever compared against one center).
- Lecturer can start a session only with accuracy ≤ 100 m (laptops have no GPS, so their Wi-Fi-based
  estimate is often 40–100 m); student readings > 100 m are rejected. The start point's accuracy is added
  to the radius when checking students, so a less precise start makes the check more lenient.
- A session lasts 15 minutes (radius from the course, default 20 m) and auto-closes at `endsAt` the next time it is read.
- Only one active session per course.
- Students never receive the session center; the server computes distance and range.

## Project layout

```
client/src/   pages/, components/, hooks/, api.ts (fetch wrapper), auth.tsx (auth context),
              push.ts, outbox.ts (offline posts), theme.ts
client/public/ sw.js (service worker), manifest, icons
server/src/   models/, routes/, middleware/, lib/ (domain services; summaries/ and assignments/ for the AI
              features), seed.ts
server/tests/ unit tests + API tests (supertest + mongodb-memory-server, fake model)
shared/       attendance.ts (rules) and geo.ts (Haversine), used by client and server
samples/      example roster files
docs/         engineering documents (SoW, SRS, use cases, components, design) and PHONE_TESTING.md
```

## Demo mode

- **"קורס הדגמה"** on the lecturer home creates an empty course with a lesson happening now and opens the
  demo screen: a big QR code + 6-character code, people appearing as they join, and one-click steps for each
  feature (attendance, a quick poll, questions, a demo assignment, lesson summary, dashboard and export).
- **Join link** (`/join/<code>`): name + email, no account needed; the person is signed in on their phone and
  added to the roster. Any email domain works here. An email that already has an account needs that account's
  password. Any course can turn its join link on or off (and get a new code) in course settings.
- Open the demo screen on the public (Tailscale) address, so the QR code points somewhere phones can reach.
